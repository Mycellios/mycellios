"""Dense stages adapted from Magnitude's Apache-2.0 LFM2 evaluation reference.

Upstream magnitudedev/magnitude ca83dcb417400760213a2e739b043d02974dbfea,
inference/evaluation/references/src/magnitude_references/families/lfm2.py.
Modified for authenticated partial GGUFs, incremental GDLP execution and
request-local rollback. Dense LFM2 only. See MAGNITUDE-LICENSE.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import math
import threading
from typing import Any

import torch
import torch.nn.functional as F

from .dense_tiering import available_host_memory_bytes
from .device import normalize_torch_device_request, resolve_torch_execution_device
from .directml import stage_inference_mode, video_memory_observation
from .executor_abi import build_stage_executor_manifest
from .model import StageModelSpec
from .native_gguf import (
    GgufArray,
    NATIVE_GGUF_STAGE_WEIGHTS,
    NativeGgufError,
    NativeGgufStagePackage,
    dequantize_gguf_tensor,
    parse_gguf,
)


MAX_CONTEXT = 2048
MAX_REQUESTS = 4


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


class MagnitudeLfm2StageRunner:
    """One contiguous range, resident FP32 weights, batch size one."""

    loader = "native-gdlp-gguf-stage-magnitude-lfm2"

    def __init__(self, spec: StageModelSpec, package: NativeGgufStagePackage, *, device: str = "cpu") -> None:
        if package.architecture != "lfm2":
            raise NativeGgufError("magnitude-lfm2 requires a dense LFM2 package")
        if spec.quantize or spec.compile_mode or spec.kv_cache != "arena":
            raise ValueError("magnitude-lfm2 requires eager FP32 execution and arena history")
        requested = normalize_torch_device_request(device)
        if requested not in ("cpu", "auto", "directml") and not requested.startswith("directml:"):
            raise ValueError("magnitude-lfm2 requires CPU or explicit DirectML")
        # This manual executor never opts a host into GPU execution through auto.
        self.execution_device = resolve_torch_execution_device("cpu" if requested == "auto" else requested)
        self.device = self.execution_device.device
        torch.set_num_threads(spec.threads)
        parsed = parse_gguf(package.root / NATIVE_GGUF_STAGE_WEIGHTS)
        if parsed.file_sha256 != package.stage_gguf_sha256:
            raise NativeGgufError("native GGUF changed after package authentication")
        meta = parsed.metadata_map()
        self.spec = spec
        self.hidden_size = meta["lfm2.embedding_length"]
        self.heads = meta["lfm2.attention.head_count"]
        kv = meta["lfm2.attention.head_count_kv"]
        if not isinstance(kv, GgufArray) or len(kv.values) != spec.total_layers:
            raise NativeGgufError("invalid LFM2 per-layer KV heads")
        self.kv_heads = kv.values
        self.dim = self.hidden_size // self.heads
        self.eps = meta["lfm2.attention.layer_norm_rms_epsilon"]
        self.width = meta["lfm2.shortconv.l_cache"]
        self.layers = range(spec.layer_start, spec.layer_end)
        self._lock = threading.Lock()
        self._sequences: dict[int, _Sequence] = {}
        self._weights: dict[str, torch.Tensor] = {}
        self._closed = False
        expected = self._shapes(meta["lfm2.feed_forward_length"], meta["lfm2.vocab_size"])
        if {t.name: t.torch_shape for t in parsed.tensors} != expected:
            raise NativeGgufError("LFM2 tensor shapes or ownership differ from the requested range")
        if self.execution_device.accelerated:
            self._check_accelerator(sum(math.prod(shape) * 4 for shape in expected.values()))
        with parsed.path.open("rb") as stream:
            for tensor in parsed.tensors:
                stream.seek(tensor.data_offset)
                self._weights[tensor.name] = dequantize_gguf_tensor(
                    tensor, stream.read(tensor.size_bytes)
                ).to(self.device)
        self.parameter_bytes = sum(t.nbytes for t in self._weights.values())
        inv = meta["lfm2.rope.freq_base"] ** (-torch.arange(0, self.dim, 2).float() / self.dim)
        angles = torch.outer(torch.arange(MAX_CONTEXT).float(), inv)
        self._cos, self._sin = angles.cos().to(self.device), angles.sin().to(self.device)
        self.executor_manifest = build_stage_executor_manifest(
            engine="mycellios-magnitude-lfm2",
            engine_version=f"torch-{torch.__version__}/magnitude-lfm2-2",
            adapter="lfm2-dense",
            model_identity=package.artifact_identity,
            model_source=package.model_source,
            model_revision=package.model_revision,
            artifact_format="gdlp-layer-gguf",
            layer_start=spec.layer_start,
            layer_end=spec.layer_end,
            total_layers=spec.total_layers,
            hidden_size=self.hidden_size,
            activation_dtype="float32",
            activation_codecs=("fp32", "fp16"),
            max_context_tokens=MAX_CONTEXT,
            kv_format="lfm2-kv-shortconv-fp32",
            device_kinds=(self.execution_device.kind,),
            compute_apis=("torch", "directml") if self.execution_device.accelerated else ("torch",),
        )

    def _check_accelerator(self, weight_bytes: int) -> None:
        memory = video_memory_observation(self.execution_device.name)
        available = memory["budgetBytes"] - memory["usageBytes"]
        if memory["deviceMemorySharesHost"]:
            available = min(available, available_host_memory_bytes() or 0)
        # Reserve all four histories plus headroom for the transfer and logits.
        history = sum(
            2 * self.kv_heads[i] * self.dim * MAX_CONTEXT if self.kv_heads[i]
            else (MAX_CONTEXT + self.width - 1) * self.hidden_size
            for i in self.layers
        ) * 4
        if available < weight_bytes + MAX_REQUESTS * history + (512 << 20):
            raise RuntimeError("insufficient DirectML memory for resident LFM2 stage")
        sample = torch.full((256, 256), 0.5, dtype=torch.float16)
        result = sample.to(self.device) @ torch.eye(256, dtype=torch.float16).to(self.device)
        if result.device != self.device or result.dtype != sample.dtype or not torch.equal(result.cpu(), sample):
            raise RuntimeError("LFM2 DirectML FP16 probe failed")

    def _shapes(self, intermediate: int, vocabulary: int) -> dict[str, tuple[int, ...]]:
        d = self.hidden_size
        shapes = {}
        if self.spec.first or self.spec.last:
            shapes["token_embd.weight"] = (vocabulary, d)
        if self.spec.last:
            shapes["token_embd_norm.weight"] = (d,)
        for layer in self.layers:
            p = f"blk.{layer}."
            shapes[p + "attn_norm.weight"] = shapes[p + "ffn_norm.weight"] = (d,)
            shapes[p + "ffn_gate.weight"] = shapes[p + "ffn_up.weight"] = (intermediate, d)
            shapes[p + "ffn_down.weight"] = (d, intermediate)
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

    def begin(self, request_id: int) -> None:
        with self._lock:
            if self._closed or request_id in self._sequences:
                raise RuntimeError("closed stage or duplicate LFM2 request")
            if len(self._sequences) >= MAX_REQUESTS:
                raise RuntimeError("LFM2 request capacity exceeded")
            self._sequences[request_id] = _Sequence()

    def end(self, request_id: int) -> None:
        with self._lock:
            self._sequences.pop(request_id, None)

    def close(self) -> None:
        with self._lock:
            self._closed = True
            self._sequences.clear()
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
                **self.execution_device.snapshot(weight_bytes=self.parameter_bytes, precision="float32"),
                "executor": "magnitude-lfm2",
                "parameterBytes": self.parameter_bytes,
                "activeRequests": len(self._sequences),
                "historyBytes": sum(t.nbytes for s in self._sequences.values() for t in s.history.values()),
            }

    def _mix(self, state: _Sequence, layer: int, h: torch.Tensor) -> torch.Tensor:
        weights = self._weights
        p = f"blk.{layer}."
        start, count = state.position, h.shape[1]
        end = start + count
        kv = self.kv_heads[layer]
        if not kv:
            # Prefix zeros supply the missing taps at the start of a request.
            pad = self.width - 1
            if layer not in state.history:
                state.history[layer] = h.new_zeros(1, MAX_CONTEXT + pad, self.hidden_size)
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
                state.history[layer] = h.new_empty(2, 1, kv, MAX_CONTEXT, self.dim)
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

    @stage_inference_mode()
    def _run(self, request_id: int, rows: torch.Tensor, mode: str):
        if mode not in ("last", "all", "none"):
            raise ValueError("invalid LFM2 token mode")
        with self._lock:
            state = self._sequences[request_id]
            count = rows.shape[1]
            if count < 1 or state.position + count > MAX_CONTEXT:
                raise ValueError("invalid LFM2 context length")
            w = self._weights
            rows = rows.to(self.device)
            if self.spec.first:
                x = F.embedding(rows, w["token_embd.weight"])
            else:
                x = rows
            for layer in self.layers:
                p = f"blk.{layer}."
                x = x + self._mix(state, layer, _norm(x, w[p + "attn_norm.weight"], self.eps))
                h = _norm(x, w[p + "ffn_norm.weight"], self.eps)
                gate = F.silu(F.linear(h, w[p + "ffn_gate.weight"]))
                x = x + F.linear(gate * F.linear(h, w[p + "ffn_up.weight"]), w[p + "ffn_down.weight"])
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
