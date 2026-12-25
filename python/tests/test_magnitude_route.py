"""Private LFM2 route decisions, including a real GDLP socket on loopback."""

from __future__ import annotations

from contextlib import closing
from dataclasses import replace
import hashlib
import json
import os
from pathlib import Path
import struct
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import torch

from distributed_runtime import magnitude_route as route, native_gguf as gguf
from distributed_runtime.device import resolve_torch_execution_device
from distributed_runtime.engine import (
    DistributedPipelineEngine, GenerationCancelledError, GenerationInput, GenerationOutput, _reserve_ports,
)
from distributed_runtime.local_engine import LocalPipelineEngine
from distributed_runtime.magnitude_disk import Lfm2DiskLayers, _Batch, _cache_batches, _decode_into
from distributed_runtime.magnitude_lfm2 import StageMemory
from distributed_runtime.magnitude_profiles import LFM2_PROFILES, Lfm2Profile
from distributed_runtime.native_gguf_runtime import NativeGgufRuntimeConfig, build_native_gguf_stage_runner
from tests.test_magnitude_lfm2 import _binding, _fixture, _spec


class DiskCacheTests(unittest.TestCase):
    def test_prioritize_mid_layer_batches_without_sacrificing_coverage(self):
        # Three layers, two batches each. Greedy packing takes the first
        # four batches. Skipping the first lets both smaller starts fit.
        sizes = (6, 3, 4, 3, 4, 3)
        batches = tuple(
            _Batch(i // 2, (gguf.GgufTensor(str(i), (size,), 0, 0, size * 4, 0),))
            for i, size in enumerate(sizes)
        )
        self.assertEqual(_cache_batches(batches, 2, 17 * 4), {1, 2, 3, 4, 5})
        self.assertEqual(_cache_batches(batches, 2, 16 * 4), {0, 1, 2, 3})
        self.assertEqual(_cache_batches(batches, 1, 17 * 4), {0, 1, 2, 3})
        for limit in range(sum(sizes) * 4 + 1):
            greedy = _cache_batches(batches, 1, limit)
            selected = _cache_batches(batches, 2, limit)
            used = sum(sizes[i] * 4 for i in selected)
            self.assertLessEqual(used, limit)
            self.assertGreaterEqual(used, sum(sizes[i] * 4 for i in greedy))
            if selected != greedy:
                self.assertTrue({1, 3, 5}.issubset(selected))


class DiskConversionTests(unittest.TestCase):
    def test_q8_matches_canonical_fp32_bits_including_signed_zero_and_extremes(self):
        data = bytearray()
        for scale in (0.0, -0.0, 2 ** -24, -2 ** -14, 0.1, -1.5, 65504.0):
            for start in range(-128, 128, 32):
                data += struct.pack("<e32b", scale, *range(start, start + 32))
        count = len(data) // 34 * 32
        tensor = gguf.GgufTensor("weights", (256, count // 256), 8, 0, len(data), 0)
        expected = gguf.dequantize_gguf_tensor(tensor, bytes(data)).flatten()
        storage = torch.full((count + 2,), -7.0)
        out = storage[1:-1]
        _decode_into(tensor, memoryview(data), out)
        data[:] = bytes(len(data))
        self.assertTrue(torch.equal(out.view(torch.int32), expected.view(torch.int32)))
        self.assertEqual(storage[[0, -1]].tolist(), [-7.0, -7.0])

    def test_q8_every_finite_half_scale_and_late_invalid_values(self):
        # Exercise all finite scale encodings with zero, both signs and int8 extremes.
        values = bytes([0, 1, 127, 128, 255, 14, 192, 42]) * 4
        data = bytearray()
        for bits in range(1 << 16):
            if bits & 0x7C00 != 0x7C00:
                data.extend(struct.pack("<H", bits))
                data.extend(values)
        data.extend(data[:34])
        count = len(data) // 34 * 32
        tensor = gguf.GgufTensor("weights", (32, count // 32), 8, 0, len(data), 0)
        expected = gguf.dequantize_gguf_tensor(tensor, bytes(data)).flatten()
        out = torch.empty(count)
        _decode_into(tensor, memoryview(data), out)
        self.assertTrue(torch.equal(out.view(torch.int32), expected.view(torch.int32)))
        out.fill_(7)
        for bits in (0x7C00, 0xFC00, 0x7C01, 0xFE00):
            struct.pack_into("<H", data, len(data) - 68, bits)
            with self.assertRaisesRegex(gguf.NativeGgufError, "non-finite"):
                _decode_into(tensor, memoryview(data), out)
            self.assertTrue(torch.all(out == 7))

    def test_malformed_q8_does_not_overwrite_the_workspace(self):
        tensor = gguf.GgufTensor("weights", (32,), 8, 0, 34, 0)
        out = torch.full((32,), 5.0)
        for scale in (float("nan"), float("inf"), -float("inf")):
            data = memoryview(bytearray(struct.pack("<e", scale)) + bytearray(32))
            with self.assertRaisesRegex(gguf.NativeGgufError, "non-finite"):
                _decode_into(tensor, data, out)
        for size in (33, 35):
            with self.assertRaisesRegex(gguf.NativeGgufError, "block size"):
                _decode_into(replace(tensor, size_bytes=size), memoryview(bytearray(size)), out)
        with self.assertRaisesRegex(gguf.NativeGgufError, "output size"):
            _decode_into(tensor, memoryview(bytearray(34)), out[:-1])
        self.assertEqual(out.tolist(), [5.0] * 32)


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
        self.peer = route.Peer("127.0.0.1", "127.0.0.1", _reserve_ports(1)[0], self.tail.package_id)
        self.ready = self.root / "ready.json"
        _, self.layout, _ = route._inspect(self.head, route.HEAD)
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

    def test_inspection_and_runner_each_authenticate_the_weights_once(self):
        weights = self.package.root / gguf.NATIVE_GGUF_STAGE_WEIGHTS
        with patch.object(gguf, "_sha256_stream", wraps=gguf._sha256_stream) as digest:
            package, _, doc = route._inspect(self.full, route.FULL)
            self.assertEqual((doc.path, doc.file_sha256), (weights, package.stage_gguf_sha256))
            self.assertEqual([Path(c.args[0].name) for c in digest.call_args_list].count(weights), 1)
            digest.reset_mock()
            with closing(build_native_gguf_stage_runner(_spec(package), _binding(package))):
                self.assertEqual([Path(c.args[0].name) for c in digest.call_args_list].count(weights), 1)

    def test_inspection_rejects_numeric_lookalikes_in_a_resealed_manifest(self):
        path = self.package.root / gguf.NATIVE_GGUF_STAGE_MANIFEST
        original = path.read_bytes()
        for key, convert in (
            ("ggmlType", bool), ("sizeBytes", float), ("dimensions", lambda dims: list(map(float, dims))),
        ):
            with self.subTest(key=key):
                manifest = json.loads(original)
                del manifest["packageId"]
                record = manifest["tensors"][0]
                record[key] = convert(record[key])
                manifest["packageId"] = hashlib.sha256(gguf._canonical_json(manifest)).hexdigest()
                path.write_text(json.dumps(manifest), encoding="utf-8")
                with self.assertRaisesRegex(gguf.NativeGgufError, "integer"):
                    gguf.verify_native_gguf_stage(self.package.root)

    def test_config_digest_is_checked_before_json_parsing(self):
        path = self.package.root / gguf.NATIVE_GGUF_STAGE_CONFIG
        path.write_bytes(b"!" + path.read_bytes()[1:])
        with self.assertRaisesRegex(gguf.NativeGgufError, "config.json.*digest differs"):
            route._inspect(self.full, route.FULL)

    def test_launch_rejects_changes_since_planning_even_with_restored_size_and_time(self):
        choice = self._disk_choice()
        path = self.package.root / gguf.NATIVE_GGUF_STAGE_WEIGHTS
        before = path.stat()
        data = bytearray(path.read_bytes())
        data[-1] ^= 1
        path.write_bytes(data)
        os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
        with patch.object(gguf, "parse_gguf_header") as parse:
            with self.assertRaisesRegex(gguf.NativeGgufError, "digest differs"):
                LocalPipelineEngine(choice.config)
            parse.assert_not_called()

    def test_change_while_parsing_an_authenticated_header_fails_closed(self):
        path = self.package.root / gguf.NATIVE_GGUF_STAGE_WEIGHTS
        parse = gguf.parse_gguf_header

        def changed(stream, size):
            header = parse(stream, size)
            with path.open("ab") as out:
                out.write(b"x")
            return header

        with patch.object(gguf, "parse_gguf_header", side_effect=changed):
            with self.assertRaisesRegex(gguf.NativeGgufError, "changed during verification"):
                route._inspect(self.full, route.FULL)

    def test_startup_uses_first_warmup_arrival_and_keeps_warm_samples_separate(self):
        choice = self._disk_choice()
        sample = GenerationOutput(1, route.REFERENCES["test"], "length", 10, 5, 65)

        def generate(requests, on_token):
            if requests[0].client_id == 1:
                on_token(1, 0, 0, 17.5)
                on_token(1, 1, 1, 18)
                return [replace(sample, ttft_ms=999)]
            self.assertIsNone(on_token)
            return [sample]

        with (
            patch("distributed_runtime.magnitude_trial.perf_counter", side_effect=[12, 15]),
            patch("distributed_runtime.magnitude_trial.LocalPipelineEngine") as engine,
        ):
            engine.return_value.generate.side_effect = generate
            report = route.run_trial(choice.package, choice.config, 3, selection_started=10)
            engine.return_value.close.assert_called_once()
        self.assertEqual(report["selectionMs"], 2000)
        self.assertEqual(report["engineLoadMs"], 3000)
        self.assertEqual(report["startupToFirstTokenMs"], 7500)
        self.assertEqual(report["median"]["firstTokenMs"], 10)

    def _disk_choice(self, prefix=0, *, context=None):
        memory = self.layout.memory(route.FULL, context_tokens=context)
        _, _, doc = route._inspect(self.full, route.FULL)
        plan = route.Lfm2DiskPlan.build(
            doc, reserve=memory.histories + memory.workspace, available=0, prefix=prefix,
        )
        choice = route.select_route(full=self.full, limit=plan.required, allow_disk=True, disk_context_tokens=context)
        self.assertEqual(choice.report["disk"]["residentLayers"], prefix)
        self.assertEqual(choice.report["route"], "disk-backed-cpu")
        return choice

    def test_short_context_is_explicit_and_only_changes_paged_admission(self):
        normal = self._disk_choice()
        small = self._disk_choice(context=512)
        disk = small.report["disk"]
        self.assertEqual(normal.report["disk"]["maxContextTokens"], 2048)
        self.assertEqual(disk["maxContextTokens"], 512)
        saving = normal.report["disk"]["reservedHistoryBytes"] - disk["reservedHistoryBytes"]
        self.assertGreater(saving, 0)
        self.assertEqual(normal.report["disk"]["requiredBytes"] - disk["requiredBytes"], saving)
        for key in ("fullRequiredBytes", "headRequiredBytes", "tailRequiredBytes"):
            self.assertEqual(small.report[key], normal.report[key])
        minimum = disk["requiredBytes"]
        options = dict(full=self.full, allow_disk=True)
        self.assertIsNone(route.select_route(**options, limit=minimum).config)
        self.assertIsNone(route.select_route(**options, limit=minimum - 1, disk_context_tokens=512).config)
        with patch("distributed_runtime.magnitude_lfm2.available_host_memory_bytes", return_value=minimum - 1):
            with self.assertRaisesRegex(RuntimeError, "insufficient cpu memory"):
                LocalPipelineEngine(small.config)
        resident = route.select_route(**options, limit=small.report["fullRequiredBytes"], disk_context_tokens=512)
        self.assertEqual(resident.report["route"], "single-stage")
        self.assertIsNone(resident.config.native_gguf_stages[0].magnitude_disk_context_tokens)
        with self.assertRaisesRegex(ValueError, "--allow-disk"):
            route.select_route(full=self.full, limit=minimum, disk_context_tokens=512)
        with self.assertRaisesRegex(ValueError, "paged stage"):
            replace(_binding(self.package), magnitude_disk_context_tokens=512)
        for tokens in (0, -1, True, 18.5, 2049):
            with self.subTest(tokens=tokens), self.assertRaisesRegex(ValueError, "context"):
                route.select_route(**options, limit=minimum, disk_context_tokens=tokens)
            with self.assertRaisesRegex(ValueError, "context"):
                replace(small.config.native_gguf_stages[0], magnitude_disk_context_tokens=tokens)
        with self.assertRaisesRegex(ValueError, "too short"):
            route.select_route(**options, limit=minimum, disk_context_tokens=17)
        self.assertEqual(self._disk_choice(context=18).report["disk"]["maxContextTokens"], 18)

    def test_short_context_bounds_all_four_histories_and_survives_rollback(self):
        choice = self._disk_choice(context=33)
        reserved = choice.report["disk"]["reservedHistoryBytes"]
        ids = torch.arange(33).remainder(32).unsqueeze(0)
        with (
            closing(LocalPipelineEngine(choice.config)) as engine,
            closing(build_native_gguf_stage_runner(_spec(self.package), _binding(self.package))) as reference,
        ):
            runner = engine._runner
            self.assertEqual(runner.executor_manifest.max_context_tokens, 33)
            self.assertEqual(engine.maximum_context, 33)
            self.assertEqual(runner.execution_snapshot()["reservedHistoryBytes"], reserved)
            self.assertEqual(runner._cos.shape[0], 33)
            for request in range(4):
                runner.begin(request)
                reference.begin(request)
                actual = runner.forward_ids(request, ids)
                expected = reference.forward_ids(request, ids)
                torch.testing.assert_close(actual, expected, rtol=0, atol=0)
                snapshot = runner.execution_snapshot()
                self.assertEqual(snapshot["historyBytes"], reserved * (request + 1) // 4)
                self.assertEqual(snapshot["historyBytes"] + snapshot["disk"]["cacheLimitBytes"], reserved)
            with self.assertRaisesRegex(ValueError, "context length"):
                runner.forward_ids(0, ids[:, :1])
            self.assertEqual(runner.sequence_length(0), 33)
            for stage in (runner, reference):
                stage.truncate(0, 30)
            new = torch.tensor([[7, 8, 9]])
            torch.testing.assert_close(runner.forward_ids(0, new), reference.forward_ids(0, new), rtol=0, atol=0)
            for request in range(4):
                runner.end(request)
            self.assertEqual(runner.execution_snapshot()["historyBytes"], 0)
            self.assertEqual(runner.execution_snapshot()["disk"]["cacheBytes"], 0)

    def test_context_overflow_rejects_whole_batch_before_queueing_or_reading(self):
        choice = self._disk_choice(context=35)
        ids = torch.arange(33).remainder(32).unsqueeze(0)
        at_limit = GenerationInput(1, ids, 2)
        too_long = GenerationInput(2, ids, 3)
        with closing(LocalPipelineEngine(choice.config)) as engine:
            with self.assertRaisesRegex(ValueError, "exceeds model context 35"):
                engine.submit([at_limit, too_long])
            self.assertFalse(engine.cancel(1))
            self.assertEqual(engine._runner.execution_snapshot()["disk"]["layerLoads"], 0)
            output, = engine.generate([at_limit])
            self.assertEqual(len(output.token_ids), 2)
            self.assertEqual(engine._runner.execution_snapshot()["activeRequests"], 0)

    def test_disk_requires_opt_in_minimum_memory_and_recheck_before_materialization(self):
        with patch("distributed_runtime.magnitude_disk.AuthenticatedGgufReader") as reader:
            choice = self._disk_choice()
            minimum = choice.report["disk"]["requiredBytes"]
            blocked = route.select_route(full=self.full, limit=minimum - 1, allow_disk=True)
            self.assertIsNone(blocked.config)
            self.assertEqual(blocked.report["reason"], "insufficient_disk_stage_memory")
            self.assertIsNone(route.select_route(full=self.full, limit=minimum).config)
            full = route.select_route(full=self.full, limit=self.layout.memory(route.FULL).required, allow_disk=True)
            self.assertEqual(full.report["route"], "single-stage")
            self.assertEqual(full.config.prefill_chunk_tokens, 3)
            self.assertIsNone(full.config.native_gguf_stages[0].magnitude_disk_prefix)
            with patch("distributed_runtime.magnitude_lfm2.available_host_memory_bytes", return_value=minimum - 1):
                with self.assertRaisesRegex(RuntimeError, "insufficient cpu memory"):
                    LocalPipelineEngine(choice.config)
            reader.assert_not_called()
        with self.assertRaisesRegex(ValueError, "without an external peer"):
            route.select_route(full=self.full, head=self.head, peer=self.peer, ready_file=self.ready,
                               limit=minimum, allow_disk=True)
        with self.assertRaisesRegex(ValueError, "full local"):
            route.select_route(head=self.head, limit=minimum, allow_disk=True)
        for value in (True, -1, 16, 1.5):
            with self.assertRaisesRegex(ValueError, "prefix"):
                replace(_binding(self.package), magnitude_memory_bytes=minimum, magnitude_disk_prefix=value)
        with self.assertRaisesRegex(ValueError, "budget"):
            replace(_binding(self.package), magnitude_disk_prefix=0)
        for package, device in ((self.package, "directml"), (self.tail, "cpu")):
            binding = replace(_binding(package), magnitude_memory_bytes=minimum, magnitude_disk_prefix=0)
            with self.assertRaisesRegex(ValueError, "complete CPU"):
                build_native_gguf_stage_runner(_spec(package), binding, device=device)

    def test_paged_prompt_bounds_passes_and_only_projects_the_last_chunk(self):
        choice = self._disk_choice(0)
        self.assertEqual(choice.report["disk"]["prefillChunkTokens"], 32)
        self.assertEqual(choice.config.prefill_chunk_tokens, 32)
        previous = replace(choice.config, prefill_chunk_tokens=3)
        cases = (
            (1, [1]), (6, [6]), (31, [31]), (32, [32]),
            (33, [32, 1]), (64, [32, 32]), (65, [32, 32, 1]),
        )
        with closing(LocalPipelineEngine(choice.config)) as engine, closing(LocalPipelineEngine(previous)) as old:
            for count, chunks in cases:
                with self.subTest(count=count):
                    request = GenerationInput(count, torch.arange(count).remainder(32).unsqueeze(0), 3)
                    expected, = old.generate([request])
                    runner = engine._runner
                    before = runner.execution_snapshot()["disk"]["layerLoads"]
                    with (
                        patch.object(runner, "forward_ids", wraps=runner.forward_ids) as leading,
                        patch.object(runner, "forward_ids_with_tokens", wraps=runner.forward_ids_with_tokens) as project,
                    ):
                        actual, = engine.generate([request])
                    self.assertEqual(actual.token_ids, expected.token_ids)
                    self.assertEqual([c.args[1].shape[1] for c in leading.call_args_list], chunks[:-1])
                    self.assertEqual([c.args[1].shape[1] for c in project.call_args_list], [chunks[-1], 1, 1])
                    disk = runner.execution_snapshot()["disk"]
                    self.assertEqual(disk["layerLoads"] - before, (len(chunks) + 2) * disk["streamedLayers"])
                    self.assertEqual(disk["layerEvictions"], disk["layerLoads"])
                    self.assertEqual(disk["cacheBytes"], 0)

    def test_cancelling_between_paged_chunks_releases_history_and_skips_projection(self):
        with closing(LocalPipelineEngine(self._disk_choice(2).config)) as engine:
            runner = engine._runner
            forward = runner.forward_ids

            def cancel_after_chunk(request_id, ids):
                result = forward(request_id, ids)
                self.assertEqual(ids.shape[1], 32)
                self.assertTrue(engine.cancel(request_id))
                return result

            with patch.object(runner, "forward_ids", cancel_after_chunk), \
                    patch.object(runner, "forward_ids_with_tokens") as project:
                request = GenerationInput(1, torch.ones((1, 65), dtype=torch.long), 2)
                with self.assertRaises(GenerationCancelledError):
                    engine.generate([request])
                project.assert_not_called()
            execution = runner.execution_snapshot()
            self.assertEqual(execution["activeRequests"], 0)
            self.assertEqual(execution["historyBytes"], 0)
            self.assertEqual(execution["disk"]["cacheBytes"], 0)
            self.assertEqual(execution["disk"]["layerLoads"], execution["disk"]["streamedLayers"])

    def _paged_runner(self, prefix):
        choice = self._disk_choice(prefix)
        runner = build_native_gguf_stage_runner(_spec(self.package), choice.config.native_gguf_stages[0], device="cpu")
        self.addCleanup(runner.close)
        return runner

    def test_disk_matches_resident_after_interleaving_and_rollback_and_evicts_each_layer(self):
        runner = self._paged_runner(4)
        reference = build_native_gguf_stage_runner(_spec(self.package), _binding(self.package), device="cpu")
        self.addCleanup(reference.close)
        for stage in (runner, reference):
            stage.begin(1)
            stage.begin(2)
        cases = [(1, 0, [1, 9, 4]), (2, 0, [5, 3]), (1, 3, [6]), (1, 1, [4, 8]), (2, 2, [7])]
        for request, position, ids in cases:
            for stage in (runner, reference):
                stage.truncate(request, position)
            expected, tokens = reference.forward_ids_with_tokens(request, torch.tensor([ids]), token_mode="all")
            actual, generated = runner.forward_ids_with_tokens(request, torch.tensor([ids]), token_mode="all")
            torch.testing.assert_close(actual, expected, rtol=0, atol=0)
            self.assertEqual(generated, tokens)
        runner.end(1)
        runner.end(2)
        execution = runner.execution_snapshot()
        self.assertEqual(execution["historyBytes"], 0)
        disk = execution["disk"]
        self.assertEqual(disk["residentLayers"], 4)
        self.assertEqual(disk["layerLoads"], 12 * len(cases))
        self.assertEqual(disk["layerEvictions"], disk["layerLoads"])
        self.assertEqual(disk["nextLayerPrefetches"], 11 * len(cases))
        self.assertLess(disk["peakRamWeightBytes"], execution["parameterBytes"])
        self.assertEqual(disk["residentWeightBytes"], execution["weight_bytes"])
        self.assertIsNone(disk["physicalDiskBytes"])
        self.assertEqual(disk["writes"], 0)
        doc = gguf.parse_gguf(self.package.root / gguf.NATIVE_GGUF_STAGE_WEIGHTS)
        streamed = sum(t.size_bytes for t in doc.tensors if t.name.startswith("blk.") and int(t.name.split(".")[1]) >= 4)
        self.assertEqual(disk["streamedBytes"], streamed)
        self.assertEqual(disk["cacheHitBytes"], streamed * (len(cases) - 1))
        self.assertEqual(disk["peakCacheBytes"], streamed)
        self.assertEqual(disk["cacheBytes"], 0)
        self.assertEqual(disk["cacheLimitBytes"], 0)
        self.assertTrue(all(not name.startswith("blk.4.") for name in runner._weights))

    def test_disk_lends_only_vacant_histories_and_reclaims_them_before_admission(self):
        runner = self._paged_runner(0)
        disk = runner._disk
        reserved = self.layout.memory(route.FULL).histories
        ids = torch.tensor([[1, 2]])
        runner.begin(1)
        expected = runner.forward_ids(1, ids)
        streamed = disk.read_bytes
        self.assertEqual(disk.cache_bytes, streamed)
        self.assertEqual(disk.cache_limit, reserved * 3 // 4)
        self.assertTrue(all(isinstance(raw, bytes) for raw in disk._cache.values()))
        for buffer in disk.buffers:
            buffer[:] = bytes(buffer.nbytes)
        with patch.object(disk.reader, "read_into", side_effect=AssertionError("unexpected reread")):
            runner.truncate(1, 0)
            torch.testing.assert_close(runner.forward_ids(1, ids), expected, rtol=0, atol=0)
        for request in (2, 3, 4):
            runner.begin(request)
            self.assertEqual(disk.cache_limit, reserved * (4 - request) // 4)
            self.assertLessEqual(disk.cache_bytes, disk.cache_limit)
            torch.testing.assert_close(runner.forward_ids(request, ids), expected, rtol=0, atol=0)
            self.assertEqual(runner.execution_snapshot()["historyBytes"] + disk.cache_limit, reserved)
        self.assertFalse(disk._cache)
        self.assertEqual(disk.read_bytes, 2 * streamed)
        with self.assertRaisesRegex(RuntimeError, "capacity"):
            runner.begin(5)
        runner.end(4)
        runner.truncate(1, 0)
        torch.testing.assert_close(runner.forward_ids(1, ids), expected, rtol=0, atol=0)
        self.assertEqual(disk.cache_bytes, streamed)
        self.assertEqual(disk.read_bytes, 3 * streamed)
        for request in (2, 3, 1):
            runner.end(request)
        self.assertFalse(disk._cache)
        runner.begin(5)
        runner.forward_ids(5, ids)
        self.assertEqual(disk.read_bytes, 4 * streamed)
        runner.close()
        self.assertEqual(disk.cache_bytes, 0)
        self.assertFalse(disk._cache)

    def test_disk_partial_cache_keeps_verified_whole_batches_and_reads_the_rest(self):
        runner = self._paged_runner(0)
        disk = runner._disk
        runner.begin(1)
        first = sum(t.size_bytes for t in disk.batches[0].tensors)
        disk.set_cache_limit(first)
        ids = torch.tensor([[1, 2]])
        expected = runner.forward_ids(1, ids)
        streamed = disk.read_bytes
        self.assertEqual(list(disk._cache), [0])
        runner.truncate(1, 0)
        torch.testing.assert_close(runner.forward_ids(1, ids), expected, rtol=0, atol=0)
        self.assertEqual(disk.cache_hit_bytes, first)
        self.assertEqual(disk.read_bytes, 2 * streamed - first)
        disk.set_cache_limit(first - 1)
        self.assertFalse(disk._cache)
        runner.forward_ids(1, ids)
        self.assertLess(disk.cache_bytes, first)
        self.assertEqual(disk.peak_cache_bytes, first)
        self.assertEqual(disk.read_bytes, 3 * streamed - first)

        # Replan a populated cache. Retain only still-selected copies.
        disk.set_cache_limit(streamed)
        runner.forward_ids(1, ids)
        self.assertEqual(disk.cache_bytes, streamed)
        disk.set_cache_limit(streamed - first)
        retained = disk.cache_bytes
        self.assertEqual(set(disk._cache), disk._cache_targets)
        self.assertLessEqual(retained, streamed - first)
        before = disk.read_bytes
        runner.truncate(1, 0)
        torch.testing.assert_close(runner.forward_ids(1, ids), expected, rtol=0, atol=0)
        self.assertEqual(disk.read_bytes - before, streamed - retained)

    def test_disk_checks_source_even_with_every_batch_cached(self):
        runner = self._paged_runner(0)
        runner.begin(1)
        runner.forward_ids(1, torch.tensor([[1, 2]]))
        disk = runner._disk
        self.assertEqual(len(disk._cache), len(disk.batches))
        path = self.package.root / gguf.NATIVE_GGUF_STAGE_WEIGHTS
        stat = path.stat()
        os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 5_000_000_000))
        with self.assertRaisesRegex(gguf.NativeGgufError, "changed"):
            runner.forward_ids(1, torch.tensor([[3]]))
        self.assertEqual(runner.sequence_length(1), 2)
        self.assertTrue(disk.closed)
        self.assertFalse(disk._cache)
        self.assertEqual(disk.cache_bytes, 0)

    def test_disk_overlaps_separate_slots_and_reuses_one_decoded_layer(self):
        runner = self._paged_runner(0)
        disk = runner._disk
        self.assertEqual(disk.slots, 2)
        self.assertLessEqual(sum(b.nbytes for b in disk.buffers), disk.plan.buffer_bytes)
        self.assertIsNot(disk.buffers[0].obj, disk.buffers[1].obj)
        self.assertEqual(disk.decoded.nbytes, max(
            sum(t.element_count * 4 for t in group) for group in disk.plan.streamed
        ))
        storage = disk.decoded.data_ptr()
        second_ready = threading.Event()
        read, expand = disk._read, disk._expand

        def observe_read(index):
            size = read(index)
            if index == 1:
                second_ready.set()
            return size

        def observe_expand(index, weights, offset):
            if index == 0:
                self.assertTrue(second_ready.wait(5))
            end = expand(index, weights, offset)
            for value in weights.values():
                self.assertEqual(value.untyped_storage().data_ptr(), storage)
            return end

        runner.begin(1)
        with patch.object(disk, "_read", observe_read), patch.object(disk, "_expand", observe_expand):
            runner.forward_ids(1, torch.tensor([[1, 2]]))
            runner.forward_ids(1, torch.tensor([[3]]))
        self.assertEqual(disk.loads, 32)
        self.assertEqual(disk.evictions, 32)
        runner.close()
        self.assertIsNone(disk.decoded)
        self.assertFalse(disk.buffers)

    def test_disk_one_large_tensor_uses_a_single_slot_and_rechecks_each_fill(self):
        runner = self._paged_runner(0)
        _, _, doc = route._inspect(self.full, route.FULL)
        first = runner._disk.plan.streamed[0][0]
        second = runner._disk.plan.streamed[1][0]
        plan = replace(runner._disk.plan, resident=(), streamed=((first,), (second,)),
                       buffer_bytes=max(first.size_bytes, second.size_bytes))
        disk = Lfm2DiskLayers(self.package, doc, plan, plan.required)
        self.addCleanup(disk.close)
        self.assertEqual(disk.slots, 1)
        self.assertEqual(disk.buffers[0].nbytes, plan.buffer_bytes)
        with self.assertRaisesRegex(ValueError, "writable"):
            disk.reader.read_into(first, memoryview(bytes(first.size_bytes)))
        with self.assertRaisesRegex(ValueError, "matching"):
            disk.reader.read_into(first, memoryview(bytearray(first.size_bytes - 1)))
        reference = []
        for descriptor in (first, second):
            raw = disk.reader.read(descriptor)
            reference.append(gguf.dequantize_gguf_tensor(descriptor, raw))

        def compare(index, hidden, weights):
            actual, = weights.values()
            torch.testing.assert_close(actual, reference[index], rtol=0, atol=0)
            return hidden

        disk.set_cache_limit(first.size_bytes)
        disk.run(torch.zeros(1), compare)
        self.assertEqual(disk.read_bytes, first.size_bytes + second.size_bytes)
        disk.run(torch.zeros(1), compare)
        self.assertEqual(disk.read_bytes, first.size_bytes + 2 * second.size_bytes)
        self.assertEqual(disk.cache_hit_bytes, first.size_bytes)

    def test_disk_rechecks_prefetched_bytes_even_with_restored_file_times(self):
        runner = self._paged_runner(0)
        runner.begin(0)
        runner.forward_ids(0, torch.tensor([[1, 2]]))
        self.assertGreater(runner._disk.cache_bytes, 0)
        runner.end(0)
        path = self.package.root / gguf.NATIVE_GGUF_STAGE_WEIGHTS
        layer = next(t for t in gguf.parse_gguf(path).tensors if t.name.startswith("blk.1."))
        stat = path.stat()
        with path.open("r+b") as stream:
            stream.seek(layer.data_offset)
            original = stream.read(1)
            stream.seek(layer.data_offset)
            stream.write(bytes([original[0] ^ 1]))
        os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
        runner.begin(1)
        with self.assertRaisesRegex(gguf.NativeGgufError, "changed"):
            runner.forward_ids(1, torch.tensor([[1, 2]]))
        self.assertEqual(runner.sequence_length(1), 0)
        self.assertTrue(runner._disk.closed)
        self.assertFalse(runner._weights)
        with self.assertRaisesRegex(RuntimeError, "closed"):
            runner.begin(2)

    def test_disk_failure_joins_the_pending_read_and_removes_temporary_weights(self):
        runner = self._paged_runner(0)
        runner.begin(1)
        with patch.object(runner, "_mix", side_effect=RuntimeError("interrupted")):
            with self.assertRaisesRegex(RuntimeError, "interrupted"):
                runner.forward_ids(1, torch.tensor([[1, 2]]))
        disk = runner.execution_snapshot()["disk"]
        self.assertEqual(disk["layerLoads"], 1)
        self.assertEqual(disk["layerEvictions"], 1)
        self.assertEqual(disk["nextLayerPrefetches"], 1)
        self.assertTrue(runner._disk.reader._stream.closed)
        self.assertFalse(runner._disk._cache)
        self.assertEqual(disk["cacheBytes"], 0)
        self.assertFalse(runner._disk.buffers)
        self.assertIsNone(runner._disk.decoded)
        runner.close()
        runner.close()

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
            self.assertEqual(result.config.prefill_chunk_tokens, 3)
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
                      {"route": "external-tail-fp16"}, {"prefillChunkTokens": 32},
                      {"verifiedGenerations": 3}, {"generatedTokens": 13},
                      {"observed": {**record["observed"], "requested_device": "directml"}}):
            with self.assertRaises(ValueError):
                route._median_ms({**record, **wrong}, self.package, cpu, self.layout.memory(route.FULL).weights)
        execution = record["observed"]["stages"][0]["execution"]
        execution["disk"] = {}
        with self.assertRaisesRegex(ValueError, "timing"):
            route._median_ms(record, self.package, cpu, self.layout.memory(route.FULL).weights)
        del execution["disk"]
        for bad in (float("nan"), 0, -1, 50):
            record["samples"][0]["totalMs"] = bad
            with self.assertRaises(ValueError):
                route._median_ms(record, self.package, cpu, self.layout.memory(route.FULL).weights)
        with self.assertRaisesRegex(ValueError, "allowed local device"):
            route.select_route(full=self.full, limit=2 << 30, timings=timings)

    def test_receipts_bind_to_the_paired_root_and_model(self):
        from distributed_runtime.magnitude_chat import paired_tails

        directory = self.root / "paired"
        directory.mkdir()
        def discover():
            return paired_tails(directory, self.peer.root, self.peer.package_id)

        (directory / "broken.ready.json").write_text("{")
        for i, changes in enumerate(({"root": "10.1.2.3"}, {"packageId": "b" * 64},
                                     {"host": "1.2.3.4"}, {"port": True})):
            fields = {**self.peer.fields(), **changes}
            (directory / f"{i}.ready.json").write_text(json.dumps({"peer": fields}))
        self.assertEqual(discover(), [])
        record = directory / "trusted.ready.json"
        record.write_text(json.dumps({"peer": self.peer.fields()}))
        self.assertEqual(discover(), [(self.peer, record)])
        record.unlink()
        self.assertEqual(discover(), [])

    def test_chat_recovers_on_a_second_paired_tail_without_reusing_a_receipt(self):
        from distributed_runtime.magnitude_chat import ReadyTails
        from distributed_runtime.recovery import RecoveringPipelineEngine

        standby = replace(self.peer, port=_reserve_ports(1)[0])
        endpoints = [(self.peer, self.ready), (standby, self.root / "standby")]
        errors, listeners = [], []

        def listen(peer, path):
            try:
                route.serve_tail(str(self.tail.root), peer, "cpu", self.cap, path)
            except Exception as exc:
                errors.append(exc)

        with patch("distributed_runtime.magnitude_chat.SOURCE", "test"), patch.object(route, "READY_SECONDS", 30):
            for peer, path in endpoints:
                listener = threading.Thread(target=listen, args=(peer, path), daemon=True)
                listener.start()
                listeners.append(listener)
            deadline = time.monotonic() + 10
            while not all(path.exists() and path.stat().st_size for _, path in endpoints) and time.monotonic() < deadline:
                time.sleep(0.02)
            self.assertEqual(errors, [])
            factory = ReadyTails(self.head, self.cap, [(self.peer, self.root / "absent"), *endpoints])
            first = factory()
            request = GenerationInput(1, torch.tensor([[1, 9, 3, 14]]), 4)
            with RecoveringPipelineEngine(factory, initial_engine=first) as engine:
                expected, = engine.generate([request])
                first.close()
                actual, = engine.generate([replace(request, client_id=2)])
                self.assertEqual(actual.token_ids, expected.token_ids)
                self.assertEqual(len(factory.used), 2)
                with self.assertRaisesRegex(RuntimeError, "no compatible"):
                    factory()
            for listener in listeners:
                listener.join(5)
                self.assertFalse(listener.is_alive())
            self.assertEqual(errors, [])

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
            self.assertEqual(choice.config.prefill_chunk_tokens, 3)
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
