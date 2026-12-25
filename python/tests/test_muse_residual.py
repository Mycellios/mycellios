"""Exercise the Muse residual callback through its native ctypes signature."""

import ctypes as C
import unittest
from unittest.mock import Mock

import numpy as np

from distributed_runtime.llama_cpp_runtime import (
    LlamaCppRuntimeError, LlamaCppStage, LlamaCppStageOptions, _Sequence, _Batch, _MuseResidual, _TensorPrefix,
)


class MuseResidualTests(unittest.TestCase):
    def setUp(self):
        self.base = Mock()
        self.hook = _MuseResidual(self.base)
        self.values = np.arange(12, dtype=np.float32).reshape(3, 4)
        self.tensor = _TensorPrefix(ne=(4, 3, 1, 1))
        self.batch = _Batch(n_tokens=3)
        self.base.ggml_nbytes.return_value = self.values.nbytes
        self.base.ggml_is_contiguous.return_value = True
        self.base.ggml_get_name.return_value = b"embd_norm"

    def run_graph(self, steps):
        api = Mock()
        def decode(*_):
            for name in steps:
                self.base.ggml_get_name.return_value = name
                pointer = C.addressof(self.tensor)
                if self.hook.callback(pointer, True, None):
                    if not self.hook.callback(pointer, False, None):
                        break
            return 0
        api.llama_decode.side_effect = decode
        return self.hook.decode(api, None, self.batch, self.values)

    def test_intercepts_only_embedding_norm_and_releases_buffer(self):
        for _ in range(2):
            self.assertEqual(self.run_graph([b"inp_embd", b"embd_norm", b"attn_norm-0"]), 0)
            self.base.ggml_backend_tensor_set.assert_called_once_with(
                C.addressof(self.tensor), self.values.ctypes.data, 0, self.values.nbytes,
            )
            self.assertIsNone(self.hook.values)
            self.base.ggml_backend_tensor_set.reset_mock()

    def test_missing_duplicate_and_callback_exception_fail_closed(self):
        for steps in ([], [b"attn_norm-0"], [b"embd_norm"] * 2):
            with self.assertRaisesRegex(LlamaCppRuntimeError, "residual_not_applied"):
                self.run_graph(steps)
            self.assertIsNone(self.hook.values)
        self.base.ggml_backend_tensor_set.side_effect = RuntimeError("write failed")
        with self.assertRaisesRegex(LlamaCppRuntimeError, "residual_not_applied"):
            self.run_graph([b"embd_norm"])

    def test_invalid_tensor_never_written(self):
        for tensor in (_TensorPrefix(type=1, ne=(4, 3, 1, 1)), _TensorPrefix(ne=(3, 4, 1, 1))):
            self.tensor = tensor
            with self.assertRaisesRegex(LlamaCppRuntimeError, "residual_not_applied"):
                self.run_graph([b"embd_norm"])
        self.tensor = _TensorPrefix(ne=(4, 3, 1, 1))
        for size, contiguous in ((1, True), (self.values.nbytes, False)):
            self.base.ggml_is_contiguous.return_value = contiguous
            self.base.ggml_nbytes.return_value = size
            with self.assertRaisesRegex(LlamaCppRuntimeError, "residual_not_applied"):
                self.run_graph([b"embd_norm"])
        self.base.ggml_backend_tensor_set.assert_not_called()

    def test_rejects_tokens_and_noncompact_backends(self):
        with self.assertRaisesRegex(LlamaCppRuntimeError, "residual_input_invalid"):
            self.hook.decode(Mock(), None, self.batch, None)
        for gpu, compact in ((0, False), (1, False), (1, True)):
            with self.assertRaisesRegex(ValueError, "compact CPU"):
                LlamaCppStageOptions(muse_residual=True, compact_cpu=compact, gpu_layers=gpu)

    def test_residual_failure_removes_only_uncommitted_positions(self):
        stage = object.__new__(LlamaCppStage)
        stage._closed = False
        stage.library = Mock()
        stage.options = LlamaCppStageOptions(compact_cpu=True, muse_residual=True)
        stage.hidden_size = 4
        stage._contexts, stage._pauses = [(1, 1)], None
        stage._sequences = {7: _Sequence(0, 11)}
        stage._residual = self.hook
        stage.library.api.llama_decode.return_value = 0  # no callback
        with self.assertRaisesRegex(LlamaCppRuntimeError, "residual_not_applied"):
            stage.forward_hidden(7, self.values)
        stage.library.api.llama_memory_seq_rm.assert_called_once_with(1, 0, 11, -1)
        self.assertEqual(stage.sequence_length(7), 11)
