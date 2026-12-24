from contextlib import contextmanager
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from distributed_runtime.llama_cpp_draft import LlamaCppDraftProvider, SealedDraftProvider
from distributed_runtime.llama_cpp_stage_runner import LlamaCppExecutorConfig


class Stage:
    options = SimpleNamespace(batch_tokens=2, context_tokens=10, output_layer=None)
    vocabulary_size = 10

    def begin(self, request_id):
        self.ids = []

    def truncate(self, request_id, keep):
        del self.ids[keep:]

    def end(self, request_id):
        self.ids = None

    def forward_tokens(self, request_id, part, *, logits_rows):
        assert 0 < len(part) <= self.options.batch_tokens
        self.ids.extend(part)
        if part[-1] == 9:
            raise RuntimeError("failed forward")
        if logits_rows == "none":
            return SimpleNamespace(logits=None)
        return SimpleNamespace(logits=np.eye(10)[[sum(self.ids) % 10]])


class DraftTests(unittest.TestCase):
    def setUp(self):
        self.stage = Stage()
        self.provider = LlamaCppDraftProvider(self.stage, max_draft_tokens=3, context_tokens=10)

    def test_partial_acceptance_and_rewind(self):
        self.assertEqual(self.provider.draft([1, 2, 3]), (6, 2, 4))
        self.assertEqual(self.provider.draft([1, 2, 3, 6, 5], 1), (7,))
        self.assertEqual(self.stage.ids, [1, 2, 3, 6, 5])
        self.assertEqual(self.provider.draft([1, 2], 1), (3,))
        self.assertEqual(self.provider.draft([1, 2], 1), (3,))
        self.assertEqual(self.provider.draft([4], 1), (4,))

    def test_reset_on_failure_and_conversation_end(self):
        with self.assertRaises(RuntimeError):
            self.provider.draft([1, 2, 9])
        self.assertIsNone(self.stage.ids)
        self.assertEqual(self.provider.draft([2], 1), (2,))
        self.provider.reset()
        self.provider.reset()
        self.assertIsNone(self.stage.ids)

    def test_single_slot_isolated_by_request(self):
        self.provider.draft_for_request(1, [1, 2], 1)
        old = self.stage.ids
        self.provider.draft_for_request(2, [1, 2, 3], 1)
        self.assertIsNot(old, self.stage.ids)
        self.provider.release_request(1)
        self.assertEqual(self.stage.ids, [1, 2, 3])
        self.provider.release_request(2)
        self.assertIsNone(self.stage.ids)
        self.assertEqual(self.provider.available_draft_tokens([1] * 9, 3), 1)
        with self.assertRaises(ValueError):
            self.provider.draft_for_request(False, [1])

    def test_engine_probe_defers_work_and_corrects_rejected_suffix(self):
        from distributed_runtime.macro_wave_adapter import (
            prepare_linear_macro_wave, resolve_linear_macro_wave,
        )
        from distributed_runtime.speculation import (
            AdaptiveSpeculationConfig, AdaptiveSpeculationController,
        )

        controller = AdaptiveSpeculationController(AdaptiveSpeculationConfig(
            max_draft_tokens=3, candidate_sizes=(2,), min_token_history=0,
            min_classic_observations=2, min_verify_observations=2,
        ))
        for _ in range(2):
            controller.record_classic(latency_seconds=1.0, transferred_bytes=100)
        args = (self.provider, controller, (1, 2))
        idle = prepare_linear_macro_wave(*args, request_id=1, ordinal=0)
        self.assertIsNone(idle.proposal)
        self.assertFalse(hasattr(self.stage, "ids"))
        probe = prepare_linear_macro_wave(*args, request_id=1, ordinal=1, allow_probe=True)
        self.assertEqual(probe.selected_draft_tokens, (3, 6))
        resolved = resolve_linear_macro_wave(probe.proposal, (3, 4, 7))
        self.assertEqual(resolved.emitted_tokens, (3, 4))
        self.assertEqual(resolved.truncate_draft_to, 1)

    def test_bounds(self):
        self.assertEqual(self.provider.draft([0] * 9), (0,))
        self.assertEqual(self.provider.draft([0] * 10), ())
        for history in ([], [0] * 11, [False], [-1], [10], [0.5]):
            with self.assertRaises(ValueError):
                self.provider.draft(history)
        for size in (-1, True, 4):
            with self.assertRaises(ValueError):
                self.provider.draft([1], size)


class Runner:
    """What the process of a sealed complete model answers."""

    info = {"vocabulary_size": 10}

    def __init__(self, spec, package, package_id, config, *, calibrated):
        self.spec, self.config, self.calibrated = spec, config, calibrated
        self.calls, self.ids, self.closed = [], [], False

    def begin(self, request_id):
        self.ids = []

    def truncate(self, request_id, keep):
        self.calls.append(("truncate", keep))
        del self.ids[keep:]

    def end(self, request_id):
        self.ids = None

    def forward_ids_with_tokens(self, request_id, ids, *, token_mode):
        assert token_mode == "last" and ids.shape[0] == 1
        self.calls.append(("read", ids.shape[1]))
        self.ids.extend(ids[0].tolist())
        return None, sum(self.ids) % 10

    def close(self):
        self.closed = True


class SealedDraftTests(unittest.TestCase):
    @contextmanager
    def sealed(self, layers=(0, 4), total=4):
        def verify(package, **expected):
            self.assertEqual(expected, {"expected_package_id": "ab" * 32, "expected_layer_start": 0})
            return SimpleNamespace(
                root=package, layer_end=layers[1], total_layers=total, artifact_identity="sha256:" + "1" * 64,
                package_identity="sha256:" + "ab" * 32, model_source="hf://small/model", model_revision="c" * 40,
            )

        with (
            patch("distributed_runtime.native_gguf.verify_native_gguf_stage", verify),
            patch("distributed_runtime.llama_cpp_stage_runner.LlamaCppStageRunner", Runner),
        ):
            yield SealedDraftProvider(
                "small", "ab" * 32, threads=2, context_tokens=300,
                llama_cpp=LlamaCppExecutorConfig("bin", "views", gpu_layers=20, batch_tokens=4),
            )

    def test_one_word_at_a_time_from_its_own_cpu_process(self):
        with self.sealed() as provider:
            runner = provider._runner
            self.assertEqual((runner.config.gpu_layers, runner.config.max_sequences, runner.config.context_tokens), (0, 1, 300))
            self.assertEqual((runner.spec.layer_start, runner.spec.layer_end, runner.spec.threads), (0, 4, 2))
            # The workspace of the node has one endpoint and it belongs to the route.
            self.assertFalse(runner.calibrated)
            self.assertEqual(provider.draft_for_request(7, [1, 2, 3, 4, 5], 1), (5,))
            self.assertEqual(provider.draft_for_request(7, [1, 2, 3, 4, 5, 5], 1), (0,))
            self.assertEqual(provider.draft_for_request(7, [1, 2, 3, 4, 5, 6], 1), (1,))
            self.assertEqual(runner.calls, [("read", 4), ("read", 1), ("read", 1), ("truncate", 5), ("read", 1)])
            provider.release_request(7)
            self.assertIsNone(runner.ids)
            provider.close()
            self.assertTrue(runner.closed)

    def test_a_part_of_a_model_cannot_guess(self):
        with self.assertRaisesRegex(ValueError, "complete"), self.sealed(total=8):
            pass
