"""Private LFM2 route decisions, including a real GDLP socket on loopback."""

from __future__ import annotations

from dataclasses import replace
import hashlib
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import torch

from distributed_runtime import magnitude_route as route, native_gguf as gguf
from distributed_runtime.device import resolve_torch_execution_device
from distributed_runtime.engine import DistributedPipelineEngine, GenerationInput, LocalPipelineEngine, _reserve_port
from distributed_runtime.magnitude_lfm2 import StageMemory
from distributed_runtime.magnitude_profiles import LFM2_PROFILES, Lfm2Profile
from distributed_runtime.native_gguf_runtime import NativeGgufRuntimeConfig
from tests.test_magnitude_lfm2 import _fixture


class MagnitudeRouteTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        source, config = _fixture(self.root, layers=16)
        pin = Lfm2Profile(hashlib.sha256(config.read_bytes()).hexdigest(), "test", "r1", "unused")
        self.enterContext(patch.dict(LFM2_PROFILES, {hashlib.sha256(source.read_bytes()).hexdigest(): pin}))
        self.enterContext(patch.dict(route.REFERENCES, {"test": tuple(range(12))}))
        self.enterContext(patch("distributed_runtime.magnitude_lfm2.available_host_memory_bytes", return_value=8 << 30))
        options = dict(config_source=config, model_source="test", model_revision="r1")
        self.package = gguf.build_native_gguf_stage(
            source, self.root / "full", layer_start=0, layer_end=16, **options,
        )
        head, self.tail = gguf.build_native_gguf_fleet(
            source, self.root / "split", layers_per_stage=8, **options,
        ).stages
        self.full = (str(self.package.root), self.package.package_id)
        self.head = (str(head.root), head.package_id)
        self.peer = route.Peer("127.0.0.1", "127.0.0.1", _reserve_port(), self.tail.package_id)
        self.ready = self.root / "ready.json"
        _, self.layout = route._inspect(self.head, route.HEAD)
        self.cap = max(self.layout.memory(part).required for part in (route.HEAD, route.TAIL))

    def test_accounting_tied_embeddings_history_and_recheck_before_decode(self):
        full, head, tail = (self.layout.memory(part) for part in (route.FULL, route.HEAD, route.TAIL))
        self.assertEqual(head.weights + tail.weights - full.weights, 32 * 8 * 4)
        self.assertEqual(head.histories + tail.histories, full.histories)
        self.assertGreater(full.required, self.cap)
        self.assertGreater(full.required, full.weights + full.histories)
        with patch("distributed_runtime.magnitude_route.resolve_torch_execution_device",
                   wraps=resolve_torch_execution_device) as resolve:
            selected = route.select_route(full=self.full, head=self.head, limit=full.required)
            resolve.assert_called_once_with("cpu")
        self.assertEqual(selected.config.boundaries, (0, 16))
        self.assertEqual(selected.report["device"], "cpu")
        self.assertEqual(route.select_route(full=self.full, limit=self.cap).report["reason"], "need_head_package")
        self.assertEqual(route.select_route(head=self.head, limit=self.cap).report["reason"], "need_ready_tail")
        blocked = route.select_route(full=self.full, head=self.head, limit=head.required - 1)
        self.assertIsNone(blocked.config)
        self.assertEqual(blocked.report["reason"], "insufficient_head_memory")
        with patch("distributed_runtime.magnitude_lfm2.available_host_memory_bytes", return_value=full.required - 1):
            with self.assertRaisesRegex(RuntimeError, "insufficient cpu memory"):
                LocalPipelineEngine(selected.config)
        with self.assertRaisesRegex(ValueError, "positive memory budget"):
            NativeGgufRuntimeConfig("unused", "0" * 64, magnitude_memory_bytes=1)
        with self.assertRaisesRegex(ValueError, "positive"):
            route.select_route(full=self.full, limit=True)
        with self.assertRaisesRegex(gguf.NativeGgufError, "identity"):
            route.select_route(full=(self.full[0], self.tail.package_id), limit=self.cap)

    def test_shared_gpu_uses_smaller_budget_and_missing_ram_fails_closed(self):
        memory = StageMemory(100, 40, 20, 10)
        device = replace(resolve_torch_execution_device("cpu"), accelerated=True, backend="directml")
        video = {"budgetBytes": 200, "usageBytes": 5, "deviceMemorySharesHost": True}
        with patch("distributed_runtime.magnitude_lfm2.video_memory_observation", return_value=video), \
                patch("distributed_runtime.magnitude_lfm2.available_host_memory_bytes", return_value=170) as host:
            self.assertEqual(memory.available(device, 210), 170)
            self.assertEqual(memory.available(device, 120), 120)
            host.return_value = None
            self.assertEqual(memory.available(device, 210), 0)
            video["deviceMemorySharesHost"] = False
            host.return_value = 29
            self.assertEqual(memory.available(device, 210), 0)
            host.return_value = 30
            self.assertEqual(memory.available(device, 210), 195)

    def _timing(self, device, first):
        execution = device.snapshot(weight_bytes=self.layout.memory(route.FULL).weights, precision="float32")
        execution.update(executor="magnitude-lfm2", activeRequests=0, historyBytes=0)
        data = {
            "model": "test", "identity": self.package.artifact_identity, "packageId": self.package.package_id,
            "route": "single-stage", "torch": str(torch.__version__), "threads": 2, "prefillChunkTokens": 3,
            "promptTokens": 6, "generatedTokens": 12, "warmups": 1, "verifiedGenerations": 4,
            "observed": {"requested_device": device.backend, "total_stage_count": 1, "observed_stage_count": 1,
                         "stages": [{"stage": 0, "layer_end": 16, "execution": execution}]},
            "samples": [{"totalMs": ms + 110, "firstTokenMs": ms, "decodeTokensPerSecond": 100}
                        for ms in (first, first + 1, 10000)],
            "median": {"totalMs": 1},
        }
        path = self.root / (device.backend + ".json")
        path.write_text(json.dumps(data))
        return path

    def test_same_workload_medians_only_rank_admitted_local_devices(self):
        cpu = resolve_torch_execution_device("cpu")
        gpu = replace(cpu, requested="directml", accelerated=True, backend="directml", kind="gpu", name="test GPU")
        timings = (self._timing(cpu, 300), self._timing(gpu, 100))
        options = dict(full=self.full, limit=2 << 30, timings=timings, allow_directml=True)
        with patch.object(route, "resolve_torch_execution_device", side_effect={"cpu": cpu, "directml": gpu}.__getitem__), \
                patch.object(route, "probe_directml") as probe, \
                patch.object(StageMemory, "available", return_value=2 << 30):
            cold = route.select_route(**{**options, "timings": timings[1:]})
            self.assertEqual(cold.config.device, "cpu")
            with self.assertRaisesRegex(ValueError, "duplicate"):
                route.select_route(**{**options, "timings": timings * 2})
            result = route.select_route(**options)
            self.assertEqual(result.config.device, "directml")
            self.assertEqual(result.report["local"]["directml"]["medianMs"], 211)
            self._timing(gpu, 300)
            self.assertEqual(route.select_route(**options).config.device, "cpu")
            self._timing(gpu, 100)
            probe.side_effect = RuntimeError("failed probe")
            result = route.select_route(**options)
            self.assertEqual(result.report["local"]["directml"]["reason"], "probe_failed")
            self.assertEqual(result.config.device, "cpu")
        record = json.loads(timings[0].read_text())
        for wrong in ({"packageId": self.tail.package_id}, {"model": "other"}, {"torch": "other"},
                      {"route": "external-tail-fp16"}, {"verifiedGenerations": 3}, {"generatedTokens": 13},
                      {"observed": {**record["observed"], "requested_device": "directml"}}):
            with self.assertRaises(ValueError):
                route._median_ms({**record, **wrong}, self.package, cpu, self.layout.memory(route.FULL).weights)
        for bad in (float("nan"), 0, -1, 50):
            record["samples"][0]["totalMs"] = bad
            with self.assertRaises(ValueError):
                route._median_ms(record, self.package, cpu, self.layout.memory(route.FULL).weights)
        with self.assertRaisesRegex(ValueError, "allowed local device"):
            route.select_route(full=self.full, limit=2 << 30, timings=timings)

    def test_budgeted_duplex_generation_and_rejected_tail_records(self):
        started = threading.Event()
        errors = []
        real_set = route._TailReady.set

        def publish(event):
            real_set(event)
            started.set()

        def serve():
            try:
                route.serve_tail(str(self.tail.root), self.peer, "cpu", self.cap, self.ready)
            except Exception as error:
                errors.append(error)
                started.set()

        options = dict(full=self.full, head=self.head, peer=self.peer, ready_file=self.ready)
        with patch.object(route._TailReady, "set", publish), patch.object(route, "READY_SECONDS", 15):
            listener = threading.Thread(target=serve, daemon=True)
            listener.start()
            self.assertTrue(started.wait(10))
            self.assertEqual(errors, [])
            choice = route.select_route(limit=self.cap, **options)
            self.assertEqual(choice.config.boundaries, (0, 8, 16))
            self.assertFalse(choice.config.spawn_local_stages)
            self.assertGreater(choice.config.deployment_generation, 0)
            request = GenerationInput(1, torch.tensor([[1, 9, 3, 14, 11, 4]]), 4)
            with DistributedPipelineEngine(choice.config) as engine:
                actual, = engine.generate([request])
            listener.join(10)
            self.assertFalse(listener.is_alive())
            self.assertEqual(errors, [])
        local = route.select_route(limit=2 << 30, **options)
        self.assertEqual(local.report["route"], "single-stage")
        engine = LocalPipelineEngine(local.config)
        try:
            expected, = engine.generate([request])
        finally:
            engine.close()
        self.assertEqual(actual.token_ids, expected.token_ids)
        record = json.loads(self.ready.read_text())
        for invalid in (
            {"generation": 0}, {"readyAt": int(time.time()) - 301}, {"readyAt": int(time.time()) + 60},
            {"identity": "other"}, {"weightBytes": 1}, {"layers": [7, 16]}, {"codec": "fp32"},
            {"availableBytesAtAdmission": 0}, {"peer": {**record["peer"], "port": self.peer.port + 1}},
        ):
            self.ready.write_text(json.dumps({**record, **invalid}))
            with self.assertRaisesRegex(ValueError, "mismatched"):
                route.select_route(limit=self.cap, **options)
        with self.assertRaisesRegex(ValueError, "private IPv4"):
            replace(self.peer, host="8.8.8.8")
        with self.assertRaisesRegex(ValueError, "package ID"):
            replace(self.peer, package_id="missing")
        with self.assertRaisesRegex(ValueError, "tail port"):
            replace(self.peer, port=True)

    def test_tail_cannot_publish_readiness_without_memory(self):
        with self.assertRaisesRegex(RuntimeError, "insufficient cpu memory"):
            route.serve_tail(str(self.tail.root), self.peer, "cpu", 1, self.ready)
        self.assertFalse(self.ready.exists())
