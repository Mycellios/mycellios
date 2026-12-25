"""Pinned llama.cpp stage runtime.

The pure tests need only numpy. The physical test runs when
``MYCELLIOS_LLAMA_CPP_DIR`` names a directory holding exactly a pinned build
and ``MYCELLIOS_LLAMA_CPP_MODEL`` names a complete Llama-architecture GGUF; it
is skipped otherwise and never downloads anything.
"""

from __future__ import annotations

import ctypes
import hashlib
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, Mock, patch

import numpy as np

from distributed_runtime.llama_cpp_runtime import (
    PINNED_BUILDS,
    LlamaCppLibrary,
    LlamaCppRuntimeError,
    LlamaCppStage,
    LlamaCppStageOptions,
    PinnedLlamaCppBuild,
    measure_batch_classes,
    plan_micro_batches,
    verify_build_directory,
)


def _fake_build(files: dict[str, bytes]) -> PinnedLlamaCppBuild:
    return PinnedLlamaCppBuild(
        build="b0",
        target="test",
        archive_sha256="0" * 64,
        archive_url="https://example.invalid/llama.zip",
        archive_size=1,
        library_name="llama.dll",
        ggml_name="ggml.dll",
        libraries={name: hashlib.sha256(data).hexdigest() for name, data in files.items()},
    )


class OutputSelectionTests(unittest.TestCase):
    def test_compact_cpu_requests_vocabulary_rows_only_on_the_tail(self) -> None:
        # The pinned runtime extracts every layer input independently of the
        # logit mask. Cover both token input and hidden-state input.
        hidden = np.arange(12, dtype=np.float32).reshape(3, 4)
        logits = np.arange(5, dtype=np.float32)
        masks = []

        def decode(_context, batch):
            masks.append(list(batch.logits[:batch.n_tokens]))
            return 0

        api = Mock()
        api.llama_decode.side_effect = decode
        api.llama_get_embeddings_layer_inp.return_value = hidden.ctypes.data_as(ctypes.POINTER(ctypes.c_float))
        api.llama_get_logits_ith.return_value = logits.ctypes.data_as(ctypes.POINTER(ctypes.c_float))
        api.llama_model_n_embd.return_value = 4
        api.llama_model_n_layer.return_value = 3
        api.llama_vocab_n_tokens.return_value = 5
        library = Mock(api=api)
        for output_layer, compact, gpu in ((2, False, 0), (2, True, 1), (2, True, 0), (None, True, 0)):
            options = LlamaCppStageOptions(output_layer=output_layer, compact_cpu=compact, gpu_layers=gpu)
            stage = LlamaCppStage(library, "test.gguf", options)
            try:
                stage.begin(1)
                if output_layer is not None:
                    for result in (stage.forward_tokens(1, [1, 2, 3]), stage.forward_hidden(1, hidden)):
                        self.assertTrue(np.array_equal(result.hidden, hidden))
                        self.assertIsNone(result.logits)
                    api.llama_get_logits_ith.assert_not_called()
                    if not compact or gpu:
                        self.assertEqual(masks[-2:], [[1, 1, 1], [1, 1, 1]])
                        continue
                    self.assertEqual(masks[-2:], [[0, 0, 0], [0, 0, 0]])
                    api.llama_get_embeddings_layer_inp.return_value = None
                    with self.assertRaisesRegex(LlamaCppRuntimeError, "layer_inputs_are_missing"):
                        stage.forward_tokens(1, [1, 2, 3])
                else:
                    self.assertIsNone(stage.forward_tokens(1, [1, 2, 3], logits_rows="none").logits)
                    self.assertEqual(stage.forward_hidden(1, hidden, logits_rows="last").logits.shape, (1, 5))
                    self.assertEqual(stage.forward_hidden(1, hidden, logits_rows="all").logits.shape, (3, 5))
                    self.assertEqual(masks[-3:], [[0, 0, 0], [0, 0, 1], [1, 1, 1]])
            finally:
                stage.close()


class GroupProbeTests(unittest.TestCase):
    def setUp(self):
        self.api = Mock()
        self.api.llama_model_n_embd.return_value = 3
        self.api.llama_model_n_layer.return_value = 4
        self.api.llama_vocab_n_tokens.return_value = 5
        self.api.llama_decode.return_value = 0
        self.logits = np.arange(10, dtype=np.float32).reshape(2, 5)
        self.api.llama_get_logits_ith.side_effect = lambda _, i: self.logits[i].ctypes.data_as(
            ctypes.POINTER(ctypes.c_float))
        self.stage = LlamaCppStage(Mock(api=self.api), "test.gguf", LlamaCppStageOptions(
            compact_cpu=True, max_sequences=4, context_tokens=16))
        self.addCleanup(self.stage.close)
        self.stage.begin(12)
        self.stage.begin(31)
        self.stage.forward_tokens(12, [2])
        self.api.llama_memory_seq_rm.reset_mock()
        self.api.llama_decode.reset_mock()

    def test_group_rejects_muse_residual_before_decode(self):
        self.stage._residual = Mock()
        with self.assertRaisesRegex(LlamaCppRuntimeError, "Muse"):
            self.stage.probe_decode_group([12, 31], hidden=np.ones((2, 3)))
        self.api.llama_decode.assert_not_called()

    def test_noncontiguous_request_order_and_independent_positions(self):
        def decode(_, batch):
            self.assertEqual(list(batch.pos[:2]), [0, 1])
            self.assertEqual([batch.seq_id[i][0] for i in range(2)], [1, 0])
            self.assertEqual(list(batch.token[:2]), [3, 1])
            self.assertEqual(list(batch.logits[:2]), [1, 1])
            return 0
        self.api.llama_decode.side_effect = decode
        output = self.stage.probe_decode_group([31, 12], tokens=[3, 1])
        np.testing.assert_array_equal(output.logits, self.logits)
        self.assertEqual([self.stage.sequence_length(i) for i in (31, 12)], [1, 2])

    def test_invalid_inputs_do_not_decode(self):
        for ids, tokens in (([12, 12], [2, 3]), ([12, 31], [1]), ([12, 31], [1, 2**32]),
                            ([12, 31], [-1, 2]), ([12, 7], [1, 2]), ([12], [1])):
            with self.assertRaises(ValueError):
                self.stage.probe_decode_group(ids, tokens=tokens)
        with self.assertRaises(ValueError):
            self.stage.probe_decode_group([12, 31], hidden=np.full((2, 3), np.nan))
        self.api.llama_decode.assert_not_called()

    def test_missing_row_rolls_back_both_caches(self):
        self.api.llama_get_logits_ith.side_effect = [self.logits.ctypes.data_as(ctypes.POINTER(ctypes.c_float)), None]
        with self.assertRaisesRegex(LlamaCppRuntimeError, "logits_are_missing"):
            self.stage.probe_decode_group([12, 31], hidden=np.ones((2, 3)))
        self.assertEqual([c.args[1:] for c in self.api.llama_memory_seq_rm.call_args_list],
                         [(0, 1, -1), (1, 0, -1)])
        self.assertEqual([self.stage.sequence_length(i) for i in (12, 31)], [1, 0])

    def test_hidden_output_and_missing_layer_rollback(self):
        stage = LlamaCppStage(Mock(api=self.api), "test.gguf", LlamaCppStageOptions(
            compact_cpu=True, output_layer=2, max_sequences=2))
        self.addCleanup(stage.close)
        stage.begin(12)
        stage.begin(31)
        rows = np.arange(6, dtype=np.float32).reshape(2, 3)
        self.api.llama_get_embeddings_layer_inp.return_value = rows.ctypes.data_as(ctypes.POINTER(ctypes.c_float))
        output = stage.probe_decode_group([12, 31], tokens=[2, 3])
        self.assertIsNone(output.logits)
        np.testing.assert_array_equal(output.hidden, rows)
        self.api.llama_get_embeddings_layer_inp.return_value = None
        self.api.llama_memory_seq_rm.reset_mock()
        with self.assertRaisesRegex(LlamaCppRuntimeError, "layer_inputs_are_missing"):
            stage.probe_decode_group([12, 31], tokens=[1, 2])
        self.assertEqual([c.args[1:] for c in self.api.llama_memory_seq_rm.call_args_list],
                         [(0, 1, -1), (1, 1, -1)])
        self.assertEqual([stage.sequence_length(i) for i in (12, 31)], [1, 1])

    def test_request_begins_from_the_first_tokens_of_another_one(self):
        self.stage.forward_tokens(12, [1, 3])
        self.stage.begin_from(50, 12, 2)
        # llama.cpp copies the whole sequence 0 to the first free one.
        self.assertEqual(self.api.llama_memory_seq_cp.call_args.args[1:], (0, 2, -1, -1))
        self.assertEqual([c.args[1:] for c in self.api.llama_memory_seq_rm.call_args_list], [(2, 0, -1), (2, 2, -1)])
        self.assertEqual([self.stage.sequence_length(i) for i in (12, 50)], [3, 2])
        for source, count in ((12, 0), (12, 4), (12, True), (31, 1), (99, 1)):
            with self.subTest(source=source, count=count), self.assertRaises(ValueError):
                self.stage.begin_from(51, source, count)
        self.api.llama_memory_seq_cp.assert_called_once()

    def test_failed_rollback_closes_stage(self):
        self.api.llama_decode.return_value = 1
        self.api.llama_memory_seq_rm.return_value = False
        with self.assertRaisesRegex(LlamaCppRuntimeError, "truncate_failed"):
            self.stage.probe_decode_group([12, 31], tokens=[1, 2])
        self.api.llama_free.assert_called_once()
        with self.assertRaisesRegex(LlamaCppRuntimeError, "closed"):
            self.stage.begin(42)


class BuildPinTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.files = {"llama.dll": b"llama", "ggml.dll": b"ggml", "ggml-cpu-x64.dll": b"cpu"}
        for name, data in self.files.items():
            (self.root / name).write_bytes(data)
        self.build = _fake_build(self.files)

    def tearDown(self) -> None:
        self.directory.cleanup()

    def test_accepts_exactly_the_pinned_libraries(self) -> None:
        (self.root / "README.md").write_text("not a library", encoding="utf-8")
        self.assertEqual(verify_build_directory(self.root, self.build), self.root)

    def test_rejects_a_changed_library(self) -> None:
        (self.root / "ggml-cpu-x64.dll").write_bytes(b"patched")
        with self.assertRaisesRegex(LlamaCppRuntimeError, "hash_mismatch:ggml-cpu-x64.dll"):
            verify_build_directory(self.root, self.build)

    def test_rejects_a_missing_library(self) -> None:
        (self.root / "ggml.dll").unlink()
        with self.assertRaisesRegex(LlamaCppRuntimeError, "library_is_missing:ggml.dll"):
            verify_build_directory(self.root, self.build)

    def test_rejects_an_extra_loadable_library(self) -> None:
        # The backend loader would pick up any ggml library in the directory.
        for name in ("ggml-cuda.dll", "libextra.so", "libextra.so.1.0.0", "extra.dylib"):
            with self.subTest(name=name):
                (self.root / name).write_bytes(b"extra")
                with self.assertRaisesRegex(LlamaCppRuntimeError, "unpinned_library"):
                    verify_build_directory(self.root, self.build)
                (self.root / name).unlink()

    def test_rejects_a_missing_directory(self) -> None:
        with self.assertRaisesRegex(LlamaCppRuntimeError, "directory_is_missing"):
            verify_build_directory(self.root / "absent", self.build)

    def test_pinned_builds_are_complete(self) -> None:
        for key, build in PINNED_BUILDS.items():
            with self.subTest(build=key):
                self.assertEqual(build.runtime_abi, key)
                self.assertIn(build.library_name, build.libraries)
                self.assertIn(build.ggml_name, build.libraries)
                self.assertRegex(build.archive_sha256, r"^[0-9a-f]{64}$")
                for digest in build.libraries.values():
                    self.assertRegex(digest, r"^[0-9a-f]{64}$")


    def test_every_build_can_interrupt_an_input(self) -> None:
        for key, build in PINNED_BUILDS.items():
            loaded: list[tuple[str, MagicMock]] = []

            def load(path: str, loaded=loaded) -> MagicMock:
                loaded.append((Path(path).name, MagicMock()))
                loaded[-1][1].ggml_backend_dev_count.return_value = 0
                return loaded[-1][1]

            with self.subTest(build=key), patch("distributed_runtime.llama_cpp_runtime.C.CDLL", load):
                library = LlamaCppLibrary(self.root, build, compact_cpu=True)
                LlamaCppStage(library, "view.gguf", LlamaCppStageOptions(
                    compact_cpu=True, interruptible=True, max_sequences=2)).close()
                name, base = loaded[0]  # the others need it
                self.assertIn("ggml-base", name)
                self.assertIn(name, build.libraries)
                self.assertIsNotNone(base.ggml_op_desc.argtypes)


class BatchClassTests(unittest.TestCase):
    def _measure(self, differs, sizes, tokens=range(10, 27)):
        """Measure a decoder whose results have other bits where ``differs(chunk)``."""

        self.calls: list[tuple[int, ...]] = []
        self.resets: list[int] = []

        def decode(chunk):
            self.calls.append(tuple(chunk))
            bias = 0.5 if differs(chunk) else 0.0
            return np.array([[token + bias] for token in chunk], dtype=np.float32)

        return measure_batch_classes(decode, lambda: self.resets.append(len(self.calls)), list(tokens), sizes)

    def test_measurement_decodes_the_same_tokens_per_size(self) -> None:
        # Results depend on the chunk length past 4, like a kernel switch.
        report = self._measure(lambda chunk: len(chunk) > 4, [2, 4, 6], range(10, 16))
        self.assertEqual(report.classes, ((1, 2, 4), (6,)))
        self.assertEqual((report.exact_sizes, report.max_exact_size), ((1, 2, 4), 4))
        self.assertEqual(self.resets, [0, 6, 9, 11])
        self.assertEqual(self.calls[:6], [(10,), (11,), (12,), (13,), (14,), (15,)])
        self.assertIn((14, 15), self.calls)  # size 4 ends with a shorter chunk

    def test_measurement_ends_with_the_first_chunk_that_differs(self) -> None:
        # Observed with experts and on Vulkan: size 1 differs from every wave size.
        report = self._measure(lambda chunk: len(chunk) > 1, range(1, 18))
        self.assertEqual((report.classes, report.max_exact_size), (((1,), (2,)), 1))
        self.assertEqual(self.calls[17:], [(10, 11)])

    def test_a_size_is_exact_only_with_all_its_chunks(self) -> None:
        report = self._measure(lambda chunk: len(chunk) == 3 and 24 in chunk, range(1, 18))
        self.assertEqual((report.classes, report.exact_sizes), (((1, 2), (3,)), (1, 2)))
        self.assertEqual(self.calls[-1], (22, 23, 24))

    def test_every_size_can_be_exact(self) -> None:
        report = self._measure(lambda chunk: False, range(1, 5))
        self.assertEqual((report.classes, report.max_exact_size), (((1, 2, 3, 4),), 4))

    def test_measurement_rejects_empty_tokens(self) -> None:
        with self.assertRaisesRegex(ValueError, "at least one token"):
            measure_batch_classes(lambda chunk: np.zeros((len(chunk), 1)), lambda: None, [], [2])


class MicroBatchPlanTests(unittest.TestCase):
    def test_cuts_a_wave_into_the_fewest_exact_chunks(self) -> None:
        self.assertEqual(plan_micro_batches(17, 7), (7, 7, 3))
        self.assertEqual(plan_micro_batches(14, 7), (7, 7))
        self.assertEqual(plan_micro_batches(3, 7), (3,))
        self.assertEqual(plan_micro_batches(5, 1), (1, 1, 1, 1, 1))

    def test_rejects_invalid_sizes(self) -> None:
        for count, size in ((0, 4), (4, 0), (-1, 2), (3, -2)):
            with self.subTest(count=count, size=size):
                with self.assertRaises(ValueError):
                    plan_micro_batches(count, size)


class StageOptionTests(unittest.TestCase):
    def test_rejects_invalid_options(self) -> None:
        for options in (
            {"threads": 0},
            {"context_tokens": 0},
            {"batch_tokens": -1},
            {"max_sequences": 0},
            {"gpu_layers": -1},
            {"output_layer": -1},
            {"threads": True},
        ):
            with self.subTest(options=options):
                with self.assertRaises(ValueError):
                    LlamaCppStageOptions(**options)


_BUILD_DIR = os.environ.get("MYCELLIOS_LLAMA_CPP_DIR")
_MODEL = os.environ.get("MYCELLIOS_LLAMA_CPP_MODEL")
_BUILD_KEY = os.environ.get("MYCELLIOS_LLAMA_CPP_BUILD", "llama.cpp-b12613-win-vulkan-x64")
_MODULE = Path(__file__).resolve().parents[1] / "distributed_runtime" / "llama_cpp_runtime.py"

# Runs in a separate interpreter that never imports Torch: on Windows, Torch's
# Intel OpenMP and llama.cpp's LLVM OpenMP cannot initialize in one process.
_PHYSICAL_CHECKS = r'''
import importlib.util, json, sys
import numpy as np
spec = importlib.util.spec_from_file_location("llama_cpp_runtime", sys.argv[1])
rt = importlib.util.module_from_spec(spec); sys.modules["llama_cpp_runtime"] = rt; spec.loader.exec_module(rt)
assert "torch" not in sys.modules
library = rt.LlamaCppLibrary.load(sys.argv[2], rt.PINNED_BUILDS[sys.argv[3]])
stage = rt.LlamaCppStage(library, sys.argv[4], rt.LlamaCppStageOptions(
    gpu_layers=int(sys.argv[5]), threads=4, context_tokens=1024, max_sequences=2))
prompt = [1, 9690, 198, 2683, 359, 253, 5356, 5646, 11173, 3365, 3511, 308, 34519, 28, 7018, 411, 407, 19712, 8182, 2]
result = {}
stage.begin(1)
stage.forward_tokens(1, prompt, logits_rows="none")
first = stage.forward_tokens(1, [260, 1352, 3364]).logits
stage.truncate(1, len(prompt))
stage.forward_tokens(1, [42, 43], logits_rows="none")
stage.truncate(1, len(prompt))
again = stage.forward_tokens(1, [260, 1352, 3364]).logits
result["redecode_identical"] = bool(np.array_equal(first, again))
result["length"] = stage.sequence_length(1)
stage.begin(2)
stage.forward_tokens(2, prompt[:5], logits_rows="none")
result["second_length"] = stage.sequence_length(2)
try:
    stage.begin(3)
    result["capacity_error"] = None
except rt.LlamaCppRuntimeError as error:
    result["capacity_error"] = str(error)
stage.end(1); stage.end(2)
report = rt.measure_stage_batch_classes(stage, prompt, (prompt * 2)[:17], range(1, 18))
result["classes"] = [list(group) for group in report.classes]
result["exact_sizes"] = list(report.exact_sizes)
stage.close()
print(json.dumps(result))
'''


@unittest.skipUnless(_BUILD_DIR and _MODEL, "pinned llama.cpp build and GGUF model are not configured")
class PhysicalStageTests(unittest.TestCase):
    """A complete model on one stage: lifecycle, truncation and the self-test."""

    def test_stage_in_a_torch_free_process(self) -> None:
        import json
        import subprocess
        import sys

        gpu_layers = os.environ.get("MYCELLIOS_LLAMA_CPP_GPU_LAYERS", "0")
        completed = subprocess.run(
            [sys.executable, "-I", "-B", "-c", _PHYSICAL_CHECKS, str(_MODULE), _BUILD_DIR, _BUILD_KEY, _MODEL, gpu_layers],
            capture_output=True, text=True, timeout=900, check=False,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr[-2000:])
        result = json.loads(completed.stdout.strip().splitlines()[-1])
        self.assertTrue(result["redecode_identical"])
        self.assertEqual(result["length"], 23)
        self.assertEqual(result["second_length"], 5)
        self.assertEqual(result["capacity_error"], "llama_cpp_sequence_capacity_exhausted")
        self.assertIn(1, result["exact_sizes"])
        print(f"\nbatch classes: {result['classes']}", flush=True)


if __name__ == "__main__":
    unittest.main()
