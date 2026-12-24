"""Selective MoE paging and an opt-in independent full-bank Transformers check."""

from dataclasses import replace
from hashlib import sha256
import math
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import torch

from distributed_runtime import magnitude_moe as moe
from distributed_runtime import native_gguf as gguf
from distributed_runtime.native_gguf_disk_tiering import AuthenticatedGgufReader


class ExpertTests(unittest.TestCase):
    def test_worker_accounts_for_experts_without_root_weights(self):
        # Metadata only. No checkpoint download or weight allocations in CI.
        shapes = moe.LAYOUT.shapes(range(moe.LAYERS))
        for layer in range(moe.DENSE_LAYERS, moe.LAYERS):
            prefix = f"blk.{layer}.ffn_"
            shapes[prefix + "gate_inp.weight"] = (moe.EXPERTS, moe.LAYOUT.hidden_size)
            shapes[f"blk.{layer}.exp_probs_b.bias"] = (moe.EXPERTS,)
            for kind in moe.KIND:
                del shapes[prefix + kind + ".weight"]
                matrix = (moe.EXPERT_WIDTH, moe.LAYOUT.hidden_size)
                shapes[prefix + kind + "_exps.weight"] = (moe.EXPERTS, *(matrix[::-1] if kind == "down" else matrix))
        tensors = tuple(gguf.GgufTensor(name, shape[::-1], 8, 0, math.prod(shape) // 32 * 34, 0)
                        for name, shape in shapes.items())
        doc = gguf.GgufDocument(Path("fixture"), 3, (), tensors, 32, 0, "")
        with patch.object(moe, "available_host_memory_bytes", return_value=1024 * moe.MIB):
            with self.assertRaisesRegex(RuntimeError, "insufficient"):
                moe.ExpertPlan.build(doc, 1024 * moe.MIB, 64 * moe.MIB, 2048)
            worker = moe.ExpertPlan.build(doc, 1024 * moe.MIB, 64 * moe.MIB, 2048, worker_only=True)
            self.assertEqual(worker.resident_bytes, 0)
            self.assertFalse(worker.fixed)
            self.assertGreater(worker.required_bytes, 512 * moe.MIB + worker.cache_slots * worker.expert_bytes)
            with self.assertRaisesRegex(RuntimeError, "insufficient"):
                moe.ExpertPlan.build(doc, worker.required_bytes - 1, 64 * moe.MIB, 2048, worker_only=True)

    def test_routing_uses_bias_for_selection_only(self):
        logits = torch.tensor([[-3., 2., 1., 0., -1., -2.]])
        ids, weights = moe.route_experts(logits, torch.tensor([1., 0., 0., 0., 0., 0.]))
        self.assertEqual(ids.tolist(), [[0, 1, 2, 3]])
        expected = torch.sigmoid(logits[:, :4])
        torch.testing.assert_close(weights, expected / (expected.sum() + 1e-6))

    def test_only_selected_experts_are_requested_once_per_chunk(self):
        class Pager:
            called = []

            def load(self, layer, index):
                self.called.append((layer, index))
                return torch.eye(2), torch.eye(2), torch.eye(2) * (index + 1)

        pager = Pager()
        weights = {"blk.2.ffn_gate_inp.weight": torch.zeros(6, 2),
                   "blk.2.exp_probs_b.bias": torch.arange(6).float()}
        x = torch.tensor([[[1., 2.], [3., 4.]]])
        output = moe.sparse_ffn(x, 2, weights, pager)
        torch.testing.assert_close(output, torch.nn.functional.silu(x) * x * 4.5)
        self.assertEqual(pager.called, [(2, i) for i in (2, 3, 4, 5)])

    def test_expert_offsets_and_malformed_banks(self):
        bank = gguf.GgufTensor("gate", (32, 2, 32), 8, 128, 68 * 32, 1152)
        slices = moe.split_experts(bank)
        self.assertEqual(slices[-1].torch_shape, (2, 32))
        self.assertEqual(slices[-1].data_offset + 68, bank.data_offset + bank.size_bytes)
        for bad in (replace(bank, ggml_type=0), replace(bank, dimensions=(32, 2, 31)),
                    replace(bank, size_bytes=bank.size_bytes - 1)):
            with self.assertRaises(gguf.NativeGgufError):
                moe.split_experts(bad)

    def test_reuse_eviction_and_changed_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "weights"
            raw = b"".join(bytes([0, 60]) + bytes([i]) * 32 for i in range(32))
            path.write_bytes(raw)
            bank = gguf.GgufTensor("up", (32, 1, 32), 8, 0, len(raw), 0)
            tensors = moe.split_experts(bank)
            doc = gguf.GgufDocument(path, 3, (), tensors, 32, 0, sha256(raw).hexdigest())
            plan = moe.ExpertPlan(doc, (), {(2, i): (t,) for i, t in enumerate(tensors)}, 0, 1, 34, 1024)
            reader = AuthenticatedGgufReader(moe._Pin(doc.file_sha256), doc, 1024)
            self.addCleanup(reader.close)
            pager = moe.ExpertPager(plan, reader)
            for index in (1, 1, 2, 1):
                self.assertEqual(pager.load(2, index)[0][0, 0].item(), index)
            self.assertEqual((pager.loads, pager.hits, pager.evictions, pager.peak), (3, 1, 2, 1))
            self.assertEqual(pager.snapshot()["expertFileBytes"], 102)
            uncached = moe.ExpertPager(replace(plan, cache_slots=0), reader)
            uncached.load(2, 2)
            uncached.load(2, 2)
            self.assertEqual((uncached.loads, uncached.hits, len(uncached.cache)), (2, 0, 0))
            before = path.stat()
            with path.open("r+b") as changed:
                changed.seek(2 * 34 + 3)
                changed.write(b"x")
            # Same-tick writes can leave both timestamps unchanged. A fresh read
            # must still reject modified bytes even with the original mtime.
            os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
            with self.assertRaisesRegex(gguf.NativeGgufError, "range"):
                uncached.load(2, 2)
            # A cache hit checks metadata without rereading the other expert.
            os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns + 2_000_000_000))
            for index in (1, 2):
                with self.assertRaises(gguf.NativeGgufError):
                    pager.load(2, index)

    def test_fail_before_loading_invalid_prompt_or_unpinned_weights(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "weights"
            path.write_bytes(b"invalid")
            with self.assertRaises(gguf.NativeGgufError):
                moe.inspect_model(path)
            for ids, count in (((), 1), ((0, 1), 1), ((65536,), 1), ((1,), 0), ((True,), 1)):
                with self.assertRaisesRegex(ValueError, "invalid LFM2 MoE prompt"):
                    moe.generate(path, ids, count, budget=1024, cache_bytes=0, context=2)


@torch.inference_mode()
def full_bank_reference(path: Path, ids: tuple[int, ...]) -> list[int]:
    """Teacher forcing: independently check every prediction with all 32 experts.

    Use the stock Transformers router, experts and full-prefix attention without a
    KV cache. Materialize a complete bank per layer, outside the trial's budget.
    """
    from transformers import Lfm2MoeConfig, Lfm2MoeForCausalLM
    from transformers.models.lfm2_moe.modeling_lfm2_moe import Lfm2MoeRotaryEmbedding

    doc = gguf.parse_gguf(path)
    if doc.file_sha256 != moe._Pin().stage_gguf_sha256:
        raise ValueError("wrong reference file")
    cfg = Lfm2MoeConfig(
        num_hidden_layers=24, rope_parameters={"rope_type": "default", "rope_theta": 1_000_000.0},
        layer_types=["full_attention" if i in (2, 6, 10, 14, 18, 21) else "conv" for i in range(24)],
        eos_token_id=7, experts_implementation="eager",
    )
    with torch.device("meta"):
        model = Lfm2MoeForCausalLM(cfg)
    model.eval()
    keys = {
        "attn_norm": "operator_norm", "ffn_norm": "ffn_norm",
        "ffn_gate": "feed_forward.w1", "ffn_up": "feed_forward.w3", "ffn_down": "feed_forward.w2",
        "shortconv.conv": "conv.conv", "shortconv.in_proj": "conv.in_proj", "shortconv.out_proj": "conv.out_proj",
        "attn_q": "self_attn.q_proj", "attn_k": "self_attn.k_proj", "attn_v": "self_attn.v_proj",
        "attn_output": "self_attn.out_proj", "attn_q_norm": "self_attn.q_layernorm",
        "attn_k_norm": "self_attn.k_layernorm", "ffn_gate_inp": "feed_forward.gate",
    }
    tensors = {t.name: t for t in doc.tensors}
    state = {}
    with path.open("rb") as stream:
        def decode(name):
            t = tensors[name]
            stream.seek(t.data_offset)
            return gguf.dequantize_gguf_tensor(t, stream.read(t.size_bytes))

        for name in tensors:
            if "_exps.weight" in name:
                continue
            value = decode(name)
            if name == "token_embd.weight":
                state["model.embed_tokens.weight"] = state["lm_head.weight"] = value
            elif name == "token_embd_norm.weight":
                state["model.embedding_norm.weight"] = value
            else:
                _, layer, kind = name.removesuffix(".weight").split(".", 2)
                mapped = "feed_forward.expert_bias" if kind == "exp_probs_b.bias" else keys[kind] + ".weight"
                state[f"model.layers.{layer}.{mapped}"] = value[:, None, :] if kind == "shortconv.conv" else value
        missing, extra = model.load_state_dict(state, strict=False, assign=True)
        if extra or len(missing) != 44 or any(".feed_forward.experts." not in k for k in missing):
            raise ValueError((missing, extra))
        model.model.pos_emb = Lfm2MoeRotaryEmbedding(cfg)

        def install(module, inputs, *, layer):
            prefix = f"blk.{layer}.ffn_"
            gate_up = torch.cat([decode(prefix + k + "_exps.weight") for k in ("gate", "up")], dim=1)
            module.gate_up_proj = torch.nn.Parameter(gate_up, requires_grad=False)
            module.down_proj = torch.nn.Parameter(decode(prefix + "down_exps.weight"), requires_grad=False)

        def clear(module, inputs, output):
            module.to_empty(device="meta")

        from functools import partial
        for i in range(2, 24):
            experts = model.model.layers[i].feed_forward.experts
            experts.register_forward_pre_hook(partial(install, layer=i))
            experts.register_forward_hook(clear)
        return model(torch.tensor([ids]), use_cache=False).logits[0].argmax(-1).tolist()


@unittest.skipUnless(os.environ.get("MYCELLIOS_MAGNITUDE_MOE_GGUF"), "requires the pinned LFM2 MoE Q8_0 file")
class RealExpertTests(unittest.TestCase):
    def test_admission_and_full_prefix_predictions(self):
        path = Path(os.environ["MYCELLIOS_MAGNITUDE_MOE_GGUF"])
        torch.set_num_threads(2)
        doc = moe.inspect_model(path)
        with self.assertRaisesRegex(RuntimeError, "insufficient"):
            moe.ExpertPlan.build(doc, 128 * moe.MIB, 0, 2048)
        with patch.object(moe, "available_host_memory_bytes", return_value=None):
            with self.assertRaisesRegex(RuntimeError, "insufficient"):
                moe.ExpertPlan.build(doc, 4096 * moe.MIB, 0, 2048)
        with self.assertRaisesRegex(RuntimeError, "insufficient"):
            moe.ExpertPlan.build(doc, 4096 * moe.MIB, 1280 * moe.MIB, 2048)
        result = moe.generate(path, moe.PROMPT, 4, budget=4608 * moe.MIB, cache_bytes=1280 * moe.MIB)
        output = result["tokens"]
        expected = full_bank_reference(path, moe.PROMPT + tuple(output[:-1]))
        self.assertEqual(output, expected[len(moe.PROMPT) - 1:])
        self.assertEqual(result["startupVerifiedFileBytes"], path.stat().st_size)
        total, prefill = result["total"], result["prefill"]
        calls = sum(total[k] - prefill[k] for k in ("expertLoads", "expertCacheHits"))
        self.assertEqual(calls, 3 * 22 * 4)
        self.assertGreater(total["expertCacheHits"], 0)
        self.assertLessEqual(total["peakEncodedCacheBytes"], 1280 * moe.MIB)
