"""Exercise the Magnitude stages without a service, network or model download."""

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
from unittest.mock import Mock, patch

import numpy as np
import torch

from distributed_runtime import native_gguf as gguf, native_gguf_remote as remote
from distributed_runtime.engine import (
    DistributedPipelineEngine, GenerationInput, GenerationOutput, PipelineEngineConfig, _reserve_ports,
)
from distributed_runtime.executor_abi import validate_executor_chain
from distributed_runtime.local_engine import LocalPipelineEngine
from distributed_runtime.magnitude_lfm2 import MAX_CONTEXT, MAX_REQUESTS, StageMemory
from distributed_runtime.magnitude_profiles import LFM2_PROFILES, Lfm2Profile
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
from distributed_runtime.magnitude_route import select_route
from distributed_runtime.magnitude_trial import PROMPT, REFERENCES, measure
from tests.test_native_gguf import _write_gguf


SOURCE = "hf://LiquidAI/LFM2.5-350M"
REVISION = "9921cd4d82c0e3986887aa4b376f9446729ef8a3"
REFERENCE = REFERENCES[SOURCE]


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


def _fixture(root, layers=3):
    config = root / "config.json"
    config.write_text(json.dumps({"model_type": "lfm2", "num_hidden_layers": layers, "hidden_size": 8}))
    shapes = {"token_embd.weight": (32, 8), "token_embd_norm.weight": (8,)}
    for i in range(layers):
        p = f"blk.{i}."
        shapes.update({
            p + "attn_norm.weight": (8,), p + "ffn_norm.weight": (8,),
            p + "ffn_up.weight": (12, 8), p + "ffn_gate.weight": (12, 8),
            p + "ffn_down.weight": (8, 12),
        })
        if i % 3 == 1:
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
        source, layers=layers, hidden=8, architecture="lfm2",
        tensors={
            name: (0, shape[::-1], rng.normal(0, 0.4, shape).astype("<f4").tobytes())
            for name, shape in shapes.items()
        },
        extra_metadata=(
            ("lfm2.attention.head_count", 4, 2), ("lfm2.attention.head_count_kv", 9, tuple(int(i % 3 == 1) for i in range(layers))),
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
        self.digest = hashlib.sha256(self.source.read_bytes()).hexdigest()
        pin = Lfm2Profile(hashlib.sha256(self.config.read_bytes()).hexdigest(), "test", "r1", "unapproved")
        self.enterContext(patch.dict(LFM2_PROFILES, {self.digest: pin}))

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
        with self.assertRaisesRegex(gguf.NativeGgufError, "materialization contract"):
            gguf.build_native_gguf_stage(
                self.source, self.root / "view", layer_start=0, layer_end=1, llama_cpp_view=True, **self.options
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
        with self.assertRaisesRegex(ValueError, "explicit DirectML"):
            build_native_gguf_stage_runner(_spec(p), _binding(p), device="cuda")
        with self.assertRaisesRegex(gguf.NativeGgufError, "requires"):
            build_native_gguf_stage_runner(_spec(p), replace(_binding(p), magnitude_lfm2=False))
        with self.assertRaisesRegex(gguf.NativeGgufError, "revision"):
            build_native_gguf_stage_runner(replace(_spec(p), canonical_model_revision="r2"), _binding(p))

    def test_pinned_tuples_cannot_be_combined(self):
        self.assertEqual(set(REFERENCES), {p.source for p in LFM2_PROFILES.values()})
        for digest, profile in LFM2_PROFILES.items():
            other, = (p for p in LFM2_PROFILES.values() if p != profile)
            gguf._validate_lfm2_source(digest, profile.config_sha256, profile.source, profile.revision)
            for field in ("config_sha256", "source", "revision"):
                changed = profile._replace(**{field: getattr(other, field)})
                with self.assertRaisesRegex(gguf.NativeGgufError, "pinned"):
                    gguf._validate_lfm2_source(digest, changed.config_sha256, changed.source, changed.revision)

    def test_mac_stage_respects_live_available_memory_and_budget(self):
        memory = StageMemory(10, 0, 0, 0)
        cpu = Mock(accelerated=False)
        with patch("psutil.virtual_memory") as probe, patch("sys.platform", "darwin"):
            probe.return_value.available = 8
            self.assertEqual(memory.available(cpu, 100), 8)
            self.assertEqual(memory.available(cpu, 4), 4)
            probe.side_effect = OSError("unavailable")
            self.assertEqual(memory.available(cpu, 100), 0)

    def test_auto_is_cpu_and_an_explicit_gpu_failure_never_falls_back(self):
        self._allow_fixture()
        p = gguf.build_native_gguf_stage(self.source, self.root / "full", layer_start=0, layer_end=3, **self.options)
        with patch("distributed_runtime.device._cuda_is_usable", return_value=True):
            stage = self._runner(p)
        self.assertEqual(stage.execution_snapshot()["backend"], "cpu")
        self.assertEqual(stage.executor_manifest.device_kinds, ("cpu",))
        with patch("distributed_runtime.magnitude_lfm2.resolve_torch_execution_device",
                   side_effect=RuntimeError("missing accelerator")):
            with self.assertRaisesRegex(RuntimeError, "missing accelerator"):
                build_native_gguf_stage_runner(_spec(p), _binding(p), device="directml")
        with patch("distributed_runtime.magnitude_lfm2.video_memory_observation", return_value={
            "budgetBytes": 10, "usageBytes": 1, "deviceMemorySharesHost": True,
        }):
            gpu = replace(stage.execution_device, accelerated=True, backend="directml")
            self.assertEqual(StageMemory(10, 0, 0, 0).available(gpu, 100), 9)
        with patch("distributed_runtime.magnitude_lfm2.dequantize_gguf_tensor") as decode:
            with self.assertRaisesRegex(RuntimeError, "insufficient cpu memory"):
                build_native_gguf_stage_runner(_spec(p), replace(_binding(p), magnitude_memory_bytes=1))
            decode.assert_not_called()

    def test_dynamic_attention_matches_arena_after_chunking_decode_and_rollback(self):
        # Exercise the DirectML algorithm on CPU. This is not a device probe.
        self._allow_fixture()
        p = gguf.build_native_gguf_stage(self.source, self.root / "full", layer_start=0, layer_end=3, **self.options)
        arena, dynamic = self._runner(p), self._runner(p)
        dynamic.execution_device = replace(dynamic.execution_device, backend="directml")
        for runner in (arena, dynamic):
            runner.begin(1)
        for start, seq in [(0, [1, 5, 9]), (3, [2]), (2, [11, 15]), (0, [2, 3])]:
            for runner in (arena, dynamic):
                runner.truncate(1, start)
            ids = torch.tensor([seq])
            expected, tokens = arena.forward_ids_with_tokens(1, ids, token_mode="all")
            actual, results = dynamic.forward_ids_with_tokens(1, ids, token_mode="all")
            torch.testing.assert_close(actual, expected)
            self.assertEqual(results, tokens)

    def test_benchmark_excludes_warmup_and_rejects_drift_or_reuse(self):
        engine = Mock()
        sample = GenerationOutput(1, REFERENCE, "length", 10, 5, 65)
        warmup = replace(sample, ttft_ms=999, total_ms=1054)
        engine.generate.side_effect = [(warmup,), (sample,), (sample,), (sample,)]
        report = measure(engine, REFERENCE, 3)
        self.assertEqual(len(report["samples"]), 3)
        self.assertEqual(report["median"], {"firstTokenMs": 10, "decodeTokensPerSecond": 200, "totalMs": 65})
        for bad in (replace(sample, token_ids=REFERENCE[:-1]), replace(sample, reused_kv_tokens=1),
                    replace(sample, finish_reason="stop"), replace(sample, tpot_ms=float("nan"))):
            engine.generate.side_effect = [(bad,)]
            with self.assertRaises(RuntimeError):
                measure(engine, REFERENCE, 3)
        engine.generate.side_effect = [(warmup,), (replace(sample, token_ids=()),)]
        with self.assertRaisesRegex(RuntimeError, "mismatch"):
            measure(engine, REFERENCE, 3)

    def test_duplex_only_for_two_magnitude_stages_and_one_return_reader(self):
        self._allow_fixture()
        head, tail = gguf.build_native_gguf_fleet(
            self.source, self.root / "pair", ranges=[(0, 1), (1, 3)], **self.options,
        ).stages
        port = _reserve_ports(1)[0]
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
        LFM2_PROFILES[self.digest] = LFM2_PROFILES[self.digest]._replace(manifest_id=manifest.manifest_id)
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


@unittest.skipUnless(os.environ.get("MYCELLIOS_MAGNITUDE_LFM2_GGUF"), "requires the pinned local LFM2 GGUF")
class RealMagnitudeLayerTests(unittest.TestCase):
    @staticmethod
    @torch.inference_mode()
    def _full_prefix_reference(package, count, prompts):
        """Recompute the golden IDs with Transformers, without our attention or caches."""
        from transformers import AutoConfig, Lfm2ForCausalLM
        from transformers.models.lfm2.modeling_lfm2 import Lfm2RotaryEmbedding

        keys = {
            "attn_norm": "operator_norm", "ffn_norm": "ffn_norm",
            "ffn_gate": "feed_forward.w1", "ffn_up": "feed_forward.w3", "ffn_down": "feed_forward.w2",
            "shortconv.conv": "conv.conv", "shortconv.in_proj": "conv.in_proj", "shortconv.out_proj": "conv.out_proj",
            "attn_q": "self_attn.q_proj", "attn_k": "self_attn.k_proj", "attn_v": "self_attn.v_proj",
            "attn_output": "self_attn.out_proj", "attn_q_norm": "self_attn.q_layernorm",
            "attn_k_norm": "self_attn.k_layernorm",
        }
        config = AutoConfig.from_pretrained(package.root, local_files_only=True, trust_remote_code=False)
        with torch.device("meta"):
            model = Lfm2ForCausalLM(config)
        model.eval()
        doc = gguf.parse_gguf(package.root / gguf.NATIVE_GGUF_STAGE_WEIGHTS)
        state = {}
        with doc.path.open("rb") as stream:
            for tensor in doc.tensors:
                stream.seek(tensor.data_offset)
                value = gguf.dequantize_gguf_tensor(tensor, stream.read(tensor.size_bytes))
                if tensor.name == "token_embd.weight":
                    state["model.embed_tokens.weight"] = state["lm_head.weight"] = value
                elif tensor.name == "token_embd_norm.weight":
                    state["model.embedding_norm.weight"] = value
                else:
                    _, layer, kind = tensor.name.removesuffix(".weight").split(".", 2)
                    name = f"model.layers.{layer}.{keys[kind]}.weight"
                    state[name] = value[:, None, :] if kind == "shortconv.conv" else value
        model.load_state_dict(state, strict=True, assign=True)
        model.model.rotary_emb = Lfm2RotaryEmbedding(config)
        output = []
        for step in range(count):
            ids = torch.tensor([[*PROMPT, *output]])
            logits = model(ids, use_cache=False).logits[0]
            if step == 0:
                prefill = tuple(logits.argmax(-1).tolist())
            output.append(int(logits[-1].argmax().item()))
        first_tokens = tuple(int(model(ids, use_cache=False).logits[0, -1].argmax()) for ids in prompts)
        return prefill, tuple(output), first_tokens

    def test_golden_tokens_local_and_over_gdlp(self):
        source = os.environ["MYCELLIOS_MAGNITUDE_LFM2_GGUF"]
        config = Path(os.environ["MYCELLIOS_MAGNITUDE_LFM2_CONFIG"]).resolve()
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        manifest = build_tensor_manifest(source, config)
        pin = LFM2_PROFILES[manifest["source"]["sha256"]]
        self.assertEqual(manifest["manifestId"], pin.manifest_id)
        options = dict(config_source=config, model_source=pin.source, model_revision=pin.revision)
        reference = REFERENCES[pin.source]
        ids = torch.tensor([PROMPT])
        full = gguf.build_native_gguf_stage(source, root / "full", layer_start=0, layer_end=16, **options)
        # Exercise a partial last chunk and the exact prompt plus output limit.
        prompts = [torch.tensor([(PROMPT * 86)[:length]]) for length in (65, 511)]
        expected_prefill, expected, first_tokens = self._full_prefix_reference(full, len(reference), prompts)
        self.assertEqual(expected, reference)
        local = build_native_gguf_stage_runner(_spec(full), _binding(full))
        try:
            local.begin(1)
            _, prefill = local.forward_ids_with_tokens(1, ids, token_mode="all")
            self.assertEqual(prefill, expected_prefill)
            output = [prefill[-1]]
            for _ in range(len(reference) - 1):
                _, token = local.forward_ids_with_tokens(1, torch.tensor([[output[-1]]]))
                output.append(token)
            self.assertEqual(tuple(output), reference)
        finally:
            local.close()

        budgets = (1536, 1024) if pin.source == SOURCE else (3072, 2048)
        for budget, context, prompt, first in zip(budgets, (None, 512), prompts, first_tokens, strict=True):
            with self.subTest(budget=budget, context=context):
                choice = select_route(
                    full=(str(full.root), full.package_id), limit=budget << 20,
                    allow_disk=True, disk_context_tokens=context,
                )
                self.assertEqual(choice.report["route"], "disk-backed-cpu")
                paged = LocalPipelineEngine(choice.config)
                try:
                    self.assertEqual(paged.maximum_context, context or MAX_CONTEXT)
                    result, = paged.generate([GenerationInput(1, prompt, 1)])
                    self.assertEqual(result.token_ids, (first,))
                    disk = paged.execution_topology["stages"][0]["execution"]["disk"]
                    passes = (prompt.shape[1] + 31) // 32
                    self.assertEqual(disk["layerLoads"], passes * disk["streamedLayers"])
                    self.assertEqual(disk["cacheBytes"], 0)
                finally:
                    paged.close()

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
                    result, = engine.generate([GenerationInput(11958, ids, len(reference))])
                    self.assertEqual(tuple(result.token_ids), reference)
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
