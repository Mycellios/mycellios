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
from distributed_runtime.lookahead import Guess, Lookahead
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

    def __init__(self, right: float = 1.0, *, seed: int = 1, seconds: float = 0.0, fails_at: int = -1) -> None:
        self.right, self.random, self.seconds, self.fails_at = right, random.Random(seed), seconds, fails_at
        self.asked: list[tuple[int, ...]] = []
        self.released: list[int] = []

    def draft_for_request(self, request_id: int, words: tuple[int, ...], max_tokens: int) -> tuple[int, ...]:
        self.asked.append(words)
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

    def ask(self, prompt: list[int], count: int, *, client: int = 1, **request):
        return self.engine.submit([
            GenerationInput(client, torch.tensor([prompt]), count, eos_token_ids=frozenset({STOP}), **request)
        ])[0]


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
        # Four equal stages could be four times as fast.
        self.assertLess(taken[3], taken[0] / 2)

    def test_the_right_word_does_not_wait_for_the_useless_ones(self) -> None:
        with _Route(stages=2, guesser=_Guesser(0.0), lookahead_tokens=3) as route:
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

    def test_requests_that_share_the_route_send_no_guesses(self) -> None:
        with _Route(
            seconds=0.001, guesser=_Guesser(0.8), lookahead_tokens=3, max_active_sequences=2
        ) as route:
            prompts = [[5, 6, 7], [8, 9], [1, 2, 3, 4]]
            futures = [route.ask(prompt, 40, client=index) for index, prompt in enumerate(prompts)]
            for prompt, future in zip(prompts, futures):
                self.assertEqual(list(future.result(30).token_ids), answer(prompt, 40))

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

    def test_a_guess_is_sent_while_it_cannot_delay_the_right_word(self) -> None:
        lookahead = Lookahead(4)
        lookahead.route_seconds, lookahead.root_seconds = 0.100, 0.020
        ahead = lookahead.begin(1, [1, 2, 3, 4, 1, 2])
        unlikely, likely = Guess(3, 0.1, False), Guess(3, 0.9, False)
        self.assertTrue(lookahead.pays(ahead, unlikely, started_at=0.0, now=0.079))
        # The root would still be busy when the answer arrives.
        self.assertFalse(lookahead.pays(ahead, unlikely, started_at=0.0, now=0.085))
        self.assertTrue(lookahead.pays(ahead, likely, started_at=0.0, now=0.085))
        self.assertFalse(lookahead.pays(ahead, likely, started_at=0.0, now=0.101))

    def test_only_as_many_guesses_travel_as_stages_can_work_at_once(self) -> None:
        lookahead = Lookahead(8)
        ahead = lookahead.begin(1, [1, 2])
        ahead.sent.extend([Guess(3, 0.9, False)] * 2)
        self.assertTrue(lookahead.room(ahead))  # nothing measured yet
        lookahead.alone_seconds, lookahead.step_seconds = 0.100, 0.030
        self.assertTrue(lookahead.room(ahead))
        ahead.sent.append(Guess(3, 0.9, False))
        self.assertFalse(lookahead.room(ahead))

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
