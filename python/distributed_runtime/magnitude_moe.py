"""Opt-in local LFM2 MoE trial. No worker enrollment, automatic routing or billing."""

from __future__ import annotations

import argparse
from collections import OrderedDict
from dataclasses import dataclass, replace
import hashlib
import io
import json
from pathlib import Path
from time import perf_counter

import torch
import torch.nn.functional as F

from .dense_tiering import available_host_memory_bytes
from .device import resolve_torch_execution_device
from .magnitude_disk import _decode_into
from .magnitude_lfm2 import Lfm2Layout, Lfm2Mixer, _Sequence, _norm, context_limit
from .magnitude_trial import PROMPT
from .native_gguf import GgufDocument, GgufTensor, NativeGgufError, parse_gguf_header
from .native_gguf_disk_tiering import AuthenticatedGgufReader


# LiquidAI/LFM2-8B-A1B-GGUF at 145e98524a2ed11d35a45e0080febcee063749b6.
@dataclass(frozen=True)
class _Pin:
    stage_gguf_sha256: str = "3c16f68b363abb19ce4a210e1c6814703f703a3449ca66e79132c89a506a6f20"


FILE_BYTES = 8_868_428_480
HEADER_BYTES = 2_393_024
HEADER_SHA256 = "0c38e2ef9c033d2ee93651c6b29a99ef9c2ce20834b8c16b6e6cdd800b2d9b2c"
EXPERTS = 32
TOP_K = 4
DENSE_LAYERS = 2
LAYERS = 24
EXPERT_WIDTH = 1792
KIND = ("gate", "up", "down")
LAYOUT = Lfm2Layout(2048, 32, tuple(8 if i in (2, 6, 10, 14, 18, 21) else 0 for i in range(LAYERS)),
                    3, 7168, 65536)
MIB = 1 << 20


def inspect_model(path: Path) -> GgufDocument:
    """Pin the exact header before trusting any dimensions or offsets."""
    if not path.is_file() or path.stat().st_size != FILE_BYTES:
        raise NativeGgufError("expected the pinned LFM2-8B-A1B Q8_0 file")
    with path.open("rb") as stream:
        header = stream.read(HEADER_BYTES)
    if hashlib.sha256(header).hexdigest() != HEADER_SHA256:
        raise NativeGgufError("unexpected LFM2 MoE header")
    version, meta, tensors, alignment, start = parse_gguf_header(io.BytesIO(header), FILE_BYTES)
    if start != HEADER_BYTES:
        raise NativeGgufError("unexpected LFM2 MoE offsets")
    return GgufDocument(path, version, meta, tensors, alignment, start, _Pin().stage_gguf_sha256)


def split_experts(tensor: GgufTensor) -> tuple[GgufTensor, ...]:
    """GGUF stores each expert as one contiguous Q8_0 matrix on the outer axis."""
    if (tensor.ggml_type != 8 or len(tensor.dimensions) != 3 or tensor.torch_shape[0] != EXPERTS
            or tensor.dimensions[0] % 32 or tensor.size_bytes != tensor.element_count // 32 * 34):
        raise NativeGgufError("invalid LFM2 expert bank")
    size = tensor.size_bytes // EXPERTS
    return tuple(replace(tensor, name=f"{tensor.name}:{index}", dimensions=tensor.dimensions[:-1],
                         relative_offset=tensor.relative_offset + index * size,
                         data_offset=tensor.data_offset + index * size, size_bytes=size)
                 for index in range(EXPERTS))


@dataclass(frozen=True)
class ExpertPlan:
    document: GgufDocument
    fixed: tuple[GgufTensor, ...]
    experts: dict[tuple[int, int], tuple[GgufTensor, ...]]
    resident_bytes: int
    cache_slots: int
    expert_bytes: int
    required_bytes: int

    @classmethod
    def build(cls, doc: GgufDocument, budget: int, cache_bytes: int, context: int,
              *, worker_only: bool = False) -> ExpertPlan:
        context_limit(context)
        if type(budget) is not int or budget <= 0 or type(cache_bytes) is not int or cache_bytes < 0:
            raise ValueError("expected a positive memory budget and a nonnegative cache allowance")
        expected = LAYOUT.shapes(range(LAYERS))
        by_name = {t.name: t for t in doc.tensors}
        experts = {}
        d = LAYOUT.hidden_size
        for layer in range(DENSE_LAYERS, LAYERS):
            prefix = f"blk.{layer}."
            expected[prefix + "ffn_gate_inp.weight"] = (EXPERTS, d)
            expected[prefix + "exp_probs_b.bias"] = (EXPERTS,)
            slices = []
            for kind in KIND:
                del expected[prefix + f"ffn_{kind}.weight"]
                name = prefix + f"ffn_{kind}_exps.weight"
                tensor = by_name.pop(name, None)
                shape = (d, EXPERT_WIDTH) if kind == "down" else (EXPERT_WIDTH, d)
                if tensor is None or tensor.torch_shape != (EXPERTS, *shape):
                    raise NativeGgufError(f"invalid expert tensor {name}")
                slices.append(split_experts(tensor))
            for index, group in enumerate(zip(*slices, strict=True)):
                experts[layer, index] = group
        if {name: t.torch_shape for name, t in by_name.items()} != expected:
            raise NativeGgufError("invalid LFM2 MoE fixed weights")
        fixed = tuple(by_name.values())
        ranges = tuple(t for group in experts.values() for t in group)
        resident = sum(t.element_count * 4 for t in fixed)
        expert_bytes = sum(t.size_bytes for t in experts[DENSE_LAYERS, 0])
        slots = min(len(experts), cache_bytes // expert_bytes)
        # One sequence, one reusable FP32 expert, one incoming encoded expert.
        # The fixed allowance covers the largest encoded embedding, Q8_0 scales,
        # attention workspace and the bounded 32-row prefill.
        history = sum((2 * kv * LAYOUT.dim * context if kv else (context + LAYOUT.width - 1) * d)
                      for kv in LAYOUT.kv_heads) * 4
        # Workers authenticate every range but never load root weights or KV state.
        # Keep the full decode workspace and the transient encoded cache miss.
        if worker_only:
            resident = history = 0
        scratch = 3 * EXPERT_WIDTH * d * 4 + expert_bytes
        required = resident + history + scratch + slots * expert_bytes + 512 * MIB
        if required > min(budget, available_host_memory_bytes() or 0):
            raise RuntimeError(f"insufficient CPU budget for LFM2 MoE: need {required} bytes")
        return cls(replace(doc, tensors=fixed + ranges), () if worker_only else fixed,
                   experts, resident, slots, expert_bytes, required)


class ExpertPager:
    """Single-owner encoded LRU. Decode one selected expert at a time."""

    def __init__(self, plan: ExpertPlan, reader: AuthenticatedGgufReader) -> None:
        self.plan = plan
        self.reader = reader
        self.cache: OrderedDict[tuple[int, int], tuple[bytearray, ...]] = OrderedDict()
        sample = next(iter(plan.experts.values()))
        self.buffers = tuple(torch.empty(t.torch_shape, dtype=torch.float32) for t in sample)
        self.loads = self.hits = self.evictions = self.peak = 0

    def load(self, layer: int, index: int) -> tuple[torch.Tensor, ...]:
        key = layer, index
        group = self.plan.experts[key]
        encoded = self.cache.get(key)
        if encoded is None:
            encoded = tuple(bytearray(t.size_bytes) for t in group)
            for tensor, raw in zip(group, encoded, strict=True):
                self.reader.read_into(tensor, memoryview(raw))
            self.loads += 1
            if self.plan.cache_slots:
                if len(self.cache) == self.plan.cache_slots:
                    self.cache.popitem(last=False)
                    self.evictions += 1
                self.cache[key] = encoded
                self.peak = max(self.peak, len(self.cache))
        else:
            self.reader.check_cached_source()
            self.cache.move_to_end(key)
            self.hits += 1
        for tensor, raw, out in zip(group, encoded, self.buffers, strict=True):
            _decode_into(tensor, memoryview(raw), out.view(-1))
        return self.buffers

    def snapshot(self) -> dict[str, int]:
        size = self.plan.expert_bytes
        return {"expertLoads": self.loads, "expertCacheHits": self.hits, "evictions": self.evictions,
                "expertFileBytes": size * self.loads, "expertCacheBytesServed": size * self.hits,
                "peakEncodedCacheBytes": size * self.peak, "cacheSlots": self.plan.cache_slots}


def route_experts(logits: torch.Tensor, bias: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
    # Bias selects the experts, but must never scale their contribution.
    scores = logits.sigmoid()
    if not torch.isfinite(scores).all():
        raise ValueError("invalid LFM2 routing probabilities")
    indices = (scores + bias).topk(TOP_K, dim=-1).indices
    selected = scores.gather(-1, indices)
    return indices, selected / (selected.sum(-1, keepdim=True) + 1e-6)


def expert_projection(rows, matrices):
    gate, up, down = matrices
    return F.linear(F.silu(F.linear(rows, gate)) * F.linear(rows, up), down)


def sparse_ffn(rows: torch.Tensor, layer: int, weights: dict[str, torch.Tensor], pager: ExpertPager,
               peer=None) -> torch.Tensor:
    prefix = f"blk.{layer}."
    x = rows.view(-1, rows.shape[-1])
    indices, scales = route_experts(F.linear(x, weights[prefix + "ffn_gate_inp.weight"]),
                                   weights[prefix + "exp_probs_b.bias"])
    out = torch.zeros_like(x)
    # Start the private exchange before decoding local weights. Preserve the
    # original expert order for FP32 reduction regardless of which side finishes first.
    pending = peer.submit(layer, x, indices) if peer is not None else None
    groups = {}
    # Group the prefill by expert. Only an expert selected by a row is read.
    for expert in indices.unique(sorted=True).tolist():
        tokens, ranks = torch.where(indices == expert)
        local = peer is None or expert % 2 == 0
        projection = expert_projection(x[tokens], pager.load(layer, expert)) if local else None
        groups[expert] = tokens, ranks, projection
    remote = pending() if pending is not None else {}
    for expert, (tokens, ranks, projection) in groups.items():
        value = remote[expert] if projection is None else projection
        out.index_add_(0, tokens, value * scales[tokens, ranks, None])
    return out.view_as(rows)


def _fixed_weights(plan: ExpertPlan, reader: AuthenticatedGgufReader) -> dict[str, torch.Tensor]:
    weights = {}
    for t in plan.fixed:
        data = memoryview(bytearray(t.size_bytes))
        reader.read_into(t, data)
        out = torch.empty(t.element_count, dtype=torch.float32)
        _decode_into(t, data, out)
        weights[t.name] = out.view(t.torch_shape)
        del data
    return weights


class _LocalMoe(Lfm2Mixer):
    """One local, synchronous generation with incremental KV and convolution state."""

    def __init__(self, plan: ExpertPlan, reader: AuthenticatedGgufReader, context: int, peer=None):
        super().__init__(LAYOUT, resolve_torch_execution_device("cpu"), context, 1e-5, 1_000_000.0)
        self.weights = _fixed_weights(plan, reader)
        self.pager = ExpertPager(plan, reader)
        self.peer = peer
        self.state = _Sequence()

    def step(self, ids: tuple[int, ...]) -> int:
        if not 1 <= len(ids) <= 32 or self.state.position + len(ids) > self.max_context:
            raise ValueError("invalid LFM2 MoE chunk")
        self.pager.reader.check_cached_source()
        w = self.weights
        x = F.embedding(torch.tensor([ids]), w["token_embd.weight"])
        for layer in range(LAYERS):
            p = f"blk.{layer}."
            x = x + self._mix(self.state, layer, _norm(x, w[p + "attn_norm.weight"], self.eps), w)
            h = _norm(x, w[p + "ffn_norm.weight"], self.eps)
            if layer < DENSE_LAYERS:
                gate = F.silu(F.linear(h, w[p + "ffn_gate.weight"]))
                x = x + F.linear(gate * F.linear(h, w[p + "ffn_up.weight"]), w[p + "ffn_down.weight"])
            else:
                x = x + sparse_ffn(h, layer, w, self.pager, self.peer)
        self.state.position += len(ids)
        final = _norm(x[0, -1:], w["token_embd_norm.weight"], self.eps)
        return int(F.linear(final, w["token_embd.weight"]).argmax().item())


@torch.inference_mode()
def generate(path: Path, prompt: tuple[int, ...], count: int, *, budget: int, cache_bytes: int,
             context: int = 2048, peer=None) -> dict:
    """Run a single pinned model from disk. The byte counters are not physical SSD traffic."""
    if (not prompt or type(count) is not int or count < 1 or len(prompt) + count > context_limit(context)
            or any(type(token) is not int or not 0 <= token < LAYOUT.vocabulary for token in prompt)):
        raise ValueError("invalid LFM2 MoE prompt or output length")
    started = perf_counter()
    plan = ExpertPlan.build(inspect_model(path), budget, cache_bytes, context)
    reader = AuthenticatedGgufReader(_Pin(), plan.document, plan.required_bytes)
    try:
        if plan.required_bytes > min(budget, available_host_memory_bytes() or 0):
            raise RuntimeError("insufficient CPU memory after LFM2 MoE authentication")
        runner = _LocalMoe(plan, reader, context, peer)
        ready = perf_counter()
        for offset in range(0, len(prompt), 32):
            token = runner.step(prompt[offset:offset + 32])
        output = [token]
        first = perf_counter()
        prefill = runner.pager.snapshot()
        for _ in range(count - 1):
            output.append(runner.step((output[-1],)))
        ended = perf_counter()
        reader.check_cached_source()
        return {
            "model": "LiquidAI/LFM2-8B-A1B-Q8_0",
            "route": "paired-experts" if peer is not None else "local-cpu-disk-moe",
            "contextTokens": context, "tokens": output, "promptTokens": len(prompt),
            "requiredBytes": plan.required_bytes, "fixedFp32Bytes": plan.resident_bytes,
            "startupVerifiedFileBytes": reader.file_bytes_authenticated,
            "fixedFileBytes": sum(t.size_bytes for t in plan.fixed),
            "expertBytes": plan.expert_bytes, "expertsPerToken": TOP_K, "expertsPerLayer": EXPERTS,
            "sparseLayers": LAYERS - DENSE_LAYERS, "prefill": prefill, "total": runner.pager.snapshot(),
            "loadSeconds": ready - started, "prefillSeconds": first - ready,
            "decodeSeconds": ended - first,
        }
    finally:
        reader.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gguf", type=Path, required=True)
    parser.add_argument("--budget-mib", type=int, required=True)
    parser.add_argument("--cache-mib", type=int, default=0)
    parser.add_argument("--context", type=int, default=2048)
    parser.add_argument("--tokens", type=int, default=4)
    parser.add_argument("--prompt-ids", type=int, nargs="+", default=PROMPT)
    parser.add_argument("--threads", type=int, default=2)
    args = parser.parse_args()
    if not 1 <= args.threads <= 4:
        parser.error("use 1 to 4 CPU threads")
    torch.set_num_threads(args.threads)
    result = generate(args.gguf, tuple(args.prompt_ids), args.tokens, context=args.context,
                      budget=args.budget_mib * MIB, cache_bytes=args.cache_mib * MIB)
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
