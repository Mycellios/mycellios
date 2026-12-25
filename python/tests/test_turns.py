"""Several requests by turns on a node that holds the complete model.

The real-model test needs ``MYCELLIOS_LLAMA_CPP_DIR``,
``MYCELLIOS_LLAMA_CPP_MODEL`` and ``MYCELLIOS_LLAMA_CPP_CONFIG``, like
``test_llama_cpp_stage``.
"""

from __future__ import annotations

from concurrent.futures import CancelledError, Future
import json
import os
from pathlib import Path
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest import mock

import torch

from distributed_runtime.engine import GenerationInput, PipelineEngineConfig
from distributed_runtime.give_way import MESSAGE_TOKENS
from distributed_runtime.llama_cpp_stage_runner import LlamaCppExecutorConfig, LlamaCppStageRunner
from distributed_runtime.local_engine import LocalPipelineEngine
from distributed_runtime.native_gguf_runtime import NativeGgufRuntimeConfig
from distributed_runtime.prefill import GenerationCancelledError
from distributed_runtime.turns import Turns

_BUILD_DIR = os.environ.get("MYCELLIOS_LLAMA_CPP_DIR", "")
_MODEL = os.environ.get("MYCELLIOS_LLAMA_CPP_MODEL", "")
_CONFIG = os.environ.get("MYCELLIOS_LLAMA_CPP_CONFIG", "")
LONG = MESSAGE_TOKENS * 3


class _Node:
    """Requests that write what they do in one diary, on a clock that only they move."""

    CHUNK = MESSAGE_TOKENS
    WORD_SECONDS = 10

    def __init__(self, places: int, *, pauses: bool = True) -> None:
        self.now = 0
        self.diary: list[str] = []
        self.arrivals: dict[int, list] = {}  # what comes while a text is read, and when
        self.pauses = pauses
        self._gate = threading.Event()
        clock = mock.patch("distributed_runtime.turns.time", SimpleNamespace(perf_counter=lambda: self.now))
        clock.start()
        self.clock = clock
        self.turns = Turns(places, name="test")
        self.turns.add(self._wait())

    def __enter__(self) -> "_Node":
        return self

    def __exit__(self, *_error) -> None:
        self._gate.set()
        self.turns.close()
        self.clock.stop()

    def _wait(self):
        self._gate.wait(10)
        return
        yield  # a series of steps, too

    def _computes(self, name: str, tokens: int) -> None:
        if tokens < 18:
            self.now += self.WORD_SECONDS
            return
        for _ in range(tokens):
            self.now += 1
            for due in [when for when in self.arrivals if when <= self.now]:
                for arrival in self.arrivals.pop(due):
                    arrival()
            if self.pauses:
                self.turns.meanwhile(0)

    def ask(self, name: str, prompt: int, words: int, *, error: Exception | None = None):
        def steps():
            rest = prompt
            yield rest
            while rest > self.CHUNK:
                self.diary.append(f"{name} reads")
                self._computes(name, self.CHUNK)
                rest -= self.CHUNK
                self.diary.append(f"{name} has read")
                yield rest
            for word in range(1, words + 1):
                if word > 1:
                    yield 0
                self._computes(name, rest if word == 1 else 1)
                self.diary.append(f"{name}{word}")
                if error is not None:
                    raise error
            return f"{name} ends"

        return self.turns.add(steps())

    def go(self, *futures) -> list:
        self._gate.set()
        return [future.result(20) for future in futures]


class TurnsTests(unittest.TestCase):
    def test_every_chat_writes_a_word_in_turn(self) -> None:
        with _Node(4) as node:
            self.assertEqual(node.go(node.ask("a", 5, 3), node.ask("b", 5, 4)), ["a ends", "b ends"])
            self.assertEqual(node.diary, ["a1", "a2", "b1", "a3", "b2", "b3", "b4"])

    def test_with_one_place_they_go_one_after_another(self) -> None:
        with _Node(1) as node:
            node.go(node.ask("a", 5, 3), node.ask("b", 5, 2))
            self.assertEqual(node.diary, ["a1", "a2", "a3", "b1", "b2"])

    def test_who_does_not_fit_begins_when_another_one_ends(self) -> None:
        with _Node(2) as node:
            node.go(node.ask("a", 5, 2), node.ask("b", 5, 5), node.ask("c", 5, 2))
            self.assertEqual(node.diary, ["a1", "a2", "b1", "b2", "c1", "b3", "c2", "b4", "b5"])

    def test_the_texts_go_one_after_another_and_the_shortest_first(self) -> None:
        with _Node(4, pauses=False) as node:
            node.go(node.ask("long", LONG, 1), node.ask("short", MESSAGE_TOKENS + 9, 1))
            self.assertEqual(node.diary, [
                "short reads", "short has read", "short1",
                "long reads", "long has read", "long reads", "long has read", "long1",
            ])

    def test_a_text_is_not_put_off_by_shorter_ones_that_come_later(self) -> None:
        with _Node(8, pauses=False) as node:
            first = node.ask("first", LONG, 1)
            late: list = []

            def another():
                late.append(node.ask(f"late{len(late)}", LONG - 1, 1))
                node.arrivals[node.now + 1 + MESSAGE_TOKENS] = [another] if len(late) < 6 else []

            node.arrivals[1] = [another]
            node.go(first)
            self.assertLess(node.diary.index("first1"), node.diary.index("late1 reads"))
            node.go(*late)

    def test_what_a_text_has_already_read_counts(self) -> None:
        with _Node(4, pauses=False) as node:
            asked: list = []
            # It comes in the second chunk of ``text``, which has 128 tokens left.
            node.arrivals[1 + MESSAGE_TOKENS] = [lambda: asked.append(node.ask("new", LONG - 10, 1))]
            node.go(node.ask("text", LONG, 1))
            node.go(*asked)
            self.assertLess(node.diary.index("text1"), node.diary.index("new reads"))

    def test_the_words_and_a_text_share_the_time_of_a_chunk(self) -> None:
        with _Node(4) as node:
            node.go(node.ask("writes", 5, 40), node.ask("reads", LONG, 1))
            during = node.diary[node.diary.index("reads reads") + 1:node.diary.index("reads has read")]
            # The chunk takes 64 seconds, and a word 10: one after each 10 of the chunk.
            self.assertEqual(during, [f"writes{word}" for word in range(3, 9)])
            self.assertEqual(node.diary[-1], "writes40")

    def test_with_more_writers_the_text_keeps_the_share_of_one(self) -> None:
        with _Node(4) as node:
            node.go(*(node.ask(name, 5, 40) for name in "ab"), node.ask("reads", LONG, 1))
            during = node.diary[node.diary.index("reads reads") + 1:node.diary.index("reads has read")]
            self.assertEqual(len(during), 12)
            self.assertEqual({name[0] for name in during[::2]} | {name[0] for name in during[1::2]}, {"a", "b"})
            self.assertTrue(all(one[0] != other[0] for one, other in zip(during, during[1:])))

    def test_a_message_goes_on_after_every_word(self) -> None:
        with _Node(4) as node:
            node.go(*(node.ask(name, 5, 20) for name in "abc"), node.ask("message", 40, 1))
            # It begins after a word of each, and takes the time of four words.
            read = node.diary.index("message1")
            self.assertEqual(node.diary[read - 7:read], ["a4", "b3", "c2", "a5", "b4", "c3", "a6"])

    def test_a_message_that_arrives_goes_before_the_rest_of_a_text(self) -> None:
        with _Node(4) as node:
            asked: list = []
            node.arrivals[5] = [lambda: asked.append(node.ask("m", MESSAGE_TOKENS, 2))]
            node.go(node.ask("text", LONG, 1))
            node.go(*asked)
            self.assertEqual(node.diary[:4], ["text reads", "m1", "m2", "text has read"])

    def test_a_message_gives_way_to_the_words_and_not_to_other_messages(self) -> None:
        with _Node(4) as node:
            asked: list = []
            node.arrivals[25] = [lambda: asked.append(node.ask("m", MESSAGE_TOKENS, 1))]
            node.arrivals[60] = [lambda: asked.append(node.ask("n", 20, 1))]
            node.go(node.ask("a", 5, 30), node.ask("text", LONG, 1))
            node.go(*asked)
            steps = node.diary[node.diary.index("text reads"):node.diary.index("text has read")]
            messages = [step for step in steps if step[0] in "mn"]
            self.assertEqual(messages, ["m1", "n1"])
            self.assertGreaterEqual(steps.index("m1"), 5)  # with words of ``a`` in between

    def test_a_long_text_that_arrives_waits_for_the_chunk(self) -> None:
        with _Node(4) as node:
            asked: list = []
            node.arrivals[5] = [lambda: asked.append(node.ask("new", MESSAGE_TOKENS + 9, 1))]
            node.go(node.ask("text", LONG, 1))
            node.go(*asked)
            self.assertEqual(node.diary[:5], ["text reads", "text has read", "new reads", "new has read", "new1"])

    def test_the_error_of_one_does_not_reach_the_others(self) -> None:
        with _Node(2) as node:
            broken, fine, later = node.ask("x", 5, 3, error=ValueError("bad")), node.ask("a", 5, 3), node.ask("b", 5, 1)
            self.assertEqual(node.go(fine, later), ["a ends", "b ends"])
            with self.assertRaisesRegex(ValueError, "bad"):
                broken.result(1)
            self.assertEqual(node.diary, ["x1", "a1", "a2", "b1", "a3"])

    def test_who_gives_up_before_its_turn_does_nothing(self) -> None:
        with _Node(1) as node:
            first, gone, last = (node.ask(name, 5, 1) for name in "abc")
            self.assertTrue(gone.cancel())
            node.go(first, last)
            self.assertEqual(node.diary, ["a1", "c1"])
            with self.assertRaises(CancelledError):
                gone.result(1)

    def test_it_tidies_before_each_round_and_when_it_is_time(self) -> None:
        times, done = [], threading.Event()

        def tidy() -> float | None:
            times.append(time.monotonic())
            if len(times) < 3:
                return 0.02
            done.set()
            return None

        turns = Turns(1, name="test", tidy=tidy)
        try:
            self.assertTrue(done.wait(10))
            self.assertGreaterEqual(times[2] - times[0], 0.04)
            time.sleep(0.05)
            self.assertEqual(len(times), 3)
            turns.add(iter([0] * 5)).result(10)
            self.assertGreaterEqual(len(times), 3 + 5)
        finally:
            turns.close()

    def test_closing_waits_for_the_last_request(self) -> None:
        with _Node(1) as node:
            asked = [node.ask(name, 5, 2) for name in "ab"]
            threading.Timer(0.05, node._gate.set).start()
            node.turns.close()
            self.assertTrue(all(future.done() for future in asked))
            with self.assertRaisesRegex(RuntimeError, "no more requests"):
                node.ask("c", 5, 1)


class _Runner:
    """Holds a few requests. Each word depends on all the tokens before it."""

    parameter_bytes = 1
    alive = True
    executor_manifest = SimpleNamespace(max_context_tokens=512)

    def __init__(self, room: int) -> None:
        self.room = room
        self.seen: dict[int, list[int]] = {}
        self.together = 0
        self.order: list[int] = []
        self.meanwhile = None
        self.closed = False
        self.read = 0  # tokens, of all the requests

    def give_way_to(self, meanwhile) -> bool:
        self.meanwhile = meanwhile
        return True

    def begin(self, request_id: int) -> None:
        assert len(self.seen) < self.room, "no room for the request"
        self.seen[request_id] = []
        self.together = max(self.together, len(self.seen))

    def end(self, request_id: int) -> None:
        del self.seen[request_id]

    def sequence_length(self, request_id: int) -> int:
        return len(self.seen[request_id])

    def truncate(self, request_id: int, tokens: int) -> None:
        del self.seen[request_id][tokens:]

    def forward_ids(self, request_id: int, ids: torch.Tensor) -> None:
        self.order.append(request_id)
        self.read += ids.shape[1]
        self.seen[request_id].extend(ids[0].tolist())
        if self.meanwhile is not None:
            self.meanwhile(request_id)
        time.sleep(0.001)

    def forward_ids_with_tokens(self, request_id: int, ids: torch.Tensor, *, token_mode: str):
        assert token_mode == "last"
        if not self.alive:
            raise RuntimeError("the executor is gone")
        self.forward_ids(request_id, ids)
        return None, sum((index + 1) * token for index, token in enumerate(self.seen[request_id])) % 997

    def close(self) -> None:
        self.closed = True


def _engine(runner, *, active: int, llama_cpp: bool, chunk: int = 4, **options) -> LocalPipelineEngine:
    """The engine of a complete model of two layers, around this runner."""

    package = SimpleNamespace(
        root="/nowhere", artifact_identity="sha256:" + "1" * 64, package_identity="sha256:" + "2" * 64,
        model_source="hf://a/b", model_revision=None,
    )
    config = PipelineEngineConfig(
        model_name="fake", boundaries=(0, 2), max_active_sequences=active, prefill_chunk_tokens=chunk, **options,
    )
    object.__setattr__(config, "native_gguf_stages", (NativeGgufRuntimeConfig(  # there is no package to verify
        "/nowhere", "3" * 64, llama_cpp=LlamaCppExecutorConfig(
            build_dir="/nowhere", view_cache="/nowhere", build="llama.cpp-b12613-ubuntu-x64", compact_cpu=True,
            max_sequences=4, context_tokens=512, batch_tokens=64,
        ) if llama_cpp else None,
    ),))
    target = "distributed_runtime.local_engine."
    with (
        mock.patch(target + "identify_native_gguf_stage", return_value=package),
        mock.patch(target + "AutoConfig.from_pretrained", return_value=SimpleNamespace(num_hidden_layers=2, max_position_embeddings=512)),
        mock.patch(target + "model_artifact_reference", return_value=SimpleNamespace(
            identity="sha256:" + "1" * 64, canonical_source="hf://a/b", canonical_revision=None, snapshot_identity=7,
        )),
        mock.patch(target + "build_native_gguf_stage_runner", return_value=runner),
    ):
        return LocalPipelineEngine(config)


class CompleteModelTests(unittest.TestCase):
    ASKED = [GenerationInput(client, torch.arange(1, size)[None] * (client + 1), words)
             for client, (size, words) in enumerate(((40, 3), (6, 12), (23, 9), (3, 20), (11, 1), (30, 7)))]

    def test_several_chats_share_a_llama_cpp_node_and_get_the_same_words(self) -> None:
        answers = []
        for active, llama_cpp, together in ((1, True, 1), (4, True, 4), (4, False, 1)):
            runner = _Runner(room=together)
            engine = _engine(runner, active=active, llama_cpp=llama_cpp)
            try:
                answers.append([each.token_ids for each in engine.generate(self.ASKED)])
                self.assertEqual((runner.together, runner.seen), (together, {}))
                self.assertEqual(runner.meanwhile is not None, llama_cpp)
            finally:
                engine.close()
            self.assertTrue(runner.closed)
        self.assertEqual(answers[1:], answers[:1] * 2)
        self.assertEqual([len(words) for words in answers[0]], [3, 12, 9, 20, 1, 7])

    def test_a_shorter_prompt_is_read_in_one_go(self) -> None:
        runner = _Runner(room=4)
        engine = _engine(runner, active=4, llama_cpp=True)
        try:
            engine.generate([GenerationInput(client, torch.ones((1, size), dtype=torch.long), 1) for client, size in ((0, 80), (1, 30))])
        finally:
            engine.close()
        first = runner.order.index(2)
        self.assertEqual(runner.order[first:first + 8], [2] * 8)  # of four tokens

    def test_a_cancelled_chat_leaves_its_place(self) -> None:
        runner = _Runner(room=2)
        engine = _engine(runner, active=2, llama_cpp=True)
        try:
            wrote = threading.Event()
            endless = [GenerationInput(client, torch.tensor([[client + 1]]), 400) for client in (0, 1)]
            futures = engine.submit(endless, lambda *_word: wrote.set())
            (last,) = engine.submit([GenerationInput(2, torch.tensor([[5]]), 3)])
            self.assertTrue(wrote.wait(10))
            self.assertTrue(engine.cancel(0))
            self.assertEqual(len(last.result(10).token_ids), 3)
            with self.assertRaises(GenerationCancelledError):
                futures[0].result(10)
            engine.cancel(1)
        finally:
            engine.close()
        self.assertEqual(runner.seen, {})

    def test_a_chat_reads_only_what_is_new_and_gets_the_same_words(self) -> None:
        answers = []
        for kept in (0, 1):
            runner = _Runner(room=1 + kept)
            engine = _engine(runner, active=1, llama_cpp=True, max_retained_sessions=kept)
            try:
                prompt, words, read = [3, 1, 4, 1, 5], [], []
                for client in range(3):
                    self.assertEqual(runner.read, 0)
                    (answer,) = engine.generate([GenerationInput(client, torch.tensor([prompt]), 6, session_key="a")])
                    words.append(answer.token_ids)
                    read.append((runner.read, answer.reused_kv_tokens))
                    prompt, runner.read = [*prompt, *answer.token_ids, 9, 2], 0
                self.assertEqual(engine.session_stats["reuse_hits"], 2 * kept)
                # The five of the first message and then two, with the last word of the answer before.
                self.assertEqual(read, [(10, 0), (8, 10), (8, 18)] if kept else [(10, 0), (18, 0), (26, 0)])
                self.assertEqual(len(runner.seen), kept)
            finally:
                engine.close()
            answers.append(words)
        self.assertEqual(*answers)

    def test_who_stops_an_answer_goes_on_from_there(self) -> None:
        runner = _Runner(room=2)
        engine = _engine(runner, active=1, llama_cpp=True, max_retained_sessions=1)
        try:
            words: list[int] = []
            wrote = threading.Event()

            def write(_client, word, step, _when) -> None:
                words.append(word)
                if step == 4:
                    wrote.set()

            (future,) = engine.submit([GenerationInput(0, torch.tensor([[3, 1, 4]]), 400, session_key="a")], write)
            self.assertTrue(wrote.wait(10))
            engine.cancel(0)
            with self.assertRaises(GenerationCancelledError):
                future.result(10)
            prompt = [3, 1, 4, *words, 6]
            (answer,) = engine.generate([GenerationInput(1, torch.tensor([prompt]), 3, session_key="a")])
            self.assertEqual(answer.reused_kv_tokens, len(prompt) - 2)
            (alone,) = engine.generate([GenerationInput(2, torch.tensor([prompt]), 3)])
            self.assertEqual((answer.token_ids, alone.reused_kv_tokens), (alone.token_ids, 0))
        finally:
            engine.close()

    def test_a_message_that_interrupts_an_answer_goes_on_from_there(self) -> None:
        runner = _Runner(room=3)
        engine = _engine(runner, active=2, llama_cpp=True, max_retained_sessions=1)
        try:
            prompt = [3, 1, 4]
            for client in range(20):  # one stops the answer of the other and asks at the same time
                words: list[int] = []
                wrote = threading.Event()

                def write(_client, word, step, _when, words=words, wrote=wrote) -> None:
                    words.append(word)
                    if step == 1:
                        wrote.set()

                (stopped,) = engine.submit([GenerationInput(client, torch.tensor([prompt]), 300, session_key="a")], write)
                self.assertTrue(wrote.wait(10))
                prompt = [*prompt, *words[:2], 6]
                engine.cancel(client)
                (answer,) = engine.generate([GenerationInput(99, torch.tensor([prompt]), 3, session_key="a")])
                self.assertTrue(stopped.done())
                self.assertGreaterEqual(answer.reused_kv_tokens, len(prompt) - 2)
                (alone,) = engine.generate([GenerationInput(99, torch.tensor([prompt]), 3)])
                self.assertEqual(answer.token_ids, alone.token_ids)
                prompt = [*prompt, *answer.token_ids, 7]
            self.assertLessEqual(len(runner.seen), 1)
        finally:
            engine.close()

    def test_a_message_that_was_stopped_before_its_turn_changes_nothing(self) -> None:
        runner = _Runner(room=2)
        engine = _engine(runner, active=1, llama_cpp=True, max_retained_sessions=1)
        try:
            (first,) = engine.generate([GenerationInput(0, torch.tensor([[3, 1, 4]]), 3, session_key="a")])
            chat, wrote, order = [3, 1, 4, *first.token_ids], threading.Event(), []
            engine.submit([GenerationInput(1, torch.tensor([[7]]), 400)], lambda *_word: wrote.set())
            self.assertTrue(wrote.wait(10))
            stopped, other = engine.submit([
                GenerationInput(2, torch.tensor([[3, 9]]), 3, session_key="a"), GenerationInput(3, torch.tensor([[8]]), 3),
            ])
            engine.cancel(2)
            (after,) = engine.submit([GenerationInput(4, torch.tensor([[*chat, 5]]), 3, session_key="a")])
            for name, future in (("stopped", stopped), ("other", other), ("after", after)):
                future.add_done_callback(lambda _future, name=name: order.append(name))
            engine.submit([GenerationInput(5, torch.tensor([[8]]), 3)])[0].add_done_callback(lambda _future: order.append("last"))
            engine.cancel(1)
            self.assertEqual(after.result(10).reused_kv_tokens, len(chat) - 1)
        finally:
            engine.close()
        self.assertEqual(order, ["stopped", "other", "after", "last"])

    def test_a_request_that_arrives_as_the_node_closes_hears_of_it(self) -> None:
        for waits in (False, True):  # for the end of another request
            with self.subTest(waits=waits):
                turns = Turns(1, name="test")
                arrives, came, go, asked = turns._arrives, threading.Event(), threading.Event(), []

                def slow(request) -> None:
                    came.set()
                    go.wait(10)
                    arrives(request)

                turns._arrives = slow
                ended: Future[None] = Future()
                ended.set_result(None)
                asks = threading.Thread(target=lambda: asked.append(turns.add(iter(()), after=ended if waits else None)))
                closes = threading.Thread(target=turns.close)
                asks.start()
                self.assertTrue(came.wait(10))
                closes.start()
                closes.join(0.3)
                go.set()
                asks.join(10)
                closes.join(10)
                self.assertTrue(asked[0].done())

    def test_a_message_that_waits_for_another_turn_ends_with_the_node(self) -> None:
        engine = _engine(_Runner(room=2), active=1, llama_cpp=True, max_retained_sessions=1)
        wrote = threading.Event()
        asked = [GenerationInput(client, torch.tensor([[3, 1, 4]]), 400, session_key="a") for client in range(3)]
        futures = engine.submit(asked[:1], lambda *_word: wrote.set())
        self.assertTrue(wrote.wait(10))
        engine.cancel(0)
        futures += engine.submit(asked[1:])
        engine.close()
        for future in futures:
            with self.assertRaises(GenerationCancelledError):
                future.result(0)

    def test_an_error_forgets_the_conversation(self) -> None:
        runner = _Runner(room=2)
        engine = _engine(runner, active=1, llama_cpp=True, max_retained_sessions=1)
        try:
            def refuse(*_word) -> None:
                raise ValueError("nobody listens")

            (future,) = engine.submit([GenerationInput(0, torch.tensor([[3, 1, 4]]), 5, session_key="a")], refuse)
            with self.assertRaisesRegex(ValueError, "nobody listens"):
                future.result(10)
            self.assertEqual(engine.session_stats["retained_sessions"], 0)
            self.assertEqual(runner.seen, {})
        finally:
            engine.close()

    def test_a_conversation_ends_when_nobody_goes_on_with_it(self) -> None:
        runner = _Runner(room=2)
        engine = _engine(runner, active=1, llama_cpp=True, max_retained_sessions=1, retained_session_ttl_seconds=0.05)
        try:
            engine.generate([GenerationInput(0, torch.tensor([[3, 1, 4]]), 2, session_key="a")])
            self.assertEqual(len(runner.seen), 1)
            limit = time.monotonic() + 10
            while runner.seen and time.monotonic() < limit:
                time.sleep(0.01)
            self.assertEqual((runner.seen, engine.session_stats["retained_sessions"]), ({}, 0))
        finally:
            engine.close()

    def test_only_llama_cpp_keeps_conversations(self) -> None:
        with self.assertRaisesRegex(ValueError, "needs the llama-cpp executor"):
            _engine(_Runner(room=1), active=1, llama_cpp=False, max_retained_sessions=1)

    def test_a_node_whose_executor_has_stopped_says_so(self) -> None:
        runner = _Runner(room=2)
        engine = _engine(runner, active=2, llama_cpp=True)
        try:
            self.assertEqual((engine.healthy, engine.fatal_error), (True, None))
            runner.alive = False
            (future,) = engine.submit([GenerationInput(1, torch.tensor([[1]]), 2)])
            with self.assertRaisesRegex(RuntimeError, "gone"):
                future.result(10)
            self.assertFalse(engine.healthy)
            self.assertIn("has stopped", engine.fatal_error)
        finally:
            engine.close()

    def test_the_runner_knows_whether_its_executor_lives(self) -> None:
        runner = LlamaCppStageRunner.__new__(LlamaCppStageRunner)
        for code, alive in ((None, True), (0, False), (-9, False)):
            runner._process = SimpleNamespace(poll=lambda code=code: code)
            self.assertIs(runner.alive, alive)


@unittest.skipUnless(_BUILD_DIR and _MODEL and _CONFIG, "needs a llama.cpp build and a complete GGUF")
class RealModelTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        from distributed_runtime.native_gguf import build_native_gguf_stage

        temporary = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temporary.cleanup)
        cls.root = Path(temporary.name)
        cls.layers = int(json.loads(Path(_CONFIG).read_text(encoding="utf-8"))["num_hidden_layers"])
        cls.package = build_native_gguf_stage(
            _MODEL, cls.root / "all", config_source=_CONFIG, layer_start=0, layer_end=cls.layers,
            total_layers=cls.layers, model_source="hf://physical/model", model_revision=None,
        )

    def _engine(self, *, places: int = 4, waiting: int = 0, **options) -> LocalPipelineEngine:
        from distributed_runtime.llama_cpp_install import select_build

        engine = LocalPipelineEngine(PipelineEngineConfig(
            model_name="physical", boundaries=(0, self.layers), threads_per_stage=4, prefill_chunk_tokens=64,
            native_gguf_stages=(NativeGgufRuntimeConfig(
                str(self.package.root), self.package.package_id, llama_cpp=LlamaCppExecutorConfig(
                    build_dir=_BUILD_DIR, view_cache=str(self.root / "views"), build=select_build(),
                    compact_cpu=True, interruptible=True, max_sequences=places, context_tokens=1024, batch_tokens=64,
                    waiting_tokens=waiting,
                ),
            ),), **options,
        ))
        self.addCleanup(engine.close)
        return engine

    @staticmethod
    def _prompt(client: int, size: int) -> torch.Tensor:
        return (torch.arange(size)[None] * 37 + 1000 * (client + 1)) % 40_000

    def test_a_real_node_gives_each_chat_the_words_that_it_gets_alone(self) -> None:
        asked = [GenerationInput(client, self._prompt(client, size), words)
                 for client, (size, words) in enumerate(((300, 4), (20, 24), (50, 16), (9, 24)))]
        engine = self._engine(max_active_sequences=4)
        alone = [engine.generate([each])[0].token_ids for each in asked]
        order: list[int] = []
        together = engine.submit(asked, lambda client, *_word: order.append(client))
        self.assertEqual([future.result(300).token_ids for future in together], alone)
        self.assertLess(order.index(3), len(order) - 1 - order[::-1].index(1))
        self.assertTrue(engine.healthy)
        engine._runner._process.kill()
        engine._runner._process.wait(10)
        self.assertFalse(engine.healthy)
        with self.assertRaises(Exception):
            engine.generate(asked[:1])

    def test_a_real_node_remembers_its_conversations(self) -> None:
        answers = []
        # The last one has a single place for the two of them, which take turns in it.
        for kept, active, places, waiting in ((0, 2, 4, 0), (2, 2, 4, 0), (2, 1, 1, 1024)):
            engine = self._engine(
                places=places, waiting=waiting, max_active_sequences=active, max_retained_sessions=kept,
                max_retained_session_tokens=waiting,
            )
            prompts = [self._prompt(client, 150) for client in range(2)]
            answers.append([])
            for turn in range(3):
                outputs = engine.generate([
                    GenerationInput(client, prompt, 12, session_key=str(client)) for client, prompt in enumerate(prompts)
                ])
                for client, output in enumerate(outputs):
                    read = prompts[client].shape[1]
                    self.assertEqual(output.reused_kv_tokens, read - 21 if kept and turn else 0)
                    prompts[client] = torch.cat((
                        prompts[client], torch.tensor([output.token_ids]), self._prompt(9 + turn, 20),
                    ), dim=1)
                answers[-1] += [output.token_ids for output in outputs]
        self.assertEqual(answers[1:], answers[:1] * 2)


if __name__ == "__main__":
    unittest.main()
