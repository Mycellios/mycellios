"""Dense stages adapted from Magnitude's Apache-2.0 LFM2 evaluation reference.

Upstream magnitudedev/magnitude ca83dcb417400760213a2e739b043d02974dbfea,
inference/evaluation/references/src/magnitude_references/families/lfm2.py.
Modified for authenticated partial GGUFs, incremental GDLP execution and
request-local rollback. Dense LFM2 only. See MAGNITUDE-LICENSE.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import math
import sys
import threading
from typing import TYPE_CHECKING, Any

import torch
import torch.nn.functional as F

from .dense_tiering import available_host_memory_bytes
from .device import TorchExecutionDevice, normalize_torch_device_request, resolve_torch_execution_device
from .directml import stage_inference_mode, video_memory_observation
from .executor_abi import build_stage_executor_manifest
from .magnitude_disk import Lfm2DiskLayers, Lfm2DiskPlan
from .model import StageModelSpec
from .native_gguf import (
    GgufArray,
    GgufDocument,
    NativeGgufError,
    dequantize_gguf_tensor,
)

if TYPE_CHECKING:
    from .native_gguf_runtime import NativeGgufRuntimeConfig


MAX_CONTEXT = 2048
MAX_REQUESTS = 4


def context_limit(tokens: int | None) -> int:
    if tokens is None:
        return MAX_CONTEXT
    if type(tokens) is not int or not 1 <= tokens <= MAX_CONTEXT:
        raise ValueError(f"LFM2 context must be between 1 and {MAX_CONTEXT} tokens")
    return tokens


@dataclass
class _Sequence:
    # Rows after position are uncommitted. Retain convolution inputs as well
    # as KV so a rollback across a chunk boundary needs no prompt replay.
    position: int = 0
    history: dict[int, torch.Tensor] = field(default_factory=dict)


def _norm(x: torch.Tensor, weight: torch.Tensor, eps: float) -> torch.Tensor:
    return x * torch.rsqrt(x.square().mean(-1, keepdim=True) + eps) * weight


def _rotate(x: torch.Tensor, cos: torch.Tensor, sin: torch.Tensor) -> torch.Tensor:
    a, b = x.chunk(2, dim=-1)
    return torch.cat((a * cos - b * sin, b * cos + a * sin), dim=-1)


@dataclass(frozen=True)
class StageMemory:
    weights: int
    histories: int
    workspace: int
    largest_tensor: int

    @property
    def required(self) -> int:
        return self.weights + self.histories + self.workspace

    def available(self, device: TorchExecutionDevice, limit: int) -> int:
        if sys.platform == "darwin":
            # macOS has no /proc/meminfo. Use the locked wheel's live host
            # reading, never the machine's installed capacity or swap.
            try:
                import psutil

                host = psutil.virtual_memory().available
            except (ImportError, OSError):
                return 0
        else:
            host = available_host_memory_bytes() or 0
        if not device.accelerated:
            return min(limit, host)
        memory = video_memory_observation(device.name)
        video = max(0, memory["budgetBytes"] - memory["usageBytes"])
        if memory["deviceMemorySharesHost"]:
            return min(limit, host, video)
        # Dedicated video memory still needs host space for Q8_0 decoding.
        if host < self.largest_tensor + self.workspace:
            return 0
        return min(limit, video)


@dataclass(frozen=True)
class Lfm2Layout:
    hidden_size: int
    heads: int
    kv_heads: tuple[int, ...]
    width: int
    intermediate: int
    vocabulary: int

    @classmethod
    def from_document(cls, parsed: GgufDocument, total_layers: int) -> Lfm2Layout:
        meta = parsed.metadata_map()
        kv = meta["lfm2.attention.head_count_kv"]
        if not isinstance(kv, GgufArray) or len(kv.values) != total_layers:
            raise NativeGgufError("invalid LFM2 per-layer KV heads")
        return cls(meta["lfm2.embedding_length"], meta["lfm2.attention.head_count"], kv.values,
                   meta["lfm2.shortconv.l_cache"], meta["lfm2.feed_forward_length"], meta["lfm2.vocab_size"])

    @property
    def dim(self) -> int:
        return self.hidden_size // self.heads

    def memory(self, layers: range, *, context_tokens: int | None = None) -> StageMemory:
        context = context_limit(context_tokens)
        sizes = [math.prod(shape) * 4 for shape in self.shapes(layers).values()]
        history = sum(
            2 * self.kv_heads[i] * self.dim * context if self.kv_heads[i]
            else (context + self.width - 1) * self.hidden_size
            for i in layers
        ) * 4
        # Include Q8_0 input, scales and expanded quants alongside the FP32 result.
        largest = max(sizes)
        return StageMemory(sum(sizes), MAX_REQUESTS * history, max(512 << 20, largest * 3 // 2), largest)

    def shapes(self, layers: range) -> dict[str, tuple[int, ...]]:
        d = self.hidden_size
        shapes = {}
        if layers.start == 0 or layers.stop == len(self.kv_heads):
            shapes["token_embd.weight"] = (self.vocabulary, d)
        if layers.stop == len(self.kv_heads):
            shapes["token_embd_norm.weight"] = (d,)
        for layer in layers:
            p = f"blk.{layer}."
            shapes[p + "attn_norm.weight"] = shapes[p + "ffn_norm.weight"] = (d,)
            shapes[p + "ffn_gate.weight"] = shapes[p + "ffn_up.weight"] = (self.intermediate, d)
            shapes[p + "ffn_down.weight"] = (d, self.intermediate)
            kv = self.kv_heads[layer]
            if kv:
                shapes[p + "attn_q.weight"] = shapes[p + "attn_output.weight"] = (d, d)
                shapes[p + "attn_k.weight"] = shapes[p + "attn_v.weight"] = (kv * self.dim, d)
                shapes[p + "attn_q_norm.weight"] = shapes[p + "attn_k_norm.weight"] = (self.dim,)
            else:
                shapes[p + "shortconv.in_proj.weight"] = (3 * d, d)
                shapes[p + "shortconv.conv.weight"] = (d, self.width)
                shapes[p + "shortconv.out_proj.weight"] = (d, d)
        return shapes


def probe_directml(device: torch.device) -> None:
    sample = torch.full((256, 256), 0.5, dtype=torch.float16)
    result = sample.to(device) @ torch.eye(256, dtype=torch.float16).to(device)
    if result.device != device or result.dtype != sample.dtype or not torch.equal(result.cpu(), sample):
        raise RuntimeError("LFM2 DirectML FP16 probe failed")


class Lfm2Mixer:
    """Shared attention and short-convolution state for dense and sparse LFM2."""

    def __init__(self, layout: Lfm2Layout, device: TorchExecutionDevice,
                 max_context: int, eps: float, rope_base: float) -> None:
        self.execution_device = device
        self.device = device.device
        self.max_context = max_context
        self.hidden_size = layout.hidden_size
        self.heads = layout.heads
        self.kv_heads = layout.kv_heads
        self.dim = layout.dim
        self.eps = eps
        self.width = layout.width
        inv = rope_base ** (-torch.arange(0, self.dim, 2).float() / self.dim)
        angles = torch.outer(torch.arange(self.max_context).float(), inv)
        self._cos, self._sin = angles.cos().to(self.device), angles.sin().to(self.device)

    def _mix(self, state: _Sequence, layer: int, h: torch.Tensor, weights: dict[str, torch.Tensor]) -> torch.Tensor:
        p = f"blk.{layer}."
        start, count = state.position, h.shape[1]
        end = start + count
        kv = self.kv_heads[layer]
        if not kv:
            # Prefix zeros supply the missing taps at the start of a request.
            pad = self.width - 1
            if layer not in state.history:
                state.history[layer] = h.new_zeros(1, self.max_context + pad, self.hidden_size)
            rows = state.history[layer]
            b, c, v = F.linear(h, weights[p + "shortconv.in_proj.weight"]).chunk(3, -1)
            rows[:, start + pad:end + pad] = b * v
            kernel = weights[p + "shortconv.conv.weight"]
            mixed = sum(rows[:, start + j:end + j] * kernel[:, j] for j in range(self.width))
            return F.linear(c * mixed, weights[p + "shortconv.out_proj.weight"])

        cos, sin = self._cos[start:end], self._sin[start:end]

        def heads(name: str) -> torch.Tensor:
            projected = F.linear(h, weights[p + f"attn_{name}.weight"])
            return projected.view(1, count, -1, self.dim).transpose(1, 2)

        q = _norm(heads("q"), weights[p + "attn_q_norm.weight"], self.eps)
        k = _norm(heads("k"), weights[p + "attn_k_norm.weight"], self.eps)
        k, v = _rotate(k, cos, sin), heads("v")
        if self.execution_device.backend == "directml":
            # On DirectML, strided writes into a padded KV arena can corrupt
            # cached decode. Materialize the committed prefix on this device.
            current = torch.stack((k, v))
            if start:
                current = torch.cat((state.history[layer][:, :, :, :start], current), dim=3)
            state.history[layer] = current
        else:
            if layer not in state.history:
                state.history[layer] = h.new_empty(2, 1, kv, self.max_context, self.dim)
            state.history[layer][0, :, :, start:end] = k
            state.history[layer][1, :, :, start:end] = v
        keys, values = state.history[layer].unbind()
        # Offset the causal diagonal when extending a nonempty prefix.
        mask = torch.arange(end) <= torch.arange(start, end)[:, None] if count > 1 else None
        groups = self.heads // kv
        q = _rotate(q, cos, sin)
        k = keys[:, :, :end].repeat_interleave(groups, dim=1)
        v = values[:, :, :end].repeat_interleave(groups, dim=1)
        if self.execution_device.backend == "directml":
            # DirectML SDPA is unreliable for cached decode. Apply the same
            # offset mask explicitly, including after a request rollback.
            scores = (q @ k.transpose(-2, -1)) * (self.dim ** -0.5)
            if mask is not None:
                scores = scores.masked_fill(~mask.to(self.device), -torch.inf)
            mixed = scores.softmax(-1) @ v
        else:
            mixed = F.scaled_dot_product_attention(q, k, v, attn_mask=mask)
        return F.linear(mixed.transpose(1, 2).reshape(h.shape), weights[p + "attn_output.weight"])


def lfm2_manifest(package, device: TorchExecutionDevice, hidden_size: int, context: int):
    return build_stage_executor_manifest(
        engine="mycellios-magnitude-lfm2",
        engine_version=f"torch-{torch.__version__}/magnitude-lfm2-2",
        adapter="lfm2-dense",
        model_identity=package.artifact_identity,
        model_source=package.model_source,
        model_revision=package.model_revision,
        artifact_format="gdlp-layer-gguf",
        layer_start=package.layer_start,
        layer_end=package.layer_end,
        total_layers=package.total_layers,
        hidden_size=hidden_size,
        activation_dtype="float32",
        activation_codecs=("fp32", "fp16"),
        max_context_tokens=context,
        kv_format="lfm2-kv-shortconv-fp32",
        device_kinds=(device.kind,),
        compute_apis=("torch", "directml") if device.accelerated else ("torch",),
    )


class MagnitudeLfm2StageRunner(Lfm2Mixer):
    """One contiguous range, FP32 execution, batch size one."""

    loader = "native-gdlp-gguf-stage-magnitude-lfm2"

    def __init__(
        self, spec: StageModelSpec, runtime: NativeGgufRuntimeConfig, *, device: str = "cpu",
    ) -> None:
        package, parsed = runtime.verified_stage(spec)
        memory_limit = runtime.magnitude_memory_bytes
        disk_prefix = runtime.magnitude_disk_prefix
        self.max_context = context_limit(runtime.magnitude_disk_context_tokens)
        if package.architecture != "lfm2":
            raise NativeGgufError("magnitude-lfm2 requires a dense LFM2 package")
        if spec.quantize or spec.compile_mode or spec.kv_cache != "arena":
            raise ValueError("magnitude-lfm2 requires eager FP32 execution and arena history")
        requested = normalize_torch_device_request(device)
        if disk_prefix is not None and (
            requested != "cpu" or memory_limit is None or not (spec.first and spec.last and spec.total_layers == 16)
        ):
            raise ValueError("LFM2 disk mode requires a complete CPU stage with a memory budget")
        if requested not in ("cpu", "auto", "directml") and not requested.startswith("directml:"):
            raise ValueError("magnitude-lfm2 requires CPU or explicit DirectML")
        # This manual executor never opts a host into GPU execution through auto.
        self.execution_device = resolve_torch_execution_device("cpu" if requested == "auto" else requested)
        self.device = self.execution_device.device
        torch.set_num_threads(spec.threads)
        meta = parsed.metadata_map()
        self.spec = spec
        layout = Lfm2Layout.from_document(parsed, spec.total_layers)
        self.layers = range(spec.layer_start, spec.layer_end)
        self._lock = threading.Lock()
        self._sequences: dict[int, _Sequence] = {}
        self._weights: dict[str, torch.Tensor] = {}
        self._closed = False
        expected = layout.shapes(self.layers)
        if {t.name: t.torch_shape for t in parsed.tensors} != expected:
            raise NativeGgufError("LFM2 tensor shapes or ownership differ from the requested range")
        self.admission = {}
        self._disk: Lfm2DiskLayers | None = None
        disk_plan = None
        if memory_limit is not None or self.execution_device.accelerated:
            memory = layout.memory(self.layers, context_tokens=self.max_context)
            available = memory.available(self.execution_device, memory_limit if memory_limit is not None else 1 << 63)
            if disk_prefix is not None:
                disk_plan = Lfm2DiskPlan.build(
                    parsed, reserve=memory.histories + memory.workspace, available=available, prefix=disk_prefix,
                )
            required = disk_plan.required if disk_plan else memory.required
            if available < required:
                raise RuntimeError(f"insufficient {self.execution_device.backend} memory for LFM2 stage")
            self.admission = {"requiredBytes": required, "availableBytesAtAdmission": available}
        if self.execution_device.accelerated:
            probe_directml(self.device)
        super().__init__(layout, self.execution_device, self.max_context,
                         meta["lfm2.attention.layer_norm_rms_epsilon"], meta["lfm2.rope.freq_base"])
        self.executor_manifest = lfm2_manifest(package, self.execution_device, self.hidden_size, self.max_context)
        if disk_plan is not None:
            self.admission.update(maxContextTokens=self.max_context, reservedHistoryBytes=memory.histories)
            self._history_per_request = memory.histories // MAX_REQUESTS
            self._disk = Lfm2DiskLayers(package, parsed, disk_plan, available)
            self._weights = self._disk.resident
        else:
            with parsed.path.open("rb") as stream:
                for tensor in parsed.tensors:
                    stream.seek(tensor.data_offset)
                    self._weights[tensor.name] = dequantize_gguf_tensor(
                        tensor, stream.read(tensor.size_bytes)
                    ).to(self.device)
        self.parameter_bytes = sum(t.element_count * 4 for t in parsed.tensors)

    def _reserve_histories(self, active: int) -> None:
        # The admission plan already covers every history. Lend only vacant
        # slots to verified weights and discard them between generations.
        if self._disk and not self._disk.closed:
            unused = MAX_REQUESTS - active if active else 0
            self._disk.set_cache_limit(unused * self._history_per_request)

    def begin(self, request_id: int) -> None:
        with self._lock:
            if self._closed or (self._disk and self._disk.closed) or request_id in self._sequences:
                raise RuntimeError("closed stage or duplicate LFM2 request")
            if len(self._sequences) >= MAX_REQUESTS:
                raise RuntimeError("LFM2 request capacity exceeded")
            self._reserve_histories(len(self._sequences) + 1)
            self._sequences[request_id] = _Sequence()

    def end(self, request_id: int) -> None:
        with self._lock:
            self._sequences.pop(request_id, None)
            self._reserve_histories(len(self._sequences))

    def close(self) -> None:
        with self._lock:
            self._closed = True
            self._sequences.clear()
            if self._disk is not None:
                self._disk.close()
            self._weights.clear()

    def sequence_length(self, request_id: int) -> int:
        with self._lock:
            return self._sequences[request_id].position

    def truncate(self, request_id: int, token_count: int) -> None:
        with self._lock:
            state = self._sequences[request_id]
            if not 0 <= token_count <= state.position:
                raise ValueError("invalid LFM2 rollback position")
            state.position = token_count

    def execution_snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {
                **self.execution_device.snapshot(
                    weight_bytes=sum(t.nbytes for t in self._weights.values()), precision="float32",
                ),
                **({"disk": self._disk.snapshot()} if self._disk else {}),
                **self.admission,
                "executor": "magnitude-lfm2",
                "executorId": self.executor_manifest.executor_id,
                "parameterBytes": self.parameter_bytes,
                "activeRequests": len(self._sequences),
                "historyBytes": sum(t.nbytes for s in self._sequences.values() for t in s.history.values()),
            }

    @stage_inference_mode()
    def _run(self, request_id: int, rows: torch.Tensor, mode: str):
        if mode not in ("last", "all", "none"):
            raise ValueError("invalid LFM2 token mode")
        with self._lock:
            if self._disk and self._disk.closed:
                raise RuntimeError("closed LFM2 disk reader")
            state = self._sequences[request_id]
            count = rows.shape[1]
            if count < 1 or state.position + count > self.max_context:
                raise ValueError("invalid LFM2 context length")
            w = self._weights
            rows = rows.to(self.device)
            if self.spec.first:
                x = F.embedding(rows, w["token_embd.weight"])
            else:
                x = rows

            def block(layer: int, x: torch.Tensor, w: dict[str, torch.Tensor]) -> torch.Tensor:
                p = f"blk.{layer}."
                x = x + self._mix(state, layer, _norm(x, w[p + "attn_norm.weight"], self.eps), w)
                h = _norm(x, w[p + "ffn_norm.weight"], self.eps)
                gate = F.silu(F.linear(h, w[p + "ffn_gate.weight"]))
                return x + F.linear(gate * F.linear(h, w[p + "ffn_up.weight"]), w[p + "ffn_down.weight"])

            if self._disk is not None:
                x = self._disk.run(x, block)
            else:
                for layer in self.layers:
                    x = block(layer, x, w)
            tokens = None
            if self.spec.last and mode != "none":
                x = _norm(x, w["token_embd_norm.weight"], self.eps)
                projected = x[0, -1:] if mode == "last" else x[0]
                # Bound the temporary vocabulary logits during multi-token verification.
                ids = torch.cat([F.linear(chunk, w["token_embd.weight"]).argmax(-1)
                                 for chunk in projected.split(32)])
                tokens = int(ids.item()) if mode == "last" else tuple(ids.tolist())
            state.position += count
            return x.cpu(), tokens

    def _check_ids(self, ids: torch.Tensor) -> None:
        if ids.ndim != 2 or ids.shape[0] != 1 or ids.dtype not in (torch.int32, torch.int64):
            raise ValueError("LFM2 requires one integer token sequence")

    def forward_ids(self, request_id: int, input_ids: torch.Tensor) -> torch.Tensor:
        if not self.spec.first:
            raise ValueError("forward_ids requires the head")
        self._check_ids(input_ids)
        return self._run(request_id, input_ids, "none")[0]

    def forward_ids_with_tokens(self, request_id: int, input_ids: torch.Tensor, *, token_mode: str = "last"):
        if not (self.spec.first and self.spec.last) or token_mode == "none":
            raise ValueError("local projection requires a complete LFM2 stage and token mode")
        self._check_ids(input_ids)
        return self._run(request_id, input_ids, token_mode)

    def forward_hidden(self, request_id: int, hidden: torch.Tensor, *, token_mode: str = "last"):
        if self.spec.first or hidden.ndim != 3 or hidden.shape[0] != 1 or hidden.shape[2] != self.hidden_size:
            raise ValueError("LFM2 requires one hidden sequence on a non-head stage")
        if hidden.dtype not in (torch.float32, torch.float16) or hidden.device.type != "cpu":
            raise ValueError("LFM2 requires FP32 or FP16 CPU activations")
        return self._run(request_id, hidden.float(), token_mode)
