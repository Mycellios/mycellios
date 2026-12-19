"""Bounded CPU paging of complete, authenticated dense LFM2 GGUF stages."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from time import perf_counter_ns
from typing import Callable

import torch

from .native_gguf import GgufDocument, GgufTensor, NativeGgufError, NativeGgufStagePackage, dequantize_gguf_tensor
from .native_gguf_disk_tiering import AuthenticatedGgufReader


def _decoded(tensors: tuple[GgufTensor, ...]) -> int:
    return sum(t.element_count * 4 for t in tensors)


@dataclass(frozen=True)
class Lfm2DiskPlan:
    resident: tuple[GgufTensor, ...]
    streamed: tuple[tuple[GgufTensor, ...], ...]
    prefix: int
    required: int
    buffer_bytes: int

    @classmethod
    def build(
        cls, parsed: GgufDocument, *, reserve: int, available: int, prefix: int | None = None,
    ) -> Lfm2DiskPlan:
        """Pin the longest fitting prefix, or recheck the exact prefix chosen at admission."""
        fixed = tuple(t for t in parsed.tensors if not t.name.startswith("blk."))
        layers = tuple(tuple(t for t in parsed.tensors if t.name.startswith(f"blk.{i}.")) for i in range(16))
        if not all(layers) or len(fixed) + sum(map(len, layers)) != len(parsed.tensors):
            raise NativeGgufError("LFM2 disk mode requires the complete 16-layer model")
        if prefix is not None and (type(prefix) is not int or not 0 <= prefix < len(layers)):
            raise ValueError("invalid LFM2 resident prefix")
        decoded = tuple(map(_decoded, layers))
        encoded = tuple(sum(t.size_bytes for t in group) for group in layers)
        # While computing one decoded layer we may hold the next layer's raw bytes.
        # Decoder scratch, histories and runtime workspace are accounted for in reserve.
        candidates = range(len(layers) - 1, -1, -1) if prefix is None else (prefix,)
        for count in candidates:
            buffer = max(encoded[count:])
            required = reserve + _decoded(fixed) + sum(decoded[:count]) + max(decoded[count:]) + buffer
            if required <= available or count == 0 or prefix is not None:
                resident = fixed + tuple(t for group in layers[:count] for t in group)
                return cls(resident, layers[count:], count, required, buffer)
        raise AssertionError("missing LFM2 disk plan")


class Lfm2DiskLayers:
    """One ordered reader, one compressed buffer, one temporary decoded layer.

    Called under the stage lock. The worker never executes Torch or touches
    request state. Only immutable, digest-checked bytes cross the thread boundary.
    """

    def __init__(self, package: NativeGgufStagePackage, parsed: GgufDocument, plan: Lfm2DiskPlan, available: int):
        if plan.required > available:
            raise RuntimeError("insufficient cpu memory for disk-backed LFM2 stage")
        self.plan = plan
        self.reader = AuthenticatedGgufReader(package, parsed, available)
        self.loads = self.evictions = self.prefetches = 0
        self.read_bytes = self.wait_ns = self.decode_ns = 0
        self.closed = False
        try:
            self.resident = {t.name: dequantize_gguf_tensor(t, self.reader.read(t)) for t in plan.resident}
            self.resident_bytes = sum(t.nbytes for t in self.resident.values())
            self.peak_weights = self.resident_bytes
            self.worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="lfm2-read")
        except BaseException:
            self.reader.close()
            raise

    def close(self) -> None:
        if not self.closed:
            self.closed = True
            self.worker.shutdown(wait=True, cancel_futures=True)
            self.reader.close()
            self.resident.clear()

    def _read(self, group: tuple[GgufTensor, ...]) -> tuple[bytes, ...]:
        return tuple(self.reader.read(t) for t in group)

    def run(
        self, hidden: torch.Tensor, block: Callable[[int, torch.Tensor, dict[str, torch.Tensor]], torch.Tensor],
    ) -> torch.Tensor:
        if self.closed:
            raise RuntimeError("closed LFM2 disk reader")
        try:
            groups = self.plan.streamed
            pending = self.worker.submit(self._read, groups[0])
            for index in range(self.plan.prefix):
                hidden = block(index, hidden, self.resident)
            for offset, group in enumerate(groups):
                start = perf_counter_ns()
                raw = pending.result()
                self.wait_ns += perf_counter_ns() - start
                self.read_bytes += sum(map(len, raw))
                start = perf_counter_ns()
                weights = {t.name: dequantize_gguf_tensor(t, data) for t, data in zip(group, raw, strict=True)}
                self.decode_ns += perf_counter_ns() - start
                # A Future retains its result. Release both before starting the next read.
                del pending, raw
                self.loads += 1
                try:
                    live = self.resident_bytes + sum(t.nbytes for t in weights.values())
                    self.peak_weights = max(self.peak_weights, live)
                    if offset + 1 < len(groups):
                        pending = self.worker.submit(self._read, groups[offset + 1])
                        self.prefetches += 1
                    hidden = block(self.plan.prefix + offset, hidden, weights)
                finally:
                    weights.clear()
                    self.evictions += 1
            return hidden
        except BaseException:
            self.close()
            raise

    def snapshot(self) -> dict:
        return {
            "residentLayers": self.plan.prefix, "streamedLayers": len(self.plan.streamed),
            "residentWeightBytes": self.resident_bytes, "peakRamWeightBytes": self.peak_weights,
            "compressedBufferLimitBytes": self.plan.buffer_bytes,
            "layerLoads": self.loads, "layerEvictions": self.evictions, "nextLayerPrefetches": self.prefetches,
            "streamedBytes": self.read_bytes, "readWaitNs": self.wait_ns, "decodeNs": self.decode_ns,
            "fileBytesAuthenticated": self.reader.file_bytes_authenticated,
            "physicalDiskBytes": None, "osPageCacheHits": None, "writes": 0,
        }
