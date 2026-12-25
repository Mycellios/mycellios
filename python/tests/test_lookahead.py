"""Guessed words behind the pending one, in the real scheduler.

The other stages are threads that keep every word they receive. The answer
depends on all of them and on their order, so any word that is missing, kept
after a wrong guess or out of place changes what comes next.
"""

from __future__ import annotations

from concurrent.futures import CancelledError
import queue
import random
import socket
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import torch

from distributed_runtime.engine import (
    DistributedPipelineEngine,
    GenerationInput,
    PipelineEngineConfig,
)
from distributed_runtime.lookahead import Guess, Lookahead, Waiting
from distributed_runtime.protocol import (
    FrameType,
    TensorCodec,
    decode_tensor,
    recv_frame,
    sampling_logits_payload,
    send_frame,
    token_payload,
)

VOCABULARY = 50
STOP = 49


def next_word(words: list[int]) -> int:
    value = 17
    for word in words:
        value = (value * 31 + word + 1) % 1_000_003
    return value % (VOCABULARY - 1)


def answer(prompt: list[int], count: int) -> list[int]:
    words = list(prompt)
    for _ in range(count):
        words.append(next_word(words))
    return words[len(prompt):]


class _Root:
    """The first stage. Its rows say which word they are and where it goes."""

    parameter_bytes = 1

    def __init__(self, seconds: float) -> None:
        self.seconds = seconds
        self.words: dict[int, int] = {}
        self.truncations: list[int] = []

    def begin(self, request_id: int) -> None:
        self.words[request_id] = 0

    def end(self, request_id: int) -> None:
        self.words.pop(request_id, None)

    def truncate(self, request_id: int, count: int) -> None:
        assert count <= self.words[request_id]
        self.words[request_id] = count
        self.truncations.append(count)

    def sequence_length(self, request_id: int) -> int:
        return self.words[request_id]

    def forward_ids(self, request_id: int, input_ids: torch.Tensor) -> torch.Tensor:
        time.sleep(self.seconds)
        ids = input_ids[0].to(torch.float32)
        start = self.words[request_id]
        self.words[request_id] += len(ids)
        rows = torch.zeros((1, len(ids), 4))
        rows[0, :, 0] = ids
        rows[0, :, 1] = torch.arange(start, start + len(ids))
        return rows

    def close(self) -> None:
        pass


class _Stage(threading.Thread):
    """Another stage: it keeps the words and passes the frame on."""

    def __init__(self, inbox: queue.Queue, outbox: queue.Queue | None, returned: socket.socket, seconds: float) -> None:
        super().__init__(daemon=True)
        self.inbox, self.outbox, self.returned, self.seconds = inbox, outbox, returned, seconds
        self.words: dict[int, list[int]] = {}
        self.served = 0
        self.seen: list[tuple[str, int]] = []

    def run(self) -> None:
        while (frame := self.inbox.get()) is not None:
            kind = frame.frame_type
            self.seen.append((kind.name, frame.token_count))
            if kind is FrameType.BEGIN:
                self.words[frame.request_id] = []
            elif kind in (FrameType.END, FrameType.CANCEL):
                self.words.pop(frame.request_id, None)
            elif kind is FrameType.TRUNCATE:
                del self.words[frame.request_id][frame.token_count:]
            elif kind in (FrameType.ACTIVATION, FrameType.PREFILL, FrameType.SAMPLING_VERIFY):
                time.sleep(self.seconds)
                self.served += 1
                known = self.words[frame.request_id]
                for word, place in decode_tensor(frame)[0, :, :2].tolist():
                    if place != len(known):
                        raise AssertionError(f"word for place {place}, but {len(known)} are known")
                    known.append(int(word))
                if self.outbox is None:
                    self._answer(frame, next_word(known))
            if self.outbox is not None:
                self.outbox.put(frame)
        if self.outbox is not None:
            self.outbox.put(None)

    def _answer(self, frame, word: int) -> None:
        if frame.frame_type is FrameType.PREFILL:
            send_frame(self.returned, FrameType.PREFILL_ACK, frame.request_id, step=frame.step)
        elif frame.frame_type is FrameType.SAMPLING_VERIFY:
            rows = torch.full((frame.token_count, VOCABULARY), -20.0)
            rows[-1, word] = 2.0
            rows[-1, (word + 1) % (VOCABULARY - 1)] = 1.5
            payload, count, vocabulary = sampling_logits_payload(rows.tolist())
            send_frame(
                self.returned, FrameType.SAMPLING_VERIFY_RESULT, frame.request_id, step=frame.step,
                token_count=count, hidden_size=vocabulary, payload=payload,
            )
        else:
            send_frame(self.returned, FrameType.TOKEN, frame.request_id, step=frame.step, payload=token_payload(word))


class _Guesser:
    """A small model that knows the answers and is wrong some of the time."""

    strategy, max_draft_tokens = "test", 1

    def __init__(
        self, right: float = 1.0, *, seed: int = 1, seconds: float = 0.0, fails_at: int = -1, requests: int = 1
    ) -> None:
        self.right, self.random, self.seconds, self.fails_at = right, random.Random(seed), seconds, fails_at
        self.max_requests = requests
        self.asked: list[tuple[int, ...]] = []
        self.followed: set[int] = set()
        self.released: list[int] = []

    def draft_for_request(self, request_id: int, words: tuple[int, ...], max_tokens: int) -> tuple[int, ...]:
        self.asked.append(words)
        self.followed.add(request_id)
        time.sleep(self.seconds)
        if len(self.asked) == self.fails_at:
            raise RuntimeError("the small model broke")
        word = next_word(list(words))
        return (word if self.random.random() < self.right else (word + 1) % (VOCABULARY - 1),)

    def release_request(self, request_id: int) -> None:
        self.released.append(request_id)


class _Route:
    """A real engine over simulated stages."""

    def __init__(self, *, stages: int = 4, seconds: float = 0.0, guesser: _Guesser | None = None, **config) -> None:
        self.root = _Root(seconds)
        route = self

        def start(engine: DistributedPipelineEngine) -> None:
            engine._runner = route.root
            engine._downstream, upstream = socket.socketpair()
            engine._return_socket, returned = socket.socketpair()
            boxes = [queue.Queue() for _ in range(stages - 1)]
            route.stages = [
                _Stage(box, boxes[index + 1] if index + 2 < stages else None, returned, seconds)
                for index, box in enumerate(boxes)
            ]

            def read() -> None:
                while (frame := recv_frame(upstream)).frame_type is not FrameType.SHUTDOWN:
                    boxes[0].put(frame)
                boxes[0].put(None)
                for stage in route.stages:
                    stage.join(5)
                returned.close()
                upstream.close()

            for target in (*route.stages, threading.Thread(target=read, daemon=True)):
                target.start()
            engine._receiver_thread = threading.Thread(target=engine._receive_loop, daemon=True)
            engine._scheduler_thread = threading.Thread(target=engine._scheduler_loop, daemon=True)
            engine._receiver_thread.start()
            engine._scheduler_thread.start()

        model = SimpleNamespace(num_hidden_layers=stages, hidden_size=4, max_position_embeddings=512)
        with (
            patch("distributed_runtime.engine.AutoConfig.from_pretrained", return_value=model),
            patch("distributed_runtime.engine.resolve_model_snapshot", return_value="fake"),
            patch("distributed_runtime.engine.model_artifact_reference", return_value=SimpleNamespace(snapshot_identity=1)),
            patch.object(DistributedPipelineEngine, "_start", start),
        ):
            self.engine = DistributedPipelineEngine(
                PipelineEngineConfig(
                    model_name="fake", boundaries=tuple(range(stages + 1)), codec=TensorCodec.FP32,
                    max_active_sequences=config.pop("max_active_sequences", 1),
                    route_probe_interval_seconds=600.0, **config,
                ),
                draft_provider=guesser,
            )

    def __enter__(self) -> "_Route":
        return self

    def __exit__(self, *_error) -> None:
        self.engine.close()

    def ask(self, prompt: list[int], count: int, *, client: int = 1, on_token=None, **request):
        return self.engine.submit([
            GenerationInput(client, torch.tensor([prompt]), count, eos_token_ids=frozenset({STOP}), **request)
        ], on_token)[0]


class LookaheadEngineTests(unittest.TestCase):
    def test_the_answer_is_the_same_with_any_mix_of_right_and_wrong_guesses(self) -> None:
        for right in (0.0, 0.5, 0.9, 1.0):
            for stages in (2, 3, 5):
                guesser = _Guesser(right, seed=stages)
                with self.subTest(right=right, stages=stages), _Route(
                    stages=stages, seconds=0.001, guesser=guesser, lookahead_tokens=stages
                ) as route:
                    for client, prompt in enumerate(([5, 6, 7], [1], [9, 9, 9, 9, 9])):
                        result = route.ask(prompt, 40, client=client).result(20)
                        self.assertEqual(list(result.token_ids), answer(prompt, 40))
                    stats = route.engine.lookahead_stats
                    self.assertGreater(stats["sent_guesses"], 0)
                    if right == 1.0:
                        self.assertEqual(stats["right_guesses"], stats["sent_guesses"])
                    self.assertTrue(route.engine.healthy)
                self.assertEqual(len(guesser.released), 3)

    def test_the_model_reads_the_prompt_while_the_route_finishes_it(self) -> None:
        guesser = _Guesser()
        with _Route(seconds=0.02, guesser=guesser, lookahead_tokens=3) as route:
            route.ask([5, 6, 7], 1).result(10)
            self.assertEqual(guesser.asked, [(5, 6, 7)])
            self.assertEqual(route.engine.lookahead_stats["sent_guesses"], 0)

    def test_repeated_text_needs_no_model(self) -> None:
        with (
            patch(f"{__name__}.next_word", lambda words: (words[-1] + 1) % 7),
            _Route(seconds=0.002, lookahead_tokens=3) as route,
        ):
            result = route.ask([0, 1, 2, 3, 4, 5, 6, 0, 1, 2], 60).result(20)
            self.assertEqual(list(result.token_ids), [(3 + index) % 7 for index in range(60)])
            self.assertGreater(route.engine.lookahead_stats["right_guesses"], 40)

    def test_stages_work_at_once_when_the_guesses_are_right(self) -> None:
        taken = {}
        for ahead in (0, 3):
            with _Route(
                seconds=0.01, guesser=_Guesser() if ahead else None, lookahead_tokens=ahead
            ) as route:
                started = time.perf_counter()
                route.ask([5, 6, 7], 40).result(20)
                taken[ahead] = time.perf_counter() - started
        # Four equal stages could be four times as fast, on a quiet machine.
        self.assertLess(taken[3], taken[0] * 0.7)

    def test_the_right_word_does_not_wait_for_the_useless_ones(self) -> None:
        with _Route(stages=2, seconds=0.001, guesser=_Guesser(0.0), lookahead_tokens=3) as route:
            last = route.stages[-1]
            answers, held, words = last._answer, [], [5, 6, 7, *answer([5, 6, 7], 40)]

            def only_after_the_right_word(frame, word: int) -> None:
                # What followed a wrong guess returns once the right word has
                # arrived, so an engine that waited for it would never finish.
                held.append((frame, word))
                known = last.words[frame.request_id]
                if known == words[:len(known)]:
                    for each in held:
                        answers(*each)
                    held.clear()

            last._answer = only_after_the_right_word
            route.engine._lookahead.pays = lambda *_args, **_kwargs: True
            result = route.ask([5, 6, 7], 40).result(10)
            self.assertEqual(list(result.token_ids), answer([5, 6, 7], 40))
            self.assertGreater(route.engine.lookahead_stats["sent_guesses"], 30)
            self.assertGreater(len(route.root.truncations), 30)

    def test_an_answer_that_stops_leaves_the_route_clean(self) -> None:
        def stops(words: list[int]) -> int:
            return STOP if len(words) == 12 else next_word_before(words)

        next_word_before = next_word
        for right in (0.5, 1.0):
            with patch(f"{__name__}.next_word", stops), _Route(
                seconds=0.002, guesser=_Guesser(right), lookahead_tokens=3
            ) as route:
                for client in range(4):
                    result = route.ask([5, 6, 7], 40, client=client).result(20)
                    self.assertEqual(result.finish_reason, "stop")
                    self.assertEqual(result.token_ids[-1], STOP)
                    self.assertEqual(len(result.token_ids), 10)
                self.assertEqual(route.root.words, {})
                self.assertTrue(route.engine.healthy)

    def test_the_next_turn_continues_from_what_the_stages_keep(self) -> None:
        with _Route(
            seconds=0.001, guesser=_Guesser(0.6), lookahead_tokens=3, max_retained_sessions=2
        ) as route:
            words = [5, 6, 7]
            for turn in range(4):
                result = route.ask(words, 25, client=turn, session_key="chat").result(20)
                self.assertEqual(list(result.token_ids), answer(words, 25))
                words = [*words, *result.token_ids, 3, 4]
            self.assertEqual(route.engine.session_stats["reuse_hits"], 3)

    def test_a_cancelled_request_does_not_disturb_the_next_one(self) -> None:
        with _Route(seconds=0.003, guesser=_Guesser(0.7), lookahead_tokens=3) as route:
            for client in range(5):
                future = route.ask([client, 6, 7], 200, client=client)
                time.sleep(0.03 + 0.004 * client)
                route.engine.cancel(client)
                with self.assertRaises(CancelledError):
                    future.result(20)
            result = route.ask([5, 6, 7], 30, client=9).result(20)
            self.assertEqual(list(result.token_ids), answer([5, 6, 7], 30))

    def test_a_client_that_leaves_between_two_answers_does_not_go_on(self) -> None:
        # The answer behind a wrong guess finds the request cancelled when its next word is ready to go.
        with _Route(
            seconds=0.002, guesser=_Guesser(0.0), lookahead_tokens=1, max_active_sequences=2, root_batch_window_ms=50.0
        ) as route:
            served, handle = [], DistributedPipelineEngine._handle_return_value

            def handled(engine, value, *rest):
                wave = handle(engine, value, *rest)
                served.append((value[0].request_id, wave is not None))
                return wave

            with patch.object(DistributedPipelineEngine, "_handle_return_value", handled):
                words: list[int] = []

                def leaves(client: int, *_word) -> None:
                    words.append(client)
                    if len(words) == 6:
                        route.engine.cancel(client)

                future = route.ask([5, 6, 7], 40, client=1, on_token=leaves)
                with self.assertRaises(CancelledError):
                    future.result(20)
            self.assertEqual([went_on for _request, went_on in served[-2:]], [True, False])
            result = route.ask([5, 6, 7], 30, client=2).result(20)
            self.assertEqual(list(result.token_ids), answer([5, 6, 7], 30))

    def test_requests_that_share_the_route_share_the_guesses(self) -> None:
        prompts = [[5, 6, 7], [8, 9], [1, 2, 3, 4], [10], [11, 12], [13, 14, 15]]
        for right in (0.0, 0.6, 1.0):
            for requests in (2, 3, 5):
                guesser = _Guesser(right, requests=requests)
                with (
                    self.subTest(right=right, requests=requests),
                    # Every guess goes, so that they mix in any order.
                    patch.object(Lookahead, "_fits", lambda self, _chance: len(self._route) < requests + 3),
                    patch.object(Lookahead, "pays", lambda *_: True),
                    _Route(
                        stages=5, seconds=0.001, guesser=guesser, lookahead_tokens=4, max_active_sequences=requests
                    ) as route,
                ):
                    futures = [route.ask(prompt, 40, client=index) for index, prompt in enumerate(prompts)]
                    for prompt, future in zip(prompts, futures):
                        self.assertEqual(list(future.result(30).token_ids), answer(prompt, 40))
                    self.assertTrue(route.engine.healthy)
                    stats = route.engine.lookahead_stats
                    self.assertGreater(stats["sent_guesses"], 15)
                    self.assertEqual(stats["right_guesses"] > 5, right > 0)
                self.assertEqual(len(guesser.released), len(set(guesser.released)))
                self.assertLessEqual(guesser.followed, set(guesser.released))

    def test_the_engine_knows_which_words_wait_and_whether_they_travel_alone(self) -> None:
        pending, choose = Lookahead.pending, Lookahead.choose
        left: dict[int, float] = {}
        alone: list[bool] = []
        seen = [0]

        def leaves(self, ahead, step: int, **how) -> None:
            left[ahead.owner] = time.perf_counter()
            alone.append(how["alone"])
            pending(self, ahead, step, **how)

        def chosen(self, waiting, answered):
            for ahead, first_left, last_left in waiting:
                # Not when a useless word before it did.
                assert left[ahead.owner] <= first_left <= last_left
                seen[0] += 1
            return choose(self, waiting, answered)

        with (
            patch.object(Lookahead, "pending", leaves), patch.object(Lookahead, "choose", chosen),
            _Route(
                seconds=0.001, guesser=_Guesser(0.5, requests=2), lookahead_tokens=3, max_active_sequences=2
            ) as route,
        ):
            futures = route.engine.submit([
                GenerationInput(client, torch.tensor([[client + 5]]), 40) for client in range(2)
            ])
            for client, future in enumerate(futures):
                self.assertEqual(list(future.result(20).token_ids), answer([client + 5], 40))
            self.assertFalse(any(alone[:20]))
            alone.clear()
            route.ask([5, 6, 7], 30, client=3).result(20)
            self.assertTrue(alone[0])
        self.assertGreater(seen[0], 40)

    def test_nobody_guesses_while_a_text_is_being_read(self) -> None:
        look, choose = DistributedPipelineEngine._look_ahead, Lookahead.choose
        reads: list[bool] = []
        guesses: list[bool] = []

        def looks(self, active, *route):
            reads.append(any(flight.is_prefill for job in active.values() for flight in job.inflight_waves))
            return look(self, active, *route)

        def chosen(self, *waiting):
            guesses.append(reads[-1])
            return choose(self, *waiting)

        with (
            patch.object(DistributedPipelineEngine, "_look_ahead", looks), patch.object(Lookahead, "choose", chosen),
            _Route(
                seconds=0.002, guesser=_Guesser(requests=2), lookahead_tokens=3, max_active_sequences=2,
                prefill_chunk_tokens=8, prefill_inflight_chunks=2,
            ) as route,
        ):
            text = [word % 40 for word in range(200)]
            futures = [route.ask([5, 6], 60, client=1), route.ask(text, 5, client=2)]
            for prompt, future in zip(([5, 6], text), futures):
                self.assertEqual(list(future.result(20).token_ids), answer(prompt, 60)[:len(future.result().token_ids)])
        self.assertTrue(any(reads))
        self.assertTrue(guesses)
        self.assertFalse(any(guesses))

    def test_sampled_answers_do_not_change(self) -> None:
        results = []
        for ahead in (0, 3):
            with _Route(
                seconds=0.001, guesser=_Guesser(1.0) if ahead else None, lookahead_tokens=ahead
            ) as route:
                result = route.ask([5, 6, 7], 40, temperature=0.8, sampling_seed=b"7" * 32).result(20)
                results.append(result.token_ids)
                if ahead:
                    stats = route.engine.lookahead_stats
                    self.assertTrue(0 < stats["right_guesses"] < stats["sent_guesses"])
        self.assertEqual(*results)

    def test_a_small_model_that_breaks_only_ends_its_guesses(self) -> None:
        guesser = _Guesser(fails_at=10)
        with _Route(seconds=0.001, guesser=guesser, lookahead_tokens=3) as route:
            for client in range(2):
                result = route.ask([5, 6, 7], 40, client=client).result(20)
                self.assertEqual(list(result.token_ids), answer([5, 6, 7], 40))
            self.assertEqual(len(guesser.asked), 10)

    def test_a_chat_that_waits_does_not_stop_the_guesses_of_another(self) -> None:
        # The small model never answers about the first one.
        guesser = _Guesser(requests=2)
        draft, thinking = guesser.draft_for_request, threading.Event()

        def slow_for_one(request_id: int, words: tuple[int, ...], max_tokens: int) -> tuple[int, ...]:
            if words[0] == 5:
                thinking.wait(10)
            return draft(request_id, words, max_tokens)

        guesser.draft_for_request = slow_for_one
        with _Route(seconds=0.002, guesser=guesser, lookahead_tokens=3, max_active_sequences=2) as route:
            futures = [route.ask(prompt, 40, client=index) for index, prompt in enumerate(([5, 6], [0, 1, 2, 3]))]
            for prompt, future in zip(([5, 6], [0, 1, 2, 3]), futures):
                self.assertEqual(list(future.result(8).token_ids), answer(prompt, 40))
            thinking.set()


def begin(lookahead: Lookahead, owner: int, prompt: list[int], limit: int = 100):
    return lookahead.begin(
        owner, GenerationInput(owner, torch.tensor([prompt]), limit, eos_token_ids=frozenset({STOP}))
    )


class LookaheadChoiceTests(unittest.TestCase):
    """What to send, without a route."""

    @staticmethod
    def request(lookahead: Lookahead, owner: int, *sent: float, ready: float | None = None, limit: int = 100):
        """A request with a certain word and some guesses on the route."""

        ahead = begin(lookahead, owner, [1, 2], limit)
        lookahead.pending(ahead, 0, alone=False)
        for chance in sent:
            ahead.ready = Guess(3, chance, False)
            lookahead.send(ahead)
        ahead.ready = None if ready is None else Guess(4, ready, False)
        return ahead

    @staticmethod
    def choose(lookahead: Lookahead, *requests):
        lookahead.route_seconds = 60.0  # no answer is about to arrive
        now = time.perf_counter()
        return lookahead.choose([Waiting(ahead, now, now) for ahead in requests], lambda: False)

    def test_a_guess_is_sent_while_it_cannot_delay_the_right_word(self) -> None:
        lookahead = Lookahead(4)
        lookahead.route_seconds, lookahead.root_seconds = 0.100, 0.020
        unlikely, likely = (self.request(lookahead, 1, ready=chance) for chance in (0.1, 0.9))
        for ahead, now, pays in (
            (unlikely, 0.079, True),
            # The root would still be busy when the answer arrives.
            (unlikely, 0.085, False), (likely, 0.085, True), (likely, 0.101, False),
        ):
            with self.subTest(chance=ahead.ready.chance, now=now):
                self.assertEqual(lookahead.pays(ahead, [Waiting(ahead, 0.0, 0.0)], now), pays)

    def test_a_guess_does_not_delay_the_certain_word_of_another_request(self) -> None:
        lookahead = Lookahead(4)
        lookahead.route_seconds, lookahead.root_seconds = 0.100, 0.020
        mine = self.request(lookahead, 1, ready=0.3)
        # The answer of the other one is about to arrive and needs the root,
        # except when the word that follows it is probably on its way.
        for other, left, pays in (
            (self.request(lookahead, 2), 0.0, True), (self.request(lookahead, 2), -0.060, False),
            (self.request(lookahead, 2, 0.95), -0.060, True),
        ):
            with self.subTest(left=left, sent=len(other.sent)):
                waiting = [Waiting(mine, 0.0, 0.0), Waiting(other, left, left)]
                self.assertEqual(lookahead.pays(mine, waiting, 0.030), pays)

    def test_a_guess_travels_while_it_makes_more_words_count(self) -> None:
        lookahead = Lookahead(4)
        one = self.request(lookahead, 1, 0.8, 0.8, ready=0.8)  # three words
        for alone, step, chance, fits in (
            (0.0, 0.0, 0.1, True), (0.100, 0.0, 0.1, True),  # nothing measured yet
            (0.100, 0.025, 0.1, True),  # the slowest stage has a turn for it
            # Four words would take a third longer than three.
            (0.099, 0.033, 0.8, False), (0.099, 0.033, 1.0, False),
            # They would take a tenth longer. Of the three, 2.44 count.
            (0.100, 0.0275, 0.42, True), (0.100, 0.0275, 0.35, False),
        ):
            lookahead.alone_seconds, lookahead.step_seconds = alone, step
            one.ready = Guess(4, chance, False)
            with self.subTest(alone=alone, step=step, chance=chance):
                self.assertIs(self.choose(lookahead, one), one if fits else None)
        # The certain word of another request takes the last turn.
        lookahead.step_seconds = 0.025
        self.assertIs(self.choose(lookahead, one), one)
        two = self.request(lookahead, 2, ready=0.9)
        self.assertIsNone(self.choose(lookahead, one))
        lookahead.forget(one)
        self.assertIs(self.choose(lookahead, two), two)
        # Two words may always travel, and never more than the option allows.
        lookahead.step_seconds = 0.100
        self.assertIs(self.choose(lookahead, two), two)
        lookahead.step_seconds = 0.001
        for _ in range(4):
            two.ready = Guess(3, 0.9, False)
            self.assertIs(self.choose(lookahead, two), two)
            lookahead.send(two)
        two.ready = Guess(3, 0.9, False)
        self.assertIsNone(self.choose(lookahead, two))

    def test_a_word_that_returns_leaves_its_place(self) -> None:
        lookahead = Lookahead(2)
        one = self.request(lookahead, 1, 0.9, 0.9, ready=0.9)
        self.assertIsNone(self.choose(lookahead, one))
        self.assertTrue(lookahead.answered(one, 3, step=0, started_at=0.0, arrived=0.1))
        self.assertIs(self.choose(lookahead, one), one)
        # Only a word without company says how long a trip takes.
        self.assertEqual((lookahead.route_seconds, lookahead.alone_seconds), (60.0, 0.0))
        lookahead.pending(one, 7, alone=True)
        lookahead.answered(one, 3, step=7, started_at=1.0, arrived=1.3)
        self.assertAlmostEqual(lookahead.alone_seconds, 0.3)

    def test_the_first_guess_of_the_small_model_is_enough(self) -> None:
        guesser, slow = _Guesser(requests=2), threading.Event()
        lookahead, draft = Lookahead(4, guesser), guesser.draft_for_request

        def slow_for_one(request_id: int, words: tuple[int, ...], max_tokens: int) -> tuple[int, ...]:
            if request_id == 2:
                slow.wait(10)
            return draft(request_id, words, max_tokens)

        guesser.draft_for_request = slow_for_one
        try:
            one, two = (self.request(lookahead, owner) for owner in (1, 2))
            self.assertIs(self.choose(lookahead, two, one), one)
        finally:
            slow.set()
            lookahead.close()

    def test_the_guess_that_may_save_more_time_goes_first(self) -> None:
        lookahead = Lookahead(8)
        first, second, ends = (
            self.request(lookahead, 1, 0.9, ready=0.7), self.request(lookahead, 2, ready=0.65),
            self.request(lookahead, 3, ready=0.99),
        )
        ends.ready = Guess(STOP, 0.99, False)  # nobody guesses the end of a text
        self.assertIs(self.choose(lookahead, first, second, ends), second)
        lookahead.send(second)
        self.assertIs(self.choose(lookahead, first, second, ends), first)
        self.assertIsNone(self.choose(lookahead, ends))
        # The answer that reaches its limit has no place for another word.
        self.assertIsNone(self.choose(lookahead, self.request(lookahead, 4, ready=0.9, limit=1)))
        # Right behind its word it saves a trip, and nothing when the answer comes.
        old, new = self.request(lookahead, 5, ready=0.8), self.request(lookahead, 6, ready=0.5)
        now = time.perf_counter()
        waiting = [Waiting(old, now - 50, now - 50), Waiting(new, now, now)]
        self.assertIs(lookahead.choose(waiting, lambda: False), new)

    def test_the_small_model_only_thinks_of_words_that_may_have_a_place(self) -> None:
        guesser = _Guesser(requests=4)
        lookahead = Lookahead(2, guesser)

        def thought(words_leave) -> list[int]:
            """The requests that the model thought of meanwhile."""

            guesser.asked.clear()
            words_leave()
            lookahead.model._pool.submit(int).result(5)
            return [words[0] for words in guesser.asked]

        requests = {}
        for owner in (1, 2, 3):
            self.assertEqual(
                thought(lambda: requests.update({owner: begin(lookahead, owner, [owner])})), [owner]
            )
        self.assertEqual(thought(lambda: lookahead.pending(requests[1], 0, alone=True)), [1])
        self.assertIs(self.choose(lookahead, requests[1]), requests[1])
        self.assertEqual(thought(lambda: lookahead.send(requests[1])), [1])
        # The route is full, but its next answer leaves a place if the guess was right.
        self.assertEqual(thought(lambda: lookahead.pending(requests[2], 0, alone=False)), [2])
        lookahead.answered(requests[1], STOP, step=0, started_at=0.0, arrived=0.0)  # and it was wrong
        self.assertEqual(thought(lambda: lookahead.pending(requests[1], 1, alone=False)), [1])
        self.assertEqual(thought(lambda: lookahead.pending(requests[3], 0, alone=False)), [])
        self.assertEqual(thought(lambda: begin(lookahead, 4, [4])), [])
        lookahead.close()

    def test_two_words_that_left_together_measure_the_slowest_stage(self) -> None:
        lookahead = Lookahead(8)
        lookahead.root_seconds = 0.010
        one, two = self.request(lookahead, 1), self.request(lookahead, 2)
        lookahead._route.extend([one, two] * 3)
        for ahead, left, came in (
            (one, 1.000, 1.100), (two, 1.010, 1.130),  # one behind the other
            (one, 1.110, 1.210), (two, 1.140, 1.240),  # apart
            (one, 1.220, 1.400), (two, 1.220, 1.400),  # in the same batch
        ):
            lookahead.answered(ahead, 7, step=0, started_at=left, arrived=came)
        self.assertAlmostEqual(lookahead.step_seconds, 0.030)

    def test_the_small_model_follows_as_many_requests_as_it_can(self) -> None:
        for places in (1, 2):
            guesser = _Guesser(requests=places)
            lookahead = Lookahead(8, guesser)
            requests = [begin(lookahead, owner, [owner, 2]) for owner in (1, 2)]
            for step, ahead in enumerate(requests):
                lookahead.pending(ahead, step, alone=False)
            sent = []
            while (ahead := self.choose(lookahead, *requests)) and len(sent) < 4:
                lookahead.send(ahead)
                sent.append(ahead.owner)
            self.assertEqual(set(sent), {1} if places == 1 else {1, 2})
            # The one that waited for a place takes it, and reads what it needs.
            lookahead.forget(requests[0])
            guesser.asked.clear()
            requests[1].sent.clear()
            requests[1].ready = None
            requests[1].lookup.extend(range(3, 400 % VOCABULARY))
            self.assertIs(self.choose(lookahead, requests[1]), requests[1])
            lookahead.close()
            self.assertEqual(guesser.released, [1])


class LookaheadOptionTests(unittest.TestCase):
    def test_the_option_is_bounded_and_excludes_verification_waves(self) -> None:
        common = dict(model_name="fake", boundaries=(0, 2, 4))
        self.assertEqual(PipelineEngineConfig(**common).lookahead_tokens, 0)
        self.assertEqual(PipelineEngineConfig(**common, lookahead_tokens=16).lookahead_tokens, 16)
        for invalid in (
            {"lookahead_tokens": -1}, {"lookahead_tokens": 17}, {"lookahead_tokens": True},
            {"lookahead_tokens": 2, "speculative_max_draft_tokens": 4},
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                PipelineEngineConfig(**common, **invalid)


if __name__ == "__main__":
    unittest.main()
