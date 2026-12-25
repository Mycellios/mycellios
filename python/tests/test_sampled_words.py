"""Words drawn at random by the last stage.

The routes are real: the engine, its scheduler and the loop of every stage talk
over TCP. Only the model is small. The scores of its next word depend on every
word that it has read and on their order, so any word that is missing, kept
after a wrong guess or drawn with another number changes what comes next.

The expected answers come from the previous way to draw a word, in plain Python.
"""

from __future__ import annotations

from collections import Counter
from concurrent.futures import CancelledError
from dataclasses import replace
import itertools
import os
import queue
import random
import socket
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import numpy as np
import torch

from distributed_runtime import engine as engine_module, stage as stage_module
from distributed_runtime.conversations import Conversations
from distributed_runtime.engine import DistributedPipelineEngine, GenerationInput, PipelineEngineConfig
from distributed_runtime.local_engine import LocalPipelineEngine
from distributed_runtime.lossless_sampling import CounterSamplingRng, probabilities_from_logits
from distributed_runtime.protocol import (
    SAMPLING_PAYLOAD,
    Frame,
    FrameType,
    StageAbility,
    TensorCodec,
    recv_frame,
    send_frame,
)
from distributed_runtime.sampled_words import (
    WordDice,
    answer_seed,
    draw_word,
    follow_sampling,
    forward_frames,
    route_abilities,
)

VOCABULARY = 40
SEED = b"mycellios" + bytes(23)


def summary(words, start: int = 17) -> int:
    for word in words:
        start = (start * 31 + int(word) + 1) % 16_777_213  # exact as float32
    return start


def scores_after(text: int) -> np.ndarray:
    return np.random.default_rng(text).normal(0.0, 2.0, VOCABULARY).astype(np.float32)


def expected(prompt, count: int, *, temperature: float = 0.0, top_p: float = 1.0, seed: bytes = SEED, counter: int = 0):
    """The answer of the model as the previous implementation drew it."""

    numbers, words = CounterSamplingRng(seed, counter), list(prompt)
    for _ in range(count):
        scores = scores_after(summary(words))
        if temperature:
            chances = probabilities_from_logits(scores.tolist(), temperature=temperature, top_p=top_p)
            words.append(numbers.categorical(chances))
        else:
            words.append(int(scores.argmax()))
    return tuple(words[len(prompt):])


class _Model:
    """One stage. Its rows carry the word, its place and a summary of the text."""

    hidden_size, parameter_bytes, loader = 4, 1, "fake"

    def __init__(self, spec) -> None:
        self.spec = spec
        self.words: dict[int, list[int]] = {}
        self.batches: list[tuple[int, ...]] = []

    def begin(self, request_id: int) -> None:
        assert request_id not in self.words
        self.words[request_id] = []

    def begin_from(self, request_id: int, source: int, count: int) -> None:
        assert count <= len(self.words[source])
        self.begin(request_id)
        self.words[request_id] = self.words[source][:count]

    def end(self, request_id: int) -> None:
        self.words.pop(request_id, None)

    def truncate(self, request_id: int, count: int) -> None:
        assert count <= len(self.words[request_id])
        del self.words[request_id][count:]

    def sequence_length(self, request_id: int) -> int:
        return len(self.words[request_id])

    def _read(self, request_id: int, words, places) -> torch.Tensor:
        known, rows = self.words[request_id], torch.zeros((1, len(words), 4))
        for index, (word, place) in enumerate(zip(words, places, strict=True)):
            assert place == len(known), f"word for place {place}, but {len(known)} are known"
            known.append(int(word))
            rows[0, index, :3] = torch.tensor([word, place, summary(known)], dtype=torch.float32)
        return rows

    def forward_ids(self, request_id: int, input_ids: torch.Tensor) -> torch.Tensor:
        words, start = input_ids[0].tolist(), len(self.words[request_id])
        return self._read(request_id, words, range(start, start + len(words)))

    def forward_ids_with_tokens(self, request_id: int, input_ids: torch.Tensor, *, token_mode: str = "last"):
        rows = self.forward_ids(request_id, input_ids)
        return rows, self._likeliest(rows, token_mode)

    def forward_hidden(self, request_id: int, hidden: torch.Tensor, *, token_mode: str = "last"):
        rows = self._read(request_id, hidden[0, :, 0].tolist(), hidden[0, :, 1].tolist())
        return rows, self._likeliest(rows, token_mode)

    def _likeliest(self, rows: torch.Tensor, token_mode: str):
        if not self.spec.last or token_mode == "none":
            return None
        words = tuple(int(row.argmax()) for row in self._scores(rows))
        return words if token_mode == "all" else words[-1]

    @staticmethod
    def _scores(rows: torch.Tensor) -> np.ndarray:
        return np.stack([scores_after(int(text)) for text in rows[0, :, 2].tolist()])

    def close(self) -> None:
        pass


class _Greedy(_Model):
    """A backend that only gives the likeliest words."""


class _Torch(_Model):
    """A backend that scores the words of its last output."""

    def project_sampling_logits(self, hidden: torch.Tensor) -> torch.Tensor:
        return torch.from_numpy(self._scores(hidden))[None]


class _LlamaCpp(_Model):
    """A backend that scores the words while it reads."""

    def forward_scores(self, request_id: int, values: torch.Tensor, *, all_rows: bool = False) -> np.ndarray:
        if self.spec.first:
            rows = self.forward_ids(request_id, values)
        else:
            rows = self.forward_hidden(request_id, values, token_mode="none")[0]
        return self._scores(rows if all_rows else rows[:, -1:])


class _One(_LlamaCpp):
    """A backend with room for a single request."""

    max_active_requests = 1


class _Batched(_Torch):
    """A backend that runs the waves of several requests at once."""

    def physical_batch_key(self, request_id: int, *, token_count: int, token_mode: str):
        return token_count, token_mode

    def forward_hidden_batch(self, request_ids, hidden_states, *, token_mode: str = "last"):
        self.batches.append(tuple(request_ids))
        return tuple(
            self.forward_hidden(request_id, hidden, token_mode=token_mode)
            for request_id, hidden in zip(request_ids, hidden_states, strict=True)
        )


class _Guesser:
    """A small model that knows an answer and is wrong some of the time."""

    strategy, max_draft_tokens = "test", 4

    def __init__(self, prompt, words, right: float) -> None:
        self.text, self.right, self.random = (*prompt, *words), right, random.Random(3)

    def draft(self, history, max_tokens: int) -> tuple[int, ...]:
        following = self.text[len(history):len(history) + max_tokens]
        return tuple(
            word if self.random.random() < self.right else (word + 1) % VOCABULARY for word in following
        )

    def draft_for_request(self, _request_id, history, max_tokens: int) -> tuple[int, ...]:
        return self.draft(history, max_tokens)

    def release_request(self, _request_id) -> None:
        pass


class _Threads:
    """Stages that run in this process instead of in their own."""

    Event, Queue = threading.Event, queue.Queue

    class Process(threading.Thread):
        pid = exitcode = None

        def __init__(self, *, target, args, name: str) -> None:
            super().__init__(target=target, args=args, name=name, daemon=True)

        def run(self) -> None:
            code = 1
            try:
                super().run()
                code = 0
            finally:
                self.exitcode = code

        def terminate(self) -> None:
            pass


class _Route:
    """A real engine and the real loops of its stages."""

    def __init__(
        self, backend=_Torch, *, stages: int = 3, older: tuple[int, ...] = (), guesser=None, others=_Model, **config
    ) -> None:
        self.stages: dict[int, _Model] = {}
        self.dice: dict[int, WordDice] = {}  # those of the last stage
        abilities, follow = stage_module.route_abilities, stage_module.follow_sampling

        def build(stage_config) -> _Model:
            runner = (backend if stage_config.spec.last else others)(stage_config.spec)
            self.stages[stage_config.spec.layer_start] = runner
            return runner

        def declared(runner, **where) -> int:  # an older stage says nothing
            return 0 if runner.spec.layer_start in older else abilities(runner, **where)

        def followed(frame, dice, active, downstream) -> None:
            follow(frame, dice, active, downstream)
            if downstream is None:
                self.dice = dice

        model = SimpleNamespace(num_hidden_layers=stages, hidden_size=4, max_position_embeddings=512)
        patches = (
            patch.object(engine_module.AutoConfig, "from_pretrained", return_value=model),
            patch.object(engine_module, "resolve_model_snapshot", return_value="fake"),
            patch.object(engine_module, "model_artifact_reference", return_value=SimpleNamespace(
                snapshot_identity=1, identity="sha256:" + "a" * 64, canonical_source="fake", canonical_revision=None,
            )),
            patch.object(engine_module, "StageRunner", lambda spec, **_options: others(spec)),
            patch.object(engine_module.mp, "get_context", lambda _method: _Threads),
            patch.object(stage_module, "build_stage_runner", build),
            patch.object(stage_module, "route_abilities", declared),
        )
        self.patched = patch.object(stage_module, "follow_sampling", followed)
        self.patched.start()
        for each in patches:
            each.start()
        try:
            self.engine = DistributedPipelineEngine(
                PipelineEngineConfig(
                    model_name="fake", boundaries=tuple(range(stages + 1)), codec=TensorCodec.FP32,
                    route_probe_interval_seconds=0.0, startup_timeout_seconds=10.0,
                    max_active_sequences=config.pop("max_active_sequences", 1), **config,
                ),
                draft_provider=guesser,
            )
        finally:
            for each in patches:
                each.stop()

    def __enter__(self) -> _Route:
        return self

    def __exit__(self, *_error) -> None:
        self.engine.close()
        self.patched.stop()

    def ask(self, prompt, count: int, *, client: int = 1, on_token=None, **request):
        if request.get("temperature"):
            request.setdefault("sampling_seed", SEED)
        return self.engine.submit(
            [GenerationInput(client, torch.tensor([list(prompt)]), count, **request)], on_token
        )[0]

    def answer(self, prompt, count: int, **request) -> tuple[int, ...]:
        return self.ask(prompt, count, **request).result(20).token_ids


class DrawnWordTests(unittest.TestCase):
    def test_it_is_the_word_that_the_previous_way_drew(self) -> None:
        chance, drawn = np.random.default_rng(5), Counter()
        for case in range(600):
            size = int(chance.integers(1, 400))
            scores = chance.normal(0, chance.choice([0.1, 2, 9]), size).astype(np.float32)
            temperature, top_p = float(chance.uniform(0.05, 2)), float(chance.choice([1.0, 0.95, 0.5, 0.01]))
            number = CounterSamplingRng(SEED, case).uniform()
            word = draw_word(scores, temperature=temperature, top_p=top_p, number=number)
            chances = probabilities_from_logits(scores.tolist(), temperature=temperature, top_p=top_p)
            self.assertEqual(word, CounterSamplingRng(SEED, case).categorical(chances), (case, temperature, top_p))
            drawn[word == int(scores.argmax())] += 1
        self.assertGreater(min(drawn.values()), 100)  # neither always nor never the likeliest

    def test_top_p_counts_words_that_only_matter_together(self) -> None:
        # One word as likely as a hundred thousand others that are far below it.
        for gap in (5.0, 11.5, 18.0):
            scores = np.full(100_000, -gap, dtype=np.float32)
            scores[70_000] = 0.0
            for top_p in (0.5, 0.9, 0.999):
                weights = np.exp(scores.astype(np.float64))
                kept = 1 + max(0, int(np.ceil((top_p * weights.sum() - 1) / weights[0])))
                with self.subTest(gap=gap, top_p=top_p):
                    drawn = {
                        draw_word(scores, temperature=1.0, top_p=top_p, number=number)
                        for number in (0.0, 0.3, 0.6, 0.999999)
                    }
                    # The others keep their order, so the first ones are chosen.
                    self.assertLessEqual(max(drawn - {70_000}, default=0), kept)
                    self.assertEqual(drawn == {70_000}, kept == 1)

    def test_each_word_comes_out_as_often_as_it_is_likely(self) -> None:
        scores = np.log(np.array([0.5, 0.25, 0.15, 0.07, 0.03], dtype=np.float32))
        numbers, total = CounterSamplingRng(SEED), 20_000
        drawn = Counter(draw_word(scores, temperature=1.0, top_p=1.0, number=numbers.uniform()) for _ in range(total))
        for word, chance in enumerate((0.5, 0.25, 0.15, 0.07, 0.03)):
            self.assertAlmostEqual(drawn[word] / total, chance, delta=0.012)

    def test_the_ends_of_the_range_and_scores_that_are_not_numbers(self) -> None:
        scores = np.array([1.0, 3.0, 2.0], dtype=np.float32)
        self.assertEqual(draw_word(scores, temperature=1.0, top_p=1.0, number=0.0), 0)
        self.assertEqual(draw_word(scores, temperature=1.0, top_p=1.0, number=1 - 2**-53), 2)
        self.assertEqual(draw_word(scores, temperature=0.001, top_p=1.0, number=0.999), 1)
        self.assertEqual(draw_word(scores, temperature=1.0, top_p=1e-9, number=0.999), 1)
        for wrong in ([], [[1.0]], [1.0, float("nan")], [1.0, float("inf")]):
            with self.subTest(wrong=wrong), self.assertRaises(ValueError):
                draw_word(np.array(wrong, dtype=np.float32), temperature=1.0, top_p=1.0, number=0.5)

    def test_the_number_of_a_word_depends_on_its_place(self) -> None:
        dice = WordDice(SEED, 5, 0.8, 0.9, 10)
        rows = [scores_after(text) for text in range(6)]
        together = dice.words(rows, 15)  # the words after the places 10 to 15
        self.assertEqual(together, tuple(dice.words([row], 10 + index)[0] for index, row in enumerate(rows)))
        self.assertEqual(together[2:], dice.words(rows[2:], 15))
        first = CounterSamplingRng(SEED, 5).uniform()
        self.assertEqual(together[0], draw_word(rows[0], temperature=0.8, top_p=0.9, number=first))
        with self.assertRaises(ValueError):
            WordDice(SEED, 0, 0.8, 0.9, 10).words(rows[:1], 9)  # still inside the prompt

    def test_what_a_request_asks_is_checked(self) -> None:
        for wrong in (
            (b"short", 0, 1.0, 1.0, 1), (SEED, -1, 1.0, 1.0, 1), (SEED, 0, 0.0, 1.0, 1), (SEED, 0, float("nan"), 1.0, 1),
            (SEED, 0, 1.0, 0.0, 1), (SEED, 0, 1.0, 1.1, 1), (SEED, 0, 1.0, 1.0, 0),
        ):
            with self.subTest(wrong=wrong), self.assertRaises(ValueError):
                WordDice(*wrong)

    def test_a_chosen_seed_repeats_an_answer_without_naming_the_client(self) -> None:
        hello, bye = torch.tensor([[1, 2, 3]]), torch.tensor([[1, 2, 4]])
        self.assertEqual(answer_seed(7, hello), answer_seed(7, hello.clone()))
        self.assertEqual(len({answer_seed(7, hello), answer_seed(8, hello), answer_seed(7, bye)}), 3)
        self.assertNotEqual(answer_seed(None, hello), answer_seed(None, hello))
        self.assertEqual(len(answer_seed(None, hello)), 32)


class SamplingFrameTests(unittest.TestCase):
    def setUp(self) -> None:
        self.root, self.stage = socket.socketpair()
        self.addCleanup(self.root.close)
        self.addCleanup(self.stage.close)

    def test_the_frame_carries_everything_that_draws_a_word(self) -> None:
        payload = SAMPLING_PAYLOAD.pack(SEED, 2**63, 0.7, 0.9)
        send_frame(self.root, FrameType.SAMPLING, 9, token_count=12, payload=payload)
        self.assertEqual(WordDice.from_frame(recv_frame(self.stage)), WordDice(SEED, 2**63, 0.7, 0.9, 12))
        send_frame(self.root, FrameType.SAMPLING, 9)
        self.assertIsNone(WordDice.from_frame(recv_frame(self.stage)))
        for wrong in (
            {"token_count": 0}, {"payload": b""}, {"payload": payload[:-1]}, {"step": 1}, {"flags": 1}, {"hidden_size": 1},
        ):
            with self.subTest(wrong=wrong), self.assertRaisesRegex(ValueError, "SAMPLING"):
                send_frame(self.root, FrameType.SAMPLING, 9, **{"token_count": 12, "payload": payload, **wrong})

    def test_only_the_last_stage_keeps_it(self) -> None:
        frame = Frame(FrameType.SAMPLING, 0, 9, 0, 12, 0, SAMPLING_PAYLOAD.pack(SEED, 0, 0.7, 0.9))
        greedy = Frame(FrameType.SAMPLING, 0, 9, 0, 0, 0, b"")
        dice: dict[int, WordDice] = {}
        follow_sampling(frame, dice, {9}, self.root)
        passed = recv_frame(self.stage)
        self.assertEqual((dice, WordDice.from_frame(passed)), ({}, WordDice.from_frame(frame)))
        follow_sampling(frame, dice, {9}, None)
        self.assertEqual(dice, {9: WordDice(SEED, 0, 0.7, 0.9, 12)})
        follow_sampling(greedy, dice, {9}, None)
        self.assertEqual(dice, {})
        with self.assertRaisesRegex(ValueError, "not active"):
            follow_sampling(frame, dice, {8}, None)

    def test_a_route_can_do_what_all_its_stages_can(self) -> None:
        spec = SimpleNamespace(last=True)
        everything = (
            StageAbility.DECLARED | StageAbility.DRAWS_WORDS | StageAbility.COPIES_BEGINNINGS | StageAbility.HOLDS_SEVERAL
        )
        for backend in (_Torch, _LlamaCpp):
            self.assertEqual(route_abilities(backend(spec), last=True), everything)
        greedy = route_abilities(_Greedy(spec), last=True)
        self.assertEqual(greedy, everything & ~StageAbility.DRAWS_WORDS)
        one = route_abilities(_One(spec), last=True)
        self.assertEqual(one, everything & ~StageAbility.HOLDS_SEVERAL)
        # A middle stage only has to pass the words on.
        self.assertEqual(route_abilities(_Model(spec), last=False, later=everything), everything)
        self.assertEqual(route_abilities(_Model(spec), last=False, later=greedy), greedy)
        self.assertEqual(route_abilities(_Model(spec), last=False, later=0), 0)
        # What a newer stage says and this one does not understand is not passed on.
        self.assertEqual(route_abilities(_Model(spec), last=False, later=everything | 64), everything)
        self.assertEqual(
            route_abilities(SimpleNamespace(), last=False, later=everything),
            everything & ~StageAbility.COPIES_BEGINNINGS,
        )

    def test_a_batch_does_not_mix_drawn_and_likeliest_words(self) -> None:
        runner = _Batched(SimpleNamespace(last=True, first=False))
        rows = _Model(SimpleNamespace(last=False))
        for request_id in (1, 2):
            runner.begin(request_id)
            rows.begin(request_id)
        frames = tuple(Frame(FrameType.ACTIVATION, 0, each, 0, 1, 4, b"") for each in (1, 2))
        hidden = tuple(rows.forward_ids(each, torch.tensor([[each]])) for each in (1, 2))
        one = {1: WordDice(SEED, 0, 0.7, 1.0, 1)}
        with self.assertRaisesRegex(ValueError, "cannot mix"):
            forward_frames(runner, frames, hidden, token_mode="last", last=True, dice=one)
        self.assertEqual((runner.batches, runner.words), ([], {1: [], 2: []}))  # nothing was read


class SampledRouteTests(unittest.TestCase):
    PROMPT = (5, 6, 7, 8)

    def test_the_last_stage_draws_the_same_words_that_the_root_drew(self) -> None:
        for backend in (_Torch, _LlamaCpp):
            for stages, older in ((2, ()), (4, ()), (2, (1,)), (4, (2,)), (4, (3,))):
                if older and backend is _LlamaCpp:
                    continue  # an older stage could not score its words
                with self.subTest(backend=backend.__name__, stages=stages, older=older), _Route(
                    backend, stages=stages, older=older
                ) as route:
                    self.assertEqual("draws_words" in route.engine.route_abilities, not older)
                    for temperature, top_p in ((0.7, 1.0), (1.5, 0.9), (0.0, 1.0)):
                        self.assertEqual(
                            route.answer(self.PROMPT, 40, temperature=temperature, top_p=top_p),
                            expected(self.PROMPT, 40, temperature=temperature, top_p=top_p),
                        )

    def test_a_word_returns_in_four_bytes(self) -> None:
        returned = {}
        for older in ((), (2,)):
            with _Route(older=older) as route:
                route.answer(self.PROMPT, 20, temperature=0.7)
            (metrics,) = [each for each in route.engine.stage_metrics if each.get("stage") == 2 and "bytes_out" in each]
            returned[bool(older)] = metrics["bytes_out"]
        self.assertGreaterEqual(returned[True] - returned[False], 20 * 4 * (VOCABULARY - 1))

    def test_long_prompts_and_guessed_words_do_not_change_the_answer(self) -> None:
        prompt = tuple(range(30))
        words = expected(prompt, 60, temperature=0.8, top_p=0.95)
        for backend, (name, options) in itertools.product((_Torch, _LlamaCpp), (
            ("chunks", {"prefill_chunk_tokens": 7, "prefill_inflight_chunks": 2}),
            ("lookahead", {"lookahead_tokens": 2}),
            ("verification", {"speculative_max_draft_tokens": 4, "speculation_probe": True}),
            ("verification waves", {
                "speculative_max_draft_tokens": 4, "speculative_inflight_waves": 2, "speculative_inflight_bytes": 1 << 20,
            }),
        )):
            for right in (0.0, 0.6, 1.0):
                guesser = None if name == "chunks" else _Guesser(prompt, words, right)
                with self.subTest(backend=backend.__name__, name=name, right=right), _Route(
                    backend, guesser=guesser, **options
                ) as route:
                    self.assertEqual(route.answer(prompt, 60, temperature=0.8, top_p=0.95), words)
                    if name == "lookahead":
                        self.assertGreater(route.engine.lookahead_stats["sent_guesses"], 0)
                    elif guesser is not None and right == 1.0:
                        self.assertGreater(route.engine.speculation_stats["accepted_tokens"], 20)

    def test_a_chat_can_draw_the_words_of_some_turns_only(self) -> None:
        for older in ((), (2,)):
            with self.subTest(older=older), _Route(older=older, max_retained_sessions=2) as route:
                text = list(self.PROMPT)
                for turn, temperature in enumerate((0.9, 0.0, 1.2, 0.9)):
                    seed = bytes([turn]) * 32
                    words = route.answer(
                        text, 15, client=turn, session_key="chat", temperature=temperature, sampling_seed=seed
                        if temperature else None,
                    )
                    self.assertEqual(words, expected(text, 15, temperature=temperature, seed=seed))
                    text += [*words, 3, turn]
                self.assertEqual(route.engine.session_stats["reuse_hits"], 3)

    def test_a_chat_that_begins_with_a_common_text_draws_its_own_words(self) -> None:
        with patch.object(engine_module, "MIN_COMMON_TOKENS", 2), _Route(
            max_retained_sessions=3, share_common_beginnings=True
        ) as route:
            for client, own in enumerate(((20, 21), (30,), (31, 32, 33))):
                prompt = (*self.PROMPT, *own)
                self.assertEqual(
                    route.answer(prompt, 20, client=client, session_key=f"chat-{client}", common_tokens=4, temperature=0.9),
                    expected(prompt, 20, temperature=0.9),
                )
            self.assertEqual(route.engine.session_stats["shared_beginnings"], 2)

    def test_requests_at_once_draw_their_own_words(self) -> None:
        asked = [((client, 6, 7), 0.0 if client % 3 == 0 else 0.9) for client in range(9)]
        for backend in (_Batched, _One):
            with self.subTest(backend=backend.__name__), _Route(backend, max_active_sequences=4) as route:
                futures = [
                    route.ask(
                        prompt, 40, client=client, temperature=temperature,
                        sampling_seed=bytes([client]) * 32 if temperature else None,
                    )
                    for client, (prompt, temperature) in enumerate(asked)
                ]
                for client, ((prompt, temperature), future) in enumerate(zip(asked, futures)):
                    self.assertEqual(
                        future.result(30).token_ids,
                        expected(prompt, 40, temperature=temperature, seed=bytes([client]) * 32),
                    )

    def test_the_leaves_of_a_tree_do_not_answer_a_request_that_draws(self) -> None:
        with _Route() as route:
            route.engine.config = replace(
                route.engine.config, speculative_max_draft_tokens=4, max_speculative_branches=2,
                max_speculative_branch_tokens=512, max_speculative_kv_bytes=1 << 20,
            )
            route.engine.tree_draft_provider = tree = Mock()
            route.engine._physical_tree = Mock(tree_by_parent={})
            self.assertEqual(route.answer(self.PROMPT, 10, temperature=0.9), expected(self.PROMPT, 10, temperature=0.9))
            self.assertEqual(tree.mock_calls, [])

    def test_an_answer_goes_on_from_where_another_route_left_it(self) -> None:
        words = expected(self.PROMPT, 40, temperature=0.9, counter=6)
        for first, second in (((), ()), ((), (2,)), ((2,), ())):
            seen: list[tuple[int, int]] = []
            with self.subTest(first=first, second=second):
                with _Route(older=first) as route:
                    route.ask(
                        self.PROMPT, 40, temperature=0.9, sampling_counter=6,
                        on_token=lambda client, word, *_rest: seen.append(
                            (word, route.engine.sampling_checkpoint(client).counter)
                        ),
                    ).result(20)
                self.assertEqual(tuple(word for word, _counter in seen), words)
                with _Route(older=second) as route:
                    known = (*self.PROMPT, *words[:13])
                    rest = route.answer(known, 27, temperature=0.9, sampling_counter=seen[12][1])
                self.assertEqual(rest, words[13:])

    def test_a_cancelled_answer_leaves_no_dice_behind(self) -> None:
        with _Route(max_retained_sessions=0) as route:
            for client in range(4):
                future = route.ask(self.PROMPT, 400, client=client, temperature=0.9)
                time.sleep(0.02)
                route.engine.cancel(client)
                with self.assertRaises(CancelledError):
                    future.result(20)
            self.assertEqual(route.answer(self.PROMPT, 20, client=9), expected(self.PROMPT, 20))
            self.assertTrue(route.engine.healthy)
        self.assertEqual(route.dice, {})

    def test_a_route_that_cannot_score_words_refuses_and_stays_up(self) -> None:
        with _Route(_Greedy) as route:
            self.assertFalse(route.engine.draws_words)
            with self.assertRaisesRegex(ValueError, "greedy decoding only"):
                route.ask(self.PROMPT, 10, temperature=0.7)
            self.assertEqual(route.answer(self.PROMPT, 10), expected(self.PROMPT, 10))
            self.assertTrue(route.engine.healthy)
        with _Route(older=(2,)) as route:  # it may know the previous way
            self.assertTrue(route.engine.draws_words)


class OneNodeTests(unittest.TestCase):
    def _answer(self, backend, **request) -> tuple[int, ...]:
        engine = LocalPipelineEngine.__new__(LocalPipelineEngine)
        engine._runner = backend(SimpleNamespace(first=True, last=True))
        engine._state_lock, engine._cancel = threading.Lock(), {1: threading.Event()}
        engine.config = SimpleNamespace(prefill_chunk_tokens=2, max_prefill_chunk_tokens=None)
        engine._conversations = Conversations(engine._runner, most=0, seconds=1)
        steps = engine._steps(GenerationInput(1, torch.tensor([[5, 6, 7]]), 30, **request), None)
        while True:
            try:
                next(steps)
            except StopIteration as end:
                return end.value.token_ids

    def test_a_complete_model_draws_its_words_too(self) -> None:
        for backend in (_Torch, _LlamaCpp):
            for temperature, top_p in ((0.9, 1.0), (0.5, 0.8), (0.0, 1.0)):
                with self.subTest(backend=backend.__name__, temperature=temperature):
                    self.assertEqual(
                        self._answer(
                            backend, temperature=temperature, top_p=top_p, sampling_counter=3 if temperature else 0,
                            sampling_seed=SEED if temperature else None,
                        ),
                        expected((5, 6, 7), 30, temperature=temperature, top_p=top_p, counter=3),
                    )
        # As before, a backend that scores nothing gives its likeliest words.
        self.assertEqual(self._answer(_Greedy, temperature=0.9, sampling_seed=SEED), expected((5, 6, 7), 30))


@unittest.skipUnless(
    os.environ.get("RUN_DISTRIBUTED_MODEL_TESTS") == "1",
    "set RUN_DISTRIBUTED_MODEL_TESTS=1 to run real stage processes",
)
class RealModelTests(unittest.TestCase):
    MODEL_NAME = os.environ.get("DISTRIBUTED_TEST_MODEL", "HuggingFaceTB/SmolLM2-135M-Instruct")

    def test_a_divided_model_draws_the_words_of_the_complete_one(self) -> None:
        prompt = torch.tensor([[504, 2365, 6354, 1343, 28, 253, 1165, 5693, 314]])
        requests = [
            GenerationInput(client, prompt, 24, temperature=temperature, top_p=top_p, sampling_seed=SEED)
            for client, (temperature, top_p) in enumerate(((0.7, 1.0), (1.3, 0.9)))
        ]
        answers = []
        for engine_type, boundaries, options in (
            (LocalPipelineEngine, (0, 30), {}),
            (DistributedPipelineEngine, (0, 10, 20, 30), {}),
            (DistributedPipelineEngine, (0, 10, 20, 30), {"lookahead_tokens": 2}),
        ):
            engine = engine_type(PipelineEngineConfig(
                model_name=self.MODEL_NAME, boundaries=boundaries, codec=TensorCodec.FP32,
                threads_per_stage=2, max_active_sequences=1, **options,
            ))
            try:
                answers.append([result.token_ids for result in engine.generate(requests)])
            finally:
                engine.close()
        self.assertEqual(answers[1:], answers[:1] * 2)
        self.assertNotEqual(*answers[0])


if __name__ == "__main__":
    unittest.main()
