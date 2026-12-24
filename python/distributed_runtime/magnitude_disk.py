"""Bounded CPU paging of complete, authenticated dense LFM2 GGUF stages."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import math
import sys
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


@dataclass(frozen=True)
class _Batch:
    layer: int
    tensors: tuple[GgufTensor, ...]

    def ranges(self, buffer: memoryview):
        offset = 0
        for tensor in self.tensors:
            end = offset + tensor.size_bytes
            yield tensor, buffer[offset:end]
            offset = end


def _schedule(plan: Lfm2DiskPlan) -> tuple[tuple[_Batch, ...], int]:
    """Alternate two slots within the original one-layer encoded budget.

    Keep each authenticated tensor whole. If a tensor needs more than half
    the budget, serialize read and conversion with one full-size slot.
    """
    largest = max(t.size_bytes for group in plan.streamed for t in group)
    slots = 2 if largest <= plan.buffer_bytes // 2 else 1
    capacity = plan.buffer_bytes // slots
    batches = []
    for layer, group in enumerate(plan.streamed, plan.prefix):
        current = []
        used = 0
        for tensor in group:
            if used + tensor.size_bytes > capacity:
                batches.append(_Batch(layer, tuple(current)))
                current = []
                used = 0
            current.append(tensor)
            used += tensor.size_bytes
        batches.append(_Batch(layer, tuple(current)))
    return tuple(batches), slots


def _cache_batches(batches: tuple[_Batch, ...], slots: int, limit: int) -> set[int]:
    """Prefer reads that can overlap the preceding layer's CPU work."""
    if not limit:
        return set()
    sizes = [sum(t.size_bytes for t in batch.tensors) for batch in batches]
    remaining = limit
    greedy = set()
    for i, size in enumerate(sizes):
        if size <= remaining:
            greedy.add(i)
            remaining -= size
    if slots == 1 or len(greedy) == len(batches):
        return greedy

    # A mid-layer miss can only overlap conversion of the previous batch.
    # Keep these batches together if possible. The first batch of each
    # layer has a longer prefetch window, including the preceding block.
    first = [i for i, batch in enumerate(batches) if not i or batches[i - 1].layer != batch.layer]
    interior = set(range(len(batches))).difference(first)
    spare = limit - sum(sizes[i] for i in interior)
    if spare < 0:
        return greedy

    # At most 16 layer starts, with repeated sizes for the two block types.
    # Keep one selection per reachable total. Never trade more file traffic
    # for overlap when packing whole verified batches.
    choices: dict[int, tuple[int, ...]] = {0: ()}
    for i in first:
        for used, picks in tuple(choices.items()):
            total = used + sizes[i]
            if total <= spare:
                choices.setdefault(total, picks + (i,))
    best = max(choices)
    return interior.union(choices[best]) if spare - best <= remaining else greedy


def _decode_into(tensor: GgufTensor, raw: memoryview, out: torch.Tensor) -> None:
    """Expand one verified GGUF range into a contiguous CPU FP32 slice."""
    count = tensor.element_count
    if raw.nbytes != tensor.size_bytes or out.numel() != count:
        raise NativeGgufError("invalid LFM2 tensor or output size")
    if sys.byteorder == "little" and tensor.ggml_type == 8:  # Q8_0
        if count % 32 or raw.nbytes != count // 32 * 34:
            raise NativeGgufError("invalid LFM2 Q8_0 block size")
        blocks = torch.frombuffer(raw, dtype=torch.int8).view(-1, 34)
        # Widen one scale per block once. aminmax propagates NaNs and
        # catches infinities of either sign before the first output write.
        scales = blocks[:, :2].view(torch.float16).float()
        low, high = torch.aminmax(scales)
        if not math.isfinite(low.item()) or not math.isfinite(high.item()):
            raise NativeGgufError("quantized GGUF tensor contains non-finite scales")
        # Widen the signed bytes directly in the destination. The scale is
        # broadcast per 32 values and multiplication stays in FP32.
        rows = out.view(-1, 32)
        rows.copy_(blocks[:, 2:])
        rows.mul_(scales)
    elif sys.byteorder == "little" and tensor.ggml_type == 0:
        if raw.nbytes != count * 4:
            raise NativeGgufError("invalid LFM2 FP32 tensor size")
        out.copy_(torch.frombuffer(raw, dtype=torch.float32))
    else:
        out.copy_(dequantize_gguf_tensor(tensor, bytes(raw)).view(-1))


class Lfm2DiskLayers:
    """One ordered reader and one reusable FP32 layer under the stage lock.

    The reader owns only its active encoded slot. Conversion waits for its
    digest checks and finishes before the slot can be reused. CPU execution
    consumes the entire decoded layer before its first slice is overwritten.
    """

    def __init__(self, package: NativeGgufStagePackage, parsed: GgufDocument, plan: Lfm2DiskPlan, available: int):
        if plan.required > available:
            raise RuntimeError("insufficient cpu memory for disk-backed LFM2 stage")
        self.plan = plan
        self.batches, self.slots = _schedule(plan)
        self.reader = AuthenticatedGgufReader(package, parsed, available)
        self.loads = self.evictions = self.prefetches = 0
        self.read_bytes = self.wait_ns = self.decode_ns = 0
        self._cache: dict[int, bytes] = {}
        self._cache_targets: set[int] = set()
        self.cache_limit = self.cache_bytes = self.peak_cache_bytes = self.cache_hit_bytes = 0
        self.closed = False
        try:
            self.resident = {t.name: dequantize_gguf_tensor(t, self.reader.read(t)) for t in plan.resident}
            self.resident_bytes = sum(t.nbytes for t in self.resident.values())
            self.buffer_bytes = max(map(_decoded, plan.streamed))
            self.decoded = torch.empty(self.buffer_bytes // 4, dtype=torch.float32, device="cpu")
            self.buffers = [memoryview(bytearray(plan.buffer_bytes // self.slots)) for _ in range(self.slots)]
            self.worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="lfm2-read")
        except BaseException:
            self.reader.close()
            raise

    def set_cache_limit(self, limit: int) -> None:
        """Called only between passes, with the reader idle and stage locked."""
        if limit == self.cache_limit:
            return
        targets = _cache_batches(self.batches, self.slots, limit)
        for index in self._cache.keys() - targets:
            self.cache_bytes -= len(self._cache.pop(index))
        self._cache_targets = targets
        self.cache_limit = limit

    def close(self) -> None:
        if not self.closed:
            self.closed = True
            self.worker.shutdown(wait=True, cancel_futures=True)
            self.reader.close()
            self.resident.clear()
            self.set_cache_limit(0)
            self.buffers.clear()
            self.decoded = None

    def _read(self, index: int) -> int:
        buffer = self.buffers[index % self.slots]
        cached = self._cache.get(index)
        if cached is not None:
            # Only the reusable slot is ever exposed to torch.frombuffer.
            buffer[:len(cached)] = cached
            self.cache_hit_bytes += len(cached)
            return 0
        size = 0
        for tensor, raw in self.batches[index].ranges(buffer):
            self.reader.read_into(tensor, raw)
            size += raw.nbytes
        # Publish an immutable copy only after every range passed verification.
        if index in self._cache_targets and size <= self.cache_limit - self.cache_bytes:
            self._cache[index] = bytes(buffer[:size])
            self.cache_bytes += size
            self.peak_cache_bytes = max(self.peak_cache_bytes, self.cache_bytes)
        return size

    def _expand(self, index: int, weights: dict[str, torch.Tensor], offset: int) -> int:
        buffer = self.buffers[index % self.slots]
        for tensor, raw in self.batches[index].ranges(buffer):
            end = offset + tensor.element_count
            target = self.decoded[offset:end]
            _decode_into(tensor, raw, target)
            weights[tensor.name] = target.view(tensor.torch_shape)
            offset = end
        return offset

    def run(
        self, hidden: torch.Tensor, block: Callable[[int, torch.Tensor, dict[str, torch.Tensor]], torch.Tensor],
    ) -> torch.Tensor:
        if self.closed:
            raise RuntimeError("closed LFM2 disk reader")
        weights = {}
        try:
            if self._cache:
                self.reader.check_cached_source()
            pending = self.worker.submit(self._read, 0)
            for index in range(self.plan.prefix):
                hidden = block(index, hidden, self.resident)
            offset = 0
            for index, batch in enumerate(self.batches):
                start = perf_counter_ns()
                self.read_bytes += pending.result()
                self.wait_ns += perf_counter_ns() - start
                more = index + 1 < len(self.batches)
                if more and self.slots == 2:
                    pending = self.worker.submit(self._read, index + 1)
                start = perf_counter_ns()
                offset = self._expand(index, weights, offset)
                self.decode_ns += perf_counter_ns() - start
                if more and self.slots == 1:
                    pending = self.worker.submit(self._read, index + 1)
                if more and self.batches[index + 1].layer == batch.layer:
                    continue
                self.loads += 1
                self.prefetches += int(more)
                try:
                    hidden = block(batch.layer, hidden, weights)
                finally:
                    weights.clear()
                    offset = 0
                    self.evictions += 1
            return hidden
        except BaseException:
            weights.clear()
            self.close()
            raise

    def snapshot(self) -> dict:
        return {
            "residentLayers": self.plan.prefix, "streamedLayers": len(self.plan.streamed),
            "residentWeightBytes": self.resident_bytes, "peakRamWeightBytes": self.resident_bytes + self.buffer_bytes,
            "compressedBufferLimitBytes": self.plan.buffer_bytes, "encodedSlots": self.slots,
            "decodedBufferBytes": self.buffer_bytes, "batchesPerPass": len(self.batches),
            "layerLoads": self.loads, "layerEvictions": self.evictions, "nextLayerPrefetches": self.prefetches,
            "streamedBytes": self.read_bytes, "readWaitNs": self.wait_ns, "decodeNs": self.decode_ns,
            "cacheLimitBytes": self.cache_limit, "cacheBytes": self.cache_bytes,
            "peakCacheBytes": self.peak_cache_bytes, "cacheHitBytes": self.cache_hit_bytes,
            "fileBytesAuthenticated": self.reader.file_bytes_authenticated,
            "physicalDiskBytes": None, "osPageCacheHits": None, "writes": 0,
        }
