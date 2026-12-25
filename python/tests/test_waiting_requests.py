"""A llama.cpp stage that holds more requests than sequences.

The request that was used longest ago waits aside with what it has read. The
physical test at the end compares the bits. It needs a pinned llama.cpp build and a
model, like the one of test_llama_cpp_stage.
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
from pathlib import Path
import random
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

import numpy as np
import torch

from distributed_runtime import llama_cpp_executor as protocol
from distributed_runtime.engine import PipelineEngineConfig
from distributed_runtime.llama_cpp_runtime import LlamaCppRuntimeError, LlamaCppStage, LlamaCppStageOptions
from distributed_runtime.llama_cpp_stage_runner import LlamaCppExecutorConfig, LlamaCppStageRunner
from distributed_runtime.native_gguf_runtime import (
    NativeGgufRuntimeConfig,
    add_native_gguf_arguments,
    native_gguf_runtime_from_args,
    validate_native_stage_bindings,
)

ROOM = 40  # the tokens of one request


class _LlamaCpp:
    """What llama.cpp keeps in each sequence. A row says which tokens it has read.

    A sequence has a length and a buffer. What is removed stays in the buffer until
    something else is written there, and a copy of a buffer waits for the next decode.
    """

    def __init__(self) -> None:
        self.contexts: list[list[int]] = []  # the length of each sequence
        self.buffers: list[list[list[int]]] = []
        self.copies: list[tuple[int, int, int]] = []  # those that wait
        self.rows: dict[int, np.ndarray] = {}
        self.refuses = ""  # the function that fails now
        self.pauses = None

    def __getattr__(self, name: str):  # what does not matter here
        return mock.Mock(return_value=1)

    def llama_model_default_params(self):
        return SimpleNamespace()

    llama_context_default_params = llama_model_default_params

    def llama_vocab_n_tokens(self, _vocabulary) -> int:
        return ROOM

    def llama_init_from_model(self, _model, params) -> int:
        self.contexts.append([0] * params.n_seq_max)
        self.buffers.append([[0] * ROOM for _ in range(params.n_seq_max)])
        return len(self.contexts)

    def llama_get_memory(self, context: int) -> int:
        return context

    def llama_memory_seq_rm(self, memory: int, place: int, start: int, end: int) -> bool:
        assert end == -1
        self.contexts[memory - 1][place] = min(start, self.contexts[memory - 1][place])
        return True

    def llama_memory_seq_cp(self, memory: int, source: int, target: int, start: int, end: int) -> None:
        assert (start, end) == (-1, -1) and not self.contexts[memory - 1][target]
        self.contexts[memory - 1][target] = self.contexts[memory - 1][source]
        self.copies.append((memory, source, target))

    def _state(self, context: int, place: int) -> bytes:
        read = self.buffers[context - 1][place][:self.contexts[context - 1][place]]
        return np.asarray([7, *read], dtype=np.int32).tobytes()

    def llama_state_seq_get_size(self, context: int, place: int) -> int:
        return 0 if self.refuses == "size" else len(self._state(context, place))

    def llama_state_seq_get_data(self, context: int, state, size: int, place: int) -> int:
        data = self._state(context, place)
        if self.refuses == "read":
            return 0
        assert size == len(state) == len(data)
        ctypes.memmove(state, data, size)
        return size

    def llama_state_seq_set_data(self, context: int, state, size: int, place: int) -> int:
        assert size == len(state) and not self.contexts[context - 1][place]
        mark, *tokens = np.frombuffer(state.raw, dtype=np.int32).tolist()
        assert mark == 7
        self.contexts[context - 1][place] = 1 if self.refuses == "write" else len(tokens)
        self.buffers[context - 1][place][:len(tokens)] = tokens
        return 0 if self.refuses == "write" else size

    def llama_decode(self, context: int, batch) -> int:
        if self.pauses is not None and self.pauses._eval(1, True, None) and not self.pauses._eval(1, False, None):
            return 2
        lengths, buffers = self.contexts[context - 1], self.buffers[context - 1]
        for copied, source, target in self.copies:
            assert copied == context
            buffers[target] = list(buffers[source])
        self.copies.clear()
        self.rows[context] = np.zeros((batch.n_tokens, ROOM), dtype=np.float32)
        for index in range(batch.n_tokens):
            place = batch.seq_id[index][0]
            assert batch.pos[index] == lengths[place], "a hole in what it has read"
            buffers[place][lengths[place]] = batch.token[index]
            lengths[place] += 1
            self.rows[context][index, :lengths[place]] = buffers[place][:lengths[place]]
        return 0

    def llama_get_logits_ith(self, context: int, index: int):
        return self.rows[context][index].ctypes.data_as(ctypes.POINTER(ctypes.c_float))


def _stage(places: int, waiting: int = 0, **options) -> LlamaCppStage:
    library = SimpleNamespace(api=_LlamaCpp(), _base=mock.Mock())
    library._base.ggml_op_desc.return_value = b"MUL_MAT"
    stage = LlamaCppStage(library, "model.gguf", LlamaCppStageOptions(
        threads=1, compact_cpu=True, batch_tokens=ROOM, max_sequences=places, context_tokens=places * ROOM,
        waiting_tokens=waiting, **options,
    ))
    library.api.pauses = stage._pauses
    return stage


def _aside(stage: LlamaCppStage) -> set[int]:
    return {request for request, each in stage._sequences.items() if each.aside is not None}


class WaitingTests(unittest.TestCase):
    def _reads(self, stage: LlamaCppStage, request: int, tokens, before=()) -> None:
        (row,) = stage.forward_tokens(request, tokens, logits_rows="last").logits
        read = [*before, *tokens]
        self.assertEqual(row.tolist(), read + [0] * (ROOM - len(read)))
        self.assertEqual(stage.sequence_length(request), len(read))

    def test_every_request_goes_on_as_if_it_had_a_sequence_of_its_own(self) -> None:
        for places, interruptible in ((1, False), (1, True), (2, False), (2, True), (3, False), (3, True)):
            with self.subTest(places=places, interruptible=interruptible):
                numbers = random.Random(places)
                stage, waited = _stage(places, 6 * ROOM, interruptible=interruptible), set()
                read: dict[int, list[int]] = {}
                for step in range(600):
                    request = numbers.choice([*read, None])
                    if request is None:
                        if len(read) == 6:
                            continue
                        source = numbers.choice([None, *(each for each in read if read[each])])
                        if source is None:
                            stage.begin(step)
                            read[step] = []
                        else:
                            count = numbers.randint(1, len(read[source]))
                            stage.begin_from(step, source, count)
                            read[step] = read[source][:count]
                        request = step
                    elif numbers.random() < 0.1:
                        stage.end(request)
                        del read[request]
                        continue
                    elif numbers.random() < 0.2:
                        count = numbers.randint(0, len(read[request]))
                        stage.truncate(request, count)
                        del read[request][count:]
                    tokens = [numbers.randrange(ROOM) for _ in range(numbers.randint(-5, 9))]  # sometimes none
                    if tokens and len(read[request]) + len(tokens) <= ROOM:
                        self._reads(stage, request, tokens, read[request])
                        read[request] += tokens
                    waited |= _aside(stage)
                    self.assertGreaterEqual(places + len(_aside(stage)), len(read))
                self.assertGreater(len(waited), 20)
                for request, tokens in read.items():
                    self.assertEqual(stage.sequence_length(request), len(tokens))
                    stage.end(request)
                self.assertFalse(any(place for context in stage.library.api.contexts for place in context))

    def test_the_one_that_was_used_longest_ago_leaves_its_sequence(self) -> None:
        stage = _stage(2, 100)
        for request in (1, 2):
            stage.begin(request)
            self._reads(stage, request, [request])
        self._reads(stage, 1, [5], [1])
        stage.begin(3)
        self.assertEqual(_aside(stage), {2})
        self.assertEqual(stage.sequence_length(2), 1)
        self.assertEqual(_aside(stage), {2})  # it only comes back to compute
        stage.truncate(2, 1)
        self.assertEqual(_aside(stage), {1})
        stage.end(1)
        self.assertEqual(_aside(stage), set())
        self.assertEqual(sum(stage.library.api.contexts[0]), 1)
        self._reads(stage, 2, [6], [2])  # and 2 still has what it read

    def test_a_beginning_is_copied_before_anyone_takes_its_place(self) -> None:
        for places, waiting in ((3, 0), (2, 2 * ROOM)):
            with self.subTest(places=places, waiting=waiting):
                stage = _stage(places, waiting)
                for request, text in ((1, [1, 2, 3]), (2, [4, 5, 6])):
                    stage.begin(request)
                    self._reads(stage, request, text)
                stage.begin_from(3, 2, 2)
                stage.truncate(1, 2)  # it comes back if it waited, perhaps to the place of the 2
                self._reads(stage, 3, [7], [4, 5])
                self._reads(stage, 1, [8], [1, 2])
                self._reads(stage, 2, [9], [4, 5, 6])

    def test_a_paused_input_keeps_its_sequence(self) -> None:
        stage, text = _stage(2, 100, interruptible=True), list(range(1, LlamaCppStage.LONG_INPUT_TOKENS + 2))
        aside = []

        def meanwhile() -> None:
            for request in (2, 3):
                stage.begin(request)
                self._reads(stage, request, [request])
            aside.append(_aside(stage))
            stage.meanwhile = message
            self._reads(stage, 2, text, [2])

        def message() -> None:  # now nobody can leave
            aside.append(_aside(stage))
            with self.assertRaisesRegex(LlamaCppRuntimeError, "capacity_exhausted"):
                stage.begin(4)

        stage.begin(1)
        stage.meanwhile = meanwhile
        self._reads(stage, 1, text)
        self.assertEqual(aside, [{2}, {3}])
        self._reads(stage, 3, [4], [3])
        self.assertEqual(_aside(stage), {1})  # it began before 2, although it ended later
        self._reads(stage, 1, [9], text)

    def test_they_wait_within_a_limit_and_a_refusal_changes_nothing(self) -> None:
        for waiting, most in ((0, 1), (1, 1), (ROOM, 2), (ROOM + 1, 2), (2 * ROOM, 3)):
            with self.subTest(waiting=waiting):
                stage, text = _stage(1, waiting), list(range(ROOM - 1))
                for request in range(most):
                    stage.begin(request)
                    self._reads(stage, request, text)
                # Another one still fits when it is an active request that has to wait.
                if waiting:
                    stage.begin(most)
                    self._reads(stage, most, text)
                aside = _aside(stage)
                with self.assertRaisesRegex(LlamaCppRuntimeError, "capacity_exhausted"):
                    stage.begin(99)
                self.assertEqual(_aside(stage), aside)
                last = most if waiting else most - 1
                self._reads(stage, last, [3], text)

    def test_a_copy_that_fails_loses_nothing(self) -> None:
        for refuses in ("size", "read"):
            with self.subTest(refuses=refuses):
                stage = _stage(1, 100)
                stage.begin(1)
                self._reads(stage, 1, [1, 2])
                stage.library.api.refuses = refuses
                for begin in (lambda: stage.begin(2), lambda: stage.begin_from(2, 1, 1)):
                    with self.assertRaisesRegex(LlamaCppRuntimeError, "kv_copy_failed"):
                        begin()
                self._reads(stage, 1, [3], [1, 2])
                stage.library.api.refuses = ""
                stage.begin(2)
                self._reads(stage, 2, [4])
                self._reads(stage, 1, [5], [1, 2, 3])
        stage.library.api.refuses = "write"
        for again in (lambda: stage.forward_tokens(2, [6]), lambda: stage.truncate(2, 0), lambda: stage.begin_from(3, 2, 1)):
            with self.assertRaisesRegex(LlamaCppRuntimeError, "kv_copy_failed"):
                again()
        stage.library.api.refuses = ""
        self._reads(stage, 2, [6], [4])
        self._reads(stage, 1, [7], [1, 2, 3, 5])
        with mock.patch.object(stage, "_write", side_effect=MemoryError), self.assertRaises(MemoryError):
            stage.begin_from(3, 1, 1)
        stage.begin(3)

    def test_the_ends_of_those_that_wait_make_room(self) -> None:
        stage = _stage(1, ROOM)
        for request in range(50):
            stage.begin(request)
            self._reads(stage, request, [1] * (ROOM // 2))
            if request:
                stage.end(request - 1)
        self.assertEqual(len(stage._sequences), 1)
        stage.close()
        with self.assertRaisesRegex(LlamaCppRuntimeError, "closed"):
            stage.begin(99)

    def test_a_batch_of_several_requests_needs_all_of_them_in_place(self) -> None:
        stage = _stage(2, ROOM)
        for request in (1, 2):
            stage.begin(request)
        with self.assertRaisesRegex(LlamaCppRuntimeError, "one context"):
            stage.probe_decode_group([1, 2], tokens=[1, 2])


class OptionTests(unittest.TestCase):
    FLAGS = ("--native-gguf-package", "pkg", "--native-gguf-package-id", "a" * 64, "--native-gguf-executor",
             "llama-cpp", "--llama-cpp-build-dir", "build", "--llama-cpp-view-cache", "views")

    def _entry(self, *flags: str) -> NativeGgufRuntimeConfig:
        parser = argparse.ArgumentParser()
        add_native_gguf_arguments(parser)
        return native_gguf_runtime_from_args(parser.parse_args([*self.FLAGS, *flags]))

    def test_the_option_reaches_the_stage(self) -> None:
        self.assertEqual(self._entry().llama_cpp.waiting_tokens, 0)
        config = self._entry("--llama-cpp-waiting-tokens", "5000").llama_cpp
        self.assertEqual(config.waiting_tokens, 5000)
        package = SimpleNamespace(
            architecture="llama", artifact_identity=None, package_identity=None, model_source=None,
            model_revision=None, package_id="a" * 64, source_gguf_sha256="b" * 64,
        )
        spec = SimpleNamespace(
            layer_start=0, layer_end=2, total_layers=2, threads=1, first=True, last=True, artifact_identity=None,
            stage_package_identity=None, canonical_model_source=None, canonical_model_revision=None,
        )
        view = SimpleNamespace(path="view.gguf", output_block=None, kv_bytes_per_token=1)
        target = "distributed_runtime.llama_cpp_stage_runner."
        with (
            mock.patch(target + "inspect_native_gguf_stage", return_value=(package, None)),
            mock.patch(target + "_ensure_view_from_inspection", return_value=view),
            mock.patch.object(LlamaCppStageRunner, "_accept_executor"),
            mock.patch(target + "subprocess.Popen") as popen,
        ):
            runner = LlamaCppStageRunner(spec, "pkg", "a" * 64, config)
        sent = json.loads(popen.call_args.args[0][-1])
        runtime = mock.MagicMock()
        runtime.LlamaCppLibrary.load.return_value.offload_backend = "cpu"
        with mock.patch.object(protocol._Executor, "_self_test"):
            protocol._Executor(runtime, sent)
        self.assertEqual(runtime.LlamaCppStageOptions.call_args.kwargs["waiting_tokens"], 5000)
        runner.info, runner.parameter_bytes = {"backend": "cpu"}, 1
        self.assertEqual(runner.execution_snapshot()["waitingTokens"], 5000)

    def test_only_whole_numbers_from_zero(self) -> None:
        for waiting in (-1, True, 1.5, "9"):
            with self.subTest(waiting=waiting):
                with self.assertRaisesRegex(ValueError, "waiting_tokens"):
                    LlamaCppExecutorConfig(build_dir="build", view_cache="views", waiting_tokens=waiting)
                with self.assertRaisesRegex(ValueError, "waiting_tokens"):
                    LlamaCppStageOptions(threads=1, waiting_tokens=waiting)

    def test_the_root_needs_places_only_for_the_active_requests(self) -> None:
        def check(waiting: int, *, active: int = 2, retained: int = 9, tokens: int = 5000) -> None:
            validate_native_stage_bindings(
                (self._entry("--llama-cpp-max-sequences", "2", "--llama-cpp-waiting-tokens", str(waiting)),), 1,
                spawn_local_stages=False, active_requests=active, retained_sessions=retained, retained_tokens=tokens,
            )

        check(5000)
        check(5000, retained=0, tokens=0)
        check(0, active=1, retained=1, tokens=0)
        for options in ({"waiting": 0}, {"waiting": 5000, "active": 3}, {"waiting": 0, "active": 2, "retained": 1}):
            with self.subTest(**options), self.assertRaisesRegex(ValueError, "exceed stage capacity"):
                check(**options)
        for options in ({"waiting": 4999}, {"waiting": 5000, "tokens": 0}):
            with self.subTest(**options), self.assertRaisesRegex(ValueError, "limit of tokens"):
                check(**options)
        entry = self._entry("--llama-cpp-max-sequences", "2", "--llama-cpp-waiting-tokens", "5000")
        with self.assertRaisesRegex(ValueError, "limit of tokens"):
            PipelineEngineConfig(
                model_name="pkg", boundaries=(0, 8), native_gguf_stages=(entry,), max_active_sequences=2,
                max_retained_sessions=9, max_retained_session_tokens=5001,
            )


_BUILD_DIR = os.environ.get("MYCELLIOS_LLAMA_CPP_DIR")
_MODEL = os.environ.get("MYCELLIOS_LLAMA_CPP_MODEL")
_CONFIG = os.environ.get("MYCELLIOS_LLAMA_CPP_CONFIG")


@unittest.skipUnless(_BUILD_DIR and _MODEL and _CONFIG, "pinned llama.cpp build, GGUF model and config are not configured")
class PhysicalTests(unittest.TestCase):
    def test_who_has_waited_gives_the_same_bits(self) -> None:
        from distributed_runtime.llama_cpp_install import select_build
        from distributed_runtime.model import StageModelSpec
        from distributed_runtime.native_gguf import build_native_gguf_stage

        total = int(json.loads(Path(_CONFIG).read_text(encoding="utf-8"))["num_hidden_layers"])
        cut = total // 2
        results = []
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            packages = [
                build_native_gguf_stage(
                    _MODEL, root / f"stage-{start}", config_source=_CONFIG, layer_start=start, layer_end=end,
                    total_layers=total, model_source="hf://physical/model", model_revision=None,
                )
                for start, end in ((0, cut), (cut, total))
            ]
            for places, waiting, interruptible in ((4, 0, False), (1, 2048, False), (2, 2048, True)):
                config = LlamaCppExecutorConfig(
                    build_dir=_BUILD_DIR, view_cache=str(root / "views"), build=select_build(), compact_cpu=True,
                    batch_tokens=64, max_sequences=places, context_tokens=512, interruptible=interruptible,
                    waiting_tokens=waiting,
                )
                runners = [
                    LlamaCppStageRunner(StageModelSpec(
                        model_name="physical", layer_start=package.layer_start, layer_end=package.layer_end,
                        total_layers=total, threads=2, artifact_identity=package.artifact_identity,
                        stage_package_identity=package.package_identity, canonical_model_source=package.model_source,
                        canonical_model_revision=package.model_revision,
                    ), str(package.root), package.package_id, config)
                    for package in packages
                ]
                try:
                    results.append(self._read(*runners))
                finally:
                    for runner in runners:
                        runner.close()
        for rows in results[1:]:
            self.assertEqual(len(rows), len(results[0]))
            for index, (alone, waited) in enumerate(zip(results[0], rows)):
                np.testing.assert_array_equal(waited, alone, err_msg=str(index))

    def _read(self, head, tail) -> list[np.ndarray]:
        """Three rounds of four chats, each one with a text and some words, and a fifth one that copies the first."""

        numbers, rows = np.random.default_rng(5), []

        def run(chat: int, count: int) -> None:
            tokens = torch.from_numpy(numbers.integers(3, 1000, size=(1, count)))
            hidden = head.forward_ids(chat, tokens)
            rows.extend((hidden.numpy(), np.asarray(tail.forward_scores(chat, hidden, all_rows=True))))

        for turn in range(3):
            for chat in range(4):
                for runner in (head, tail):
                    if turn == 0:
                        runner.begin(chat)
                    else:
                        runner.truncate(chat, runner.sequence_length(chat) - chat)
                for count in (64, 11 + 9 * chat, 1, 1, 1):
                    run(chat, count)
        for runner in (head, tail):
            runner.end(3)
            runner.begin_from(9, 0, 128)
        run(9, 5)
        run(0, 1)
        return rows


if __name__ == "__main__":
    unittest.main()
