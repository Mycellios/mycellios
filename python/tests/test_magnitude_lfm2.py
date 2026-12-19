"""Exercise the Magnitude CPU stages without a service, network or model download."""

from __future__ import annotations

import argparse
from dataclasses import replace
import hashlib
import json
import os
from pathlib import Path
import queue
import tempfile
import threading
import unittest
from unittest.mock import patch

import numpy as np
import torch

from distributed_runtime import native_gguf as gguf, native_gguf_remote as remote
from distributed_runtime.engine import (
    DistributedPipelineEngine, GenerationInput, PipelineEngineConfig, _reserve_port,
)
from distributed_runtime.executor_abi import validate_executor_chain
from distributed_runtime.magnitude_lfm2 import MAX_CONTEXT, MAX_REQUESTS
from distributed_runtime.model import StageModelSpec
from distributed_runtime.native_gguf_remote import (
    build_remote_native_gguf_stage,
    build_tensor_manifest,
    file_range_fetcher,
    load_tensor_manifest,
)
from distributed_runtime.native_gguf_runtime import (
    NativeGgufRuntimeConfig,
    add_native_gguf_arguments,
    build_native_gguf_stage_runner,
    native_gguf_runtime_from_args,
)
from distributed_runtime.protocol import TensorCodec
from distributed_runtime.stage import StageProcessConfig, run_stage_process, validate_stage_config
from tests.test_native_gguf import _write_gguf


SOURCE = "hf://LiquidAI/LFM2.5-350M"
REVISION = "9921cd4d82c0e3986887aa4b376f9446729ef8a3"


def _binding(p):
    return NativeGgufRuntimeConfig(str(p.root), p.package_id, magnitude_lfm2=True)


def _spec(p):
    return StageModelSpec(
        "sealed-native-gguf", p.layer_start, p.layer_end, p.total_layers, 1,
        artifact_identity=p.artifact_identity,
        canonical_model_source=p.model_source,
        canonical_model_revision=p.model_revision,
        stage_package_identity=p.package_identity,
    )


def _fixture(root):
    config = root / "config.json"
    config.write_text(json.dumps({"model_type": "lfm2", "num_hidden_layers": 3, "hidden_size": 8}))
    shapes = {"token_embd.weight": (32, 8), "token_embd_norm.weight": (8,)}
    for i in range(3):
        p = f"blk.{i}."
        shapes.update({
            p + "attn_norm.weight": (8,), p + "ffn_norm.weight": (8,),
            p + "ffn_up.weight": (12, 8), p + "ffn_gate.weight": (12, 8),
            p + "ffn_down.weight": (8, 12),
        })
        if i == 1:
            shapes.update({
                p + "attn_q.weight": (8, 8), p + "attn_k.weight": (4, 8),
                p + "attn_v.weight": (4, 8), p + "attn_output.weight": (8, 8),
                p + "attn_q_norm.weight": (4,), p + "attn_k_norm.weight": (4,),
            })
        else:
            shapes.update({
                p + "shortconv.in_proj.weight": (24, 8), p + "shortconv.out_proj.weight": (8, 8),
                p + "shortconv.conv.weight": (8, 3),
            })
    rng = np.random.default_rng(11958)
    source = root / "fixture.gguf"
    _write_gguf(
        source, layers=3, hidden=8, architecture="lfm2",
        tensors={
            name: (0, shape[::-1], rng.normal(0, 0.4, shape).astype("<f4").tobytes())
            for name, shape in shapes.items()
        },
        extra_metadata=(
            ("lfm2.attention.head_count", 4, 2), ("lfm2.attention.head_count_kv", 9, (0, 1, 0)),
            ("lfm2.attention.layer_norm_rms_epsilon", 6, 1e-5), ("lfm2.shortconv.l_cache", 4, 3),
            ("lfm2.rope.freq_base", 6, 1000000.0), ("lfm2.feed_forward_length", 4, 12),
            ("lfm2.vocab_size", 4, 32),
        ),
    )
    return source, config


class MagnitudeLayerTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.source, self.config = _fixture(self.root)
        self.options = dict(config_source=self.config, model_source="test", model_revision="r1")

    def _allow_fixture(self):
        for name, path in (("LFM2_GGUF_SHA256", self.source), ("LFM2_CONFIG_SHA256", self.config)):
            self.enterContext(patch.object(gguf, name, hashlib.sha256(path.read_bytes()).hexdigest()))

    def _runner(self, package):
        runner = build_native_gguf_stage_runner(_spec(package), _binding(package))
        self.addCleanup(runner.close)
        return runner

    def test_requires_pinned_source_explicit_executor_and_bound_identity(self):
        parser = argparse.ArgumentParser()
        add_native_gguf_arguments(parser)
        flags = ["--native-gguf-executor", "magnitude-lfm2"]
        with self.assertRaisesRegex(ValueError, "sealed"):
            native_gguf_runtime_from_args(parser.parse_args(flags))
        with self.assertRaisesRegex(gguf.NativeGgufError, "pinned"):
            gguf.build_native_gguf_fleet(self.source, self.root / "bad", layers_per_stage=1, **self.options)
        self._allow_fixture()
        p = gguf.build_native_gguf_stage(
            self.source, self.root / "head", layer_start=0, layer_end=1, **self.options
        )
        flags.extend(["--native-gguf-package", str(p.root), "--native-gguf-package-id", p.package_id])
        self.assertEqual(native_gguf_runtime_from_args(parser.parse_args(flags)), _binding(p))
        for field, value in (("codec", "int8"), ("max_active_sequences", MAX_REQUESTS + 1), ("speculation", "ngram")):
            args = parser.parse_args(flags)
            setattr(args, field, value)
            with self.assertRaisesRegex(ValueError, "magnitude-lfm2"):
                native_gguf_runtime_from_args(args)
        with self.assertRaisesRegex(ValueError, "llama.cpp"):
            native_gguf_runtime_from_args(parser.parse_args(flags + ["--llama-cpp-build", "test"]))
        with self.assertRaisesRegex(ValueError, "resident CPU"):
            build_native_gguf_stage_runner(_spec(p), _binding(p), device="cuda")
        with self.assertRaisesRegex(gguf.NativeGgufError, "requires"):
            build_native_gguf_stage_runner(_spec(p), replace(_binding(p), magnitude_lfm2=False))
        with self.assertRaisesRegex(gguf.NativeGgufError, "revision"):
            build_native_gguf_stage_runner(replace(_spec(p), canonical_model_revision="r2"), _binding(p))

    def test_duplex_only_for_two_magnitude_stages_and_one_return_reader(self):
        self._allow_fixture()
        head, tail = gguf.build_native_gguf_fleet(
            self.source, self.root / "pair", ranges=[(0, 1), (1, 3)], **self.options,
        ).stages
        port = _reserve_port()
        stage = StageProcessConfig(
            spec=_spec(tail), native_gguf=_binding(tail), pipeline_id=int(tail.artifact_identity[7:23], 16),
            listen_host="127.0.0.1", listen_port=port, return_host="127.0.0.1", return_port=0,
            next_host=None, next_port=None, next_layer_end=None, codec=TensorCodec.FP32,
            one_way_delay_ms=0, bandwidth_mbps=0, device="cpu",
        )
        with self.assertRaisesRegex(ValueError, "return_port"):
            validate_stage_config(replace(stage, native_gguf=None))
        config = PipelineEngineConfig(
            model_name=str(head.root), boundaries=(0, 1, 3), native_gguf_stages=(_binding(head), None),
            codec=TensorCodec.FP32, device="cpu", spawn_local_stages=False, first_stage_port=port,
            startup_timeout_seconds=10, socket_timeout_seconds=10, route_probe_interval_seconds=30,
            max_active_sequences=1, root_batch_window_ms=0, prefill_chunk_tokens=2,
        )
        with self.assertRaisesRegex(ValueError, "return_port"):
            replace(config, native_gguf_stages=None)
        ready = threading.Event()
        metrics = queue.Queue()
        thread = threading.Thread(target=run_stage_process, args=(stage, ready, metrics), daemon=True)
        thread.start()
        self.assertTrue(ready.wait(10))
        engine = DistributedPipelineEngine(config)
        try:
            self.assertIsNone(engine._return_listener)
            self.assertIs(engine._downstream, engine._return_socket)
            self.assertIsNone(engine._control_thread)
            for request in (1, 2):
                result, = engine.generate([GenerationInput(request, torch.tensor([[1, 5, 4]]), 3)])
                self.assertEqual(len(result.token_ids), 3)
        finally:
            engine.close()
            thread.join(timeout=5)
        self.assertFalse(thread.is_alive())
        while not metrics.empty():
            self.assertNotIn("fatal_error", metrics.get_nowait())

    def test_chunked_prefill_rollback_and_request_isolation_across_three_ranges(self):
        self._allow_fixture()
        full = self._runner(gguf.build_native_gguf_stage(
            self.source, self.root / "full", layer_start=0, layer_end=3, **self.options
        ))
        fleet = gguf.build_native_gguf_fleet(self.source, self.root / "split", layers_per_stage=1, **self.options)
        manifest = load_tensor_manifest(build_tensor_manifest(self.source, self.config))
        fetch = file_range_fetcher(self.source)
        with self.assertRaisesRegex(remote.TensorManifestError, "pinned tensor manifest"):
            build_remote_native_gguf_stage(
                fetch, manifest, self.root / "wrong", layer_start=0, layer_end=1,
                model_source="test", model_revision="r1",
            )
        self.enterContext(patch.object(remote, "LFM2_MANIFEST_ID", manifest.manifest_id))
        stages = []
        for i, local in enumerate(fleet.stages):
            package = build_remote_native_gguf_stage(
                fetch, manifest, self.root / f"remote-{i}", layer_start=i, layer_end=i + 1,
                model_source="test", model_revision="r1",
            )
            self.assertEqual(package.package_id, local.package_id)
            self.assertEqual("token_embd.weight" in package.tensor_names, i != 1)
            self.assertEqual("token_embd_norm.weight" in package.tensor_names, i == 2)
            stages.append(self._runner(package))
        validate_executor_chain(tuple(stage.executor_manifest for stage in stages))
        head, middle, tail = stages
        for runner in (full, *stages):
            runner.begin(1)
            runner.begin(2)

        def run(request, ids, mode="all"):
            h = head.forward_ids(request, ids)
            h, result = middle.forward_hidden(request, h)
            self.assertIsNone(result)
            return tail.forward_hidden(request, h, token_mode=mode)

        prompt = torch.tensor([[1, 9, 3, 14, 11, 4]])
        expected, tokens = full.forward_ids_with_tokens(1, prompt, token_mode="all")
        self.assertIsNone(run(1, prompt[:, :2], "none")[1])
        run(2, torch.tensor([[2, 8, 6]]))
        h, actual = run(1, prompt[:, 2:])
        torch.testing.assert_close(h, expected[:, 2:])
        self.assertEqual(actual, tokens[2:])
        for runner in stages:
            runner.truncate(1, 2)
            self.assertEqual(runner.sequence_length(2), 3)
        replacement = torch.tensor([[15, 7, 16]])
        reference, token = full.forward_ids_with_tokens(2, torch.cat((prompt[:, :2], replacement), 1))
        h, actual = run(1, replacement, "last")
        torch.testing.assert_close(h, reference[:, 2:])
        self.assertEqual(actual, token)
        with self.assertRaisesRegex(ValueError, "context"):
            head.forward_ids(1, torch.ones((1, MAX_CONTEXT), dtype=torch.long))
        self.assertEqual(head.sequence_length(1), 5)
        with self.assertRaisesRegex(ValueError, "rollback"):
            head.truncate(1, 6)
        for stage in stages:
            stage.end(1)
            stage.end(2)
            self.assertEqual(stage.execution_snapshot()["historyBytes"], 0)
            for request in range(MAX_REQUESTS):
                stage.begin(request)
            with self.assertRaisesRegex(RuntimeError, "capacity"):
                stage.begin(MAX_REQUESTS)


# "The capital of France is" with BOS. Golden IDs from Transformers
# Lfm2ForCausalLM in FP32 using the decoded Q8_0 tensors, full-prefix greedy.
PROMPT = (1, 1098, 5706, 803, 4481, 856)
REFERENCE = (5242, 523, 941, 5271, 3869, 856, 4192, 906, 779, 1529, 2061, 3869)


@unittest.skipUnless(os.environ.get("MYCELLIOS_MAGNITUDE_LFM2_GGUF"), "requires the pinned local LFM2 GGUF")
class RealMagnitudeLayerTests(unittest.TestCase):
    def test_golden_tokens_local_and_over_gdlp(self):
        source = os.environ["MYCELLIOS_MAGNITUDE_LFM2_GGUF"]
        config = Path(os.environ["MYCELLIOS_MAGNITUDE_LFM2_CONFIG"]).resolve()
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        options = dict(config_source=config, model_source=SOURCE, model_revision=REVISION)
        self.assertEqual(build_tensor_manifest(source, config)["manifestId"], remote.LFM2_MANIFEST_ID)
        ids = torch.tensor([PROMPT])
        full = gguf.build_native_gguf_stage(source, root / "full", layer_start=0, layer_end=16, **options)
        local = build_native_gguf_stage_runner(_spec(full), _binding(full))
        try:
            local.begin(1)
            _, prefill = local.forward_ids_with_tokens(1, ids, token_mode="all")
            self.assertEqual(prefill, (1, 1463, 3771, 779, 856, 5242))
            output = [prefill[-1]]
            for _ in range(len(REFERENCE) - 1):
                _, token = local.forward_ids_with_tokens(1, torch.tensor([[output[-1]]]))
                output.append(token)
            self.assertEqual(tuple(output), REFERENCE)
        finally:
            local.close()

        fleet = gguf.build_native_gguf_fleet(source, root / "split", layers_per_stage=8, **options)
        self.assertEqual(fleet.artifact_identity, full.artifact_identity)
        for codec in (TensorCodec.FP32, TensorCodec.FP16):
            with self.subTest(codec=codec):
                engine = DistributedPipelineEngine(PipelineEngineConfig(
                    model_name=str(config.parent), boundaries=(0, 8, 16), codec=codec,
                    threads_per_stage=2, device="cpu", prefill_chunk_tokens=3, max_active_sequences=1,
                    native_gguf_stages=tuple(map(_binding, fleet.stages)),
                    route_probe_interval_seconds=0, root_batch_window_ms=0,
                ))
                try:
                    result, = engine.generate([GenerationInput(11958, ids, len(REFERENCE))])
                    self.assertEqual(tuple(result.token_ids), REFERENCE)
                finally:
                    engine.close()


@unittest.skipUnless(os.environ.get("MYCELLIOS_LFM2_HEAD"), "requires an externally started tail")
class RemoteMagnitudeTests(unittest.TestCase):
    def test_remote_tail(self):
        # Separate host-local inputs. Only the head package is available to
        # the root. Missing peers must fail instead of spawning local stages.
        head = gguf.verify_native_gguf_stage(
            os.environ["MYCELLIOS_LFM2_HEAD"],
            expected_package_id=os.environ["MYCELLIOS_LFM2_HEAD_ID"],
            expected_layer_start=0, expected_layer_end=8, expected_total_layers=16,
        )
        self.assertEqual((head.model_source, head.model_revision), (SOURCE, REVISION))
        engine = DistributedPipelineEngine(PipelineEngineConfig(
            model_name=str(head.root), boundaries=(0, 8, 16), codec=TensorCodec.FP16,
            threads_per_stage=2, device="cpu", prefill_chunk_tokens=3, max_active_sequences=1,
            native_gguf_stages=(_binding(head), None), spawn_local_stages=False,
            first_stage_host=os.environ["MYCELLIOS_LFM2_TAIL_HOST"],
            first_stage_port=int(os.environ["MYCELLIOS_LFM2_TAIL_PORT"]),
            return_bind_host=os.environ["MYCELLIOS_LFM2_RETURN_HOST"],
            return_advertise_host=os.environ["MYCELLIOS_LFM2_RETURN_HOST"],
            return_port=int(os.environ["MYCELLIOS_LFM2_RETURN_PORT"]),
            route_probe_interval_seconds=30, route_probe_timeout_seconds=10, root_batch_window_ms=0,
            startup_timeout_seconds=90, socket_timeout_seconds=60,
        ))
        try:
            for request in (11958, 11959):
                result, = engine.generate([GenerationInput(request, torch.tensor([PROMPT]), len(REFERENCE))])
                self.assertEqual(tuple(result.token_ids), REFERENCE)
        finally:
            engine.close()
