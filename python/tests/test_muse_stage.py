from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from distributed_runtime.llama_cpp_runtime import LlamaCppRuntimeError, LlamaCppStage, LlamaCppStageOptions
from distributed_runtime.muse_stage import MUSE_SHA256, MuseRange, build_muse_views, plan_muse_view
from distributed_runtime.native_gguf import GgufArray, GgufDocument, GgufMetadata, GgufTensor, NativeGgufError


class MuseStageTests(unittest.TestCase):
    def setUp(self):
        self.pattern = (True, True, True, False) * 13
        metadata = (
            GgufMetadata("general.architecture", 8, "muse-glimmer"),
            GgufMetadata("muse-glimmer.embedding_length", 4, 4),
            GgufMetadata("muse-glimmer.attention.sliding_window_pattern", 9, GgufArray(7, self.pattern)),
        )
        names = ["token_embd.weight", "output.weight", "output_norm.weight"]
        names.extend(f"blk.{i}.attn_norm.weight" for i in range(52))
        tensors = tuple(GgufTensor(name, (4, 8), 0, i * 128, 128, 1024 + i * 128)
                        for i, name in enumerate(names))
        self.source = GgufDocument(Path("model"), 3, metadata, tensors, 32, 1024, MUSE_SHA256)

    def test_views_preserve_layer_offsets_and_window(self):
        for start, end in ((0, 24), (24, 52)):
            plan, metadata, view = plan_muse_view(self.source, MuseRange(start, end), Path("view"))
            offsets = {tensor.name: tensor.source and tensor.source.data_offset for tensor in plan}
            pattern = next(e.value.values for e in metadata if e.key.endswith("sliding_window_pattern"))
            self.assertEqual(pattern, self.pattern[start:end] + (() if start else (False,)))
            self.assertEqual(view.block_count, len(pattern))
            self.assertEqual(view.output_block, None if start else 24)
            self.assertEqual(len(plan), len(offsets))
            self.assertEqual(offsets["token_embd.weight"], self.source.tensors[int(bool(start))].data_offset)
            self.assertEqual(offsets["output.weight"], offsets["token_embd.weight"])
            for i in range(end - start):
                self.assertEqual(offsets[f"blk.{i}.attn_norm.weight"], self.source.tensors[3 + start + i].data_offset)

    def test_unqualified_or_incomplete_input(self):
        for start, end in ((False, 24), (0, 23), (24, 53), (24, 24)):
            with self.assertRaises(NativeGgufError):
                MuseRange(start, end)
        for source in (replace(self.source, file_sha256="0" * 64),
                       replace(self.source, metadata=self.source.metadata[:-1]),
                       replace(self.source, tensors=self.source.tensors[:-1])):
            with self.assertRaises(NativeGgufError):
                plan_muse_view(source, MuseRange(24, 52), Path("view"))

    def test_residual_rejects_other_views_before_loading(self):
        library = Mock(compact_cpu=True)
        library.build.runtime_abi = "llama.cpp-b12613-ubuntu-x64"
        options = LlamaCppStageOptions(muse_residual=True, compact_cpu=True)
        with patch("distributed_runtime.llama_cpp_runtime._sha256_file", return_value="0" * 64):
            with self.assertRaisesRegex(LlamaCppRuntimeError, "unsupported_view"):
                LlamaCppStage(library, "other.gguf", options)
        library.api.llama_model_load_from_file.assert_not_called()

    def test_second_write_failure_publishes_neither_stage(self):
        with TemporaryDirectory() as directory:
            destination = Path(directory) / "pair"
            with patch("distributed_runtime.muse_stage.parse_gguf", return_value=self.source), \
                    patch("distributed_runtime.muse_stage.write_gguf", side_effect=[None, OSError("full")]):
                with self.assertRaisesRegex(OSError, "full"):
                    build_muse_views(self.source.path, destination)
            self.assertEqual(list(Path(directory).iterdir()), [])
