"""llama.cpp execution of sealed native GGUF stage packages.

The view and executor tests use tiny synthetic GGUF files and a fake stage, so
they need neither a llama.cpp binary nor a model. The physical tests run a
two-stage split against a one-stage reference when ``MYCELLIOS_LLAMA_CPP_DIR``
is set: one with small random experts, and the others with the complete GGUF of
``MYCELLIOS_LLAMA_CPP_MODEL`` and its Hugging Face ``config.json`` in
``MYCELLIOS_LLAMA_CPP_CONFIG``.
"""

from __future__ import annotations

from dataclasses import replace
import hashlib
import io
import json
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import numpy as np

from distributed_runtime import llama_cpp_executor as protocol
from distributed_runtime.llama_cpp_runtime import BatchClassReport, StageOutput
from distributed_runtime.llama_cpp_view import (
    LLAMA_CPP_VIEW_VERSION, ensure_llama_cpp_view, llama_cpp_view_path, read_view,
)
from distributed_runtime.model import StageModelSpec
from distributed_runtime.native_gguf import (
    LLAMA_CPP_LAYOUT, NativeGgufError, _canonical_json, build_native_gguf_fleet, build_native_gguf_stage,
    materialize_native_gguf_stage, parse_gguf, verify_native_gguf_stage,
)
from distributed_runtime.native_gguf_runtime import (
    NativeGgufRuntimeConfig, NativeGgufStageRunner, add_native_gguf_arguments, native_gguf_runtime_from_args,
)
from distributed_runtime.prefill import consume_prefill
from tests.test_native_gguf import _write_config, _write_gguf

_HIDDEN = 4
_VOCAB = 8


def _tensor(fill: float, dimensions: tuple[int, ...]) -> tuple[int, tuple[int, ...], bytes]:
    count = int(np.prod(dimensions))
    values = np.arange(count, dtype=np.float32) + np.float32(fill)
    return 0, dimensions, values.tobytes()


def _model_tensors(layers: int, *, tied: bool = False) -> dict[str, tuple[int, tuple[int, ...], bytes]]:
    tensors = {
        "token_embd.weight": _tensor(1000.0, (_HIDDEN, _VOCAB)),
        "output_norm.weight": _tensor(2000.0, (_HIDDEN,)),
    }
    if not tied:
        tensors["output.weight"] = _tensor(3000.0, (_HIDDEN, _VOCAB))
    for layer in range(layers):
        tensors[f"blk.{layer}.attn_norm.weight"] = _tensor(100.0 * layer, (_HIDDEN,))
        tensors[f"blk.{layer}.attn_q.weight"] = _tensor(100.0 * layer + 50.0, (_HIDDEN, _HIDDEN))
    return tensors


def write_expert_model(root: Path, *, layers: int) -> tuple[Path, Path]:
    """A small Qwen3 with experts and random weights, which llama.cpp can compute, and its config."""

    hidden, heads, kv_heads, head, experts, used, inner, vocabulary = 64, 4, 2, 32, 8, 2, 96, 11_200
    generator = np.random.default_rng(7)

    def noise(*dimensions: int) -> tuple[int, tuple[int, ...], bytes]:
        values = generator.standard_normal(int(np.prod(dimensions)), dtype=np.float32)
        return 0, dimensions, (values * np.float32(dimensions[0] ** -0.5)).tobytes()

    def ones(size: int) -> tuple[int, tuple[int, ...], bytes]:
        return 0, (size,), np.ones(size, dtype=np.float32).tobytes()

    tensors = {
        "token_embd.weight": noise(hidden, vocabulary), "output_norm.weight": ones(hidden),
        "output.weight": noise(hidden, vocabulary),
    }
    for layer in range(layers):
        tensors.update({f"blk.{layer}.{name}.weight": tensor for name, tensor in {
            "attn_norm": ones(hidden), "ffn_norm": ones(hidden),
            "attn_q_norm": ones(head), "attn_k_norm": ones(head),
            "attn_q": noise(hidden, heads * head), "attn_output": noise(heads * head, hidden),
            "attn_k": noise(hidden, kv_heads * head), "attn_v": noise(hidden, kv_heads * head),
            "ffn_gate_inp": noise(hidden, experts), "ffn_gate_exps": noise(hidden, inner, experts),
            "ffn_up_exps": noise(hidden, inner, experts), "ffn_down_exps": noise(inner, hidden, experts),
        }.items()})
    source, config = root / "experts.gguf", root / "experts.json"
    _write_gguf(
        source, layers=layers, hidden=hidden, tensors=tensors, architecture="qwen3moe",
        extra_metadata=tuple((f"qwen3moe.{key}", 6 if isinstance(value, float) else 4, value) for key, value in {
            "context_length": 4096, "feed_forward_length": 128, "attention.head_count": heads,
            "attention.head_count_kv": kv_heads, "attention.key_length": head, "attention.value_length": head,
            "attention.layer_norm_rms_epsilon": 1e-6, "rope.freq_base": 1e6, "expert_count": experts,
            "expert_used_count": used, "expert_feed_forward_length": inner,
        }.items()),
    )
    config.write_text(json.dumps({
        "architectures": ["Qwen3MoeForCausalLM"], "model_type": "qwen3_moe", "num_hidden_layers": layers,
        "hidden_size": hidden, "num_attention_heads": heads, "num_key_value_heads": kv_heads, "head_dim": head,
        "vocab_size": vocabulary,
    }), encoding="utf-8")
    return source, config


def read_chunks(runner, request_id: int, input_ids, *, chunk: int):
    """Read a prompt as a node with the complete model does. Returns the last chunk, which it projects."""

    steps = consume_prefill(
        runner, SimpleNamespace(prefill_chunk_tokens=chunk, max_prefill_chunk_tokens=None),
        SimpleNamespace(client_id=request_id, input_ids=input_ids), threading.Event(), request_id,
    )
    while True:
        try:
            next(steps)
        except StopIteration as end:
            return end.value


class _Fixture:
    def __init__(self, root: Path, *, layers: int = 3, tied: bool = False) -> None:
        self.root = root
        self.layers = layers
        self.source = root / "model.gguf"
        self.config = _write_config(root, layers=layers, hidden=_HIDDEN)
        self.tensors = _model_tensors(layers, tied=tied)
        _write_gguf(self.source, layers=layers, hidden=_HIDDEN, tensors=self.tensors)

    def package(self, start: int, end: int, *, llama_cpp_view: bool = False):
        return build_native_gguf_stage(
            self.source,
            self.root / f"stage-{start}-{end}{'-view' if llama_cpp_view else ''}",
            config_source=self.config,
            layer_start=start,
            layer_end=end,
            model_source="hf://fixture/model",
            model_revision="a" * 40,
            llama_cpp_view=llama_cpp_view,
        )

    def payload(self, name: str) -> bytes:
        return self.tensors[name][2]


def _reseal(root: Path, change) -> None:
    """Change the manifest of a package, and give it the identity of its new content."""

    path = root / "native-stage.json"
    manifest = json.loads(path.read_text(encoding="utf-8"))
    del manifest["packageId"]
    change(manifest)
    manifest["packageId"] = hashlib.sha256(_canonical_json(manifest)).hexdigest()
    path.write_bytes(_canonical_json(manifest))


def _view_tensors(path: Path) -> dict[str, tuple[tuple[int, ...], int, bytes]]:
    document = parse_gguf(path)
    result = {}
    with path.open("rb") as handle:
        for tensor in document.tensors:
            handle.seek(tensor.data_offset)
            result[tensor.name] = (tensor.dimensions, tensor.ggml_type, handle.read(tensor.size_bytes))
    return result


class LlamaCppViewTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.cache = self.root / "views"

    def tearDown(self) -> None:
        self.directory.cleanup()

    def test_head_stage_renumbers_blocks_and_adds_the_output_block(self) -> None:
        fixture = _Fixture(self.root)
        view = ensure_llama_cpp_view(fixture.package(0, 2), self.cache)
        tensors = _view_tensors(view.path)
        metadata = parse_gguf(view.path).metadata_map()

        self.assertEqual((view.block_count, view.output_block, view.vocabulary_size), (3, 2, _VOCAB))
        self.assertEqual(metadata["llama.block_count"], 3)
        self.assertEqual(metadata["llama.vocab_size"], _VOCAB)
        self.assertEqual(metadata["tokenizer.ggml.model"], "none")
        self.assertEqual(metadata["mycellios.llama_cpp_view.version"], LLAMA_CPP_VIEW_VERSION)
        self.assertEqual(tensors["token_embd.weight"][2], fixture.payload("token_embd.weight"))
        for index in (0, 1):
            self.assertEqual(tensors[f"blk.{index}.attn_q.weight"][2], fixture.payload(f"blk.{index}.attn_q.weight"))
        # The extra block is a copy of the last real block.
        self.assertEqual(tensors["blk.2.attn_q.weight"][2], fixture.payload("blk.1.attn_q.weight"))
        self.assertEqual(
            np.frombuffer(tensors["output_norm.weight"][2], dtype=np.float32).tolist(),
            [1.0] * _HIDDEN,
        )
        self.assertNotIn("output.weight", tensors)

    def test_cached_view_still_checks_the_sealed_source_on_a_new_call(self) -> None:
        from distributed_runtime.native_gguf import NATIVE_GGUF_STAGE_WEIGHTS

        package = _Fixture(self.root).package(0, 2)
        view = ensure_llama_cpp_view(package, self.cache)
        self.assertTrue(view.path.is_file())
        with (package.root / NATIVE_GGUF_STAGE_WEIGHTS).open("r+b") as weights:
            weights.seek(-1, os.SEEK_END)
            value = weights.read(1)[0]
            weights.seek(-1, os.SEEK_END)
            weights.write(bytes([value ^ 1]))
        with self.assertRaisesRegex(NativeGgufError, "sealed package"):
            ensure_llama_cpp_view(package, self.cache)

    def test_middle_stage_uses_a_one_token_vocabulary(self) -> None:
        fixture = _Fixture(self.root)
        view = ensure_llama_cpp_view(fixture.package(1, 2), self.cache)
        tensors = _view_tensors(view.path)

        self.assertEqual((view.block_count, view.output_block, view.vocabulary_size), (2, 1, 1))
        self.assertEqual(tensors["token_embd.weight"][0], (_HIDDEN, 1))
        self.assertEqual(tensors["blk.0.attn_q.weight"][2], fixture.payload("blk.1.attn_q.weight"))
        self.assertEqual(tensors["blk.1.attn_q.weight"][2], fixture.payload("blk.1.attn_q.weight"))

    def test_tail_stage_keeps_its_output_and_borrows_an_embedding_shape(self) -> None:
        fixture = _Fixture(self.root)
        view = ensure_llama_cpp_view(fixture.package(2, 3), self.cache)
        tensors = _view_tensors(view.path)

        self.assertTrue(view.tail)
        self.assertEqual((view.block_count, view.vocabulary_size), (1, _VOCAB))
        self.assertEqual(tensors["blk.0.attn_q.weight"][2], fixture.payload("blk.2.attn_q.weight"))
        self.assertEqual(tensors["output_norm.weight"][2], fixture.payload("output_norm.weight"))
        # A separate output matrix supplies the required embedding shape.
        self.assertEqual(tensors["token_embd.weight"][2], fixture.payload("output.weight"))
        self.assertNotIn("output.weight", tensors)

    def test_tail_stage_with_tied_weights_keeps_the_embedding(self) -> None:
        fixture = _Fixture(self.root, tied=True)
        view = ensure_llama_cpp_view(fixture.package(2, 3), self.cache)
        tensors = _view_tensors(view.path)

        self.assertEqual(tensors["token_embd.weight"][2], fixture.payload("token_embd.weight"))
        self.assertNotIn("output.weight", tensors)

    def test_complete_model_view_keeps_both_matrices(self) -> None:
        fixture = _Fixture(self.root)
        view = ensure_llama_cpp_view(fixture.package(0, 3), self.cache)
        tensors = _view_tensors(view.path)

        self.assertEqual((view.block_count, view.output_block), (3, None))
        self.assertEqual(tensors["token_embd.weight"][2], fixture.payload("token_embd.weight"))
        self.assertEqual(tensors["output.weight"][2], fixture.payload("output.weight"))

    def test_a_stage_with_experts_keeps_all_of_them_in_every_block(self) -> None:
        source, config = write_expert_model(self.root, layers=3)
        package = build_native_gguf_stage(
            source, self.root / "experts", config_source=config, layer_start=1, layer_end=2,
            model_source="hf://fixture/experts", model_revision=None,
        )
        view = ensure_llama_cpp_view(package, self.root / "views")
        original, tensors = _view_tensors(source), _view_tensors(view.path)
        self.assertEqual((view.block_count, view.output_block), (2, 1))
        self.assertEqual(view.kv_bytes_per_token, 2 * 2 * (32 + 32))
        for name in ("ffn_gate_inp", "ffn_gate_exps", "ffn_up_exps", "ffn_down_exps"):
            for block in (0, 1):  # its own block, and the one whose input it returns
                self.assertEqual(tensors[f"blk.{block}.{name}.weight"], original[f"blk.1.{name}.weight"])
        self.assertEqual(tensors["blk.0.ffn_down_exps.weight"][0], (96, 64, 8))

    def test_only_llama_cpp_computes_the_experts(self) -> None:
        source, config = write_expert_model(self.root, layers=1)
        values = dict(layer_start=0, layer_end=1, model_source="hf://fixture/experts", model_revision=None)
        package = build_native_gguf_stage(source, self.root / "experts", config_source=config, **values)
        with self.assertRaisesRegex(NativeGgufError, "requires the llama-cpp executor"):
            materialize_native_gguf_stage(package.root, self.root / "materialized")
        spec = StageModelSpec(
            model_name="experts", layer_start=0, layer_end=1, total_layers=1, threads=1,
            artifact_identity=package.artifact_identity, stage_package_identity=package.package_identity,
            canonical_model_source=package.model_source, canonical_model_revision=None,
        )
        with self.assertRaisesRegex(NativeGgufError, "requires the llama-cpp executor"):
            NativeGgufStageRunner(spec, NativeGgufRuntimeConfig(str(package.root), package.package_id), device="cpu")
        config.write_text(config.read_text(encoding="utf-8").replace("qwen3_moe", "qwen3"), encoding="utf-8")
        with self.assertRaisesRegex(NativeGgufError, "model_type differs"):
            build_native_gguf_stage(source, self.root / "dense", config_source=config, **values)

    def test_profile_kv_rate_uses_verified_logical_layers_and_each_head_dimension(self) -> None:
        fixture = _Fixture(self.root)
        _write_gguf(fixture.source, layers=3, hidden=_HIDDEN, tensors=fixture.tensors, extra_metadata=(
            ("llama.attention.head_count", 4, 2), ("llama.attention.head_count_kv", 4, 1),
            ("llama.attention.key_length", 4, 2), ("llama.attention.value_length", 4, 3),
        ))
        view = ensure_llama_cpp_view(fixture.package(0, 2), self.cache)
        self.assertEqual(view.kv_bytes_per_token, 2 * (2 + 3) * 2)
        self.assertEqual(view.block_count, 3)

    def test_view_is_cached_by_package_identity(self) -> None:
        fixture = _Fixture(self.root)
        package = fixture.package(0, 2)
        first = ensure_llama_cpp_view(package, self.cache)
        modified = first.path.stat().st_mtime_ns
        second = ensure_llama_cpp_view(package, self.cache)

        self.assertEqual(first, second)
        self.assertEqual(second.path.stat().st_mtime_ns, modified)
        self.assertEqual(first.path, llama_cpp_view_path(package, self.cache))
        self.assertEqual([entry.name for entry in self.cache.iterdir()], [first.path.name])

    def test_rejects_stage_weights_that_changed_after_sealing(self) -> None:
        fixture = _Fixture(self.root)
        package = fixture.package(0, 2)
        weights = package.root / "native-stage.gguf"
        data = bytearray(weights.read_bytes())
        data[-1] ^= 0xFF
        weights.write_bytes(bytes(data))
        with self.assertRaisesRegex(NativeGgufError, "differ from the sealed package"):
            ensure_llama_cpp_view(package, self.cache)

    def test_a_package_for_llama_cpp_holds_the_view_and_needs_no_second_copy(self) -> None:
        for tied in (False, True):
            root = self.root / str(tied)
            root.mkdir()
            fixture = _Fixture(root, tied=tied)
            for start, end in ((0, 1), (1, 2), (0, 2), (2, 3), (0, 3)):
                with self.subTest(tied=tied, start=start, end=end):
                    original = fixture.package(start, end)
                    derived = ensure_llama_cpp_view(original, self.cache)
                    copies = len(list(self.cache.iterdir()))
                    package = fixture.package(start, end, llama_cpp_view=True)
                    own = ensure_llama_cpp_view(package, self.cache)
                    self.assertEqual(own.path, package.root / "native-stage.gguf")
                    self.assertEqual(own.path.read_bytes(), derived.path.read_bytes())
                    self.assertEqual(replace(own, path=derived.path), derived)
                    self.assertEqual(len(list(self.cache.iterdir())), copies)
                    # It is another file, so it has another identity. The model is the same.
                    self.assertNotEqual(package.package_id, original.package_id)
                    self.assertEqual(package.artifact_identity, original.artifact_identity)
                    self.assertEqual((package.layer_start, package.layer_end, package.total_layers), (start, end, 3))

    def test_a_package_for_llama_cpp_is_refused_by_torch_and_checked_at_every_start(self) -> None:
        fixture = _Fixture(self.root)
        package = fixture.package(0, 2, llama_cpp_view=True)
        self.assertTrue(verify_native_gguf_stage(package.root).llama_cpp_view)
        self.assertFalse(verify_native_gguf_stage(fixture.package(0, 2).root).llama_cpp_view)
        with self.assertRaisesRegex(NativeGgufError, "requires the llama-cpp executor"):
            materialize_native_gguf_stage(package.root, self.root / "materialized")
        spec = StageModelSpec(
            model_name="view", layer_start=0, layer_end=2, total_layers=3, threads=1,
            artifact_identity=package.artifact_identity, stage_package_identity=package.package_identity,
            canonical_model_source=package.model_source, canonical_model_revision=package.model_revision,
        )
        with self.assertRaisesRegex(NativeGgufError, "requires the llama-cpp executor"):
            NativeGgufStageRunner(spec, NativeGgufRuntimeConfig(str(package.root), package.package_id), device="cpu")
        weights = package.root / "native-stage.gguf"
        data = bytearray(weights.read_bytes())
        data[-1] ^= 0xFF
        weights.write_bytes(bytes(data))
        with self.assertRaisesRegex(NativeGgufError, "digest differs"):
            verify_native_gguf_stage(package.root)

    def test_a_package_for_llama_cpp_must_be_the_view_of_its_range(self) -> None:
        fixture = _Fixture(self.root)

        def claim_view(manifest: dict) -> None:
            manifest["execution"].update(tensorLayout=LLAMA_CPP_LAYOUT, materialization="none")

        def claim_torch(manifest: dict) -> None:
            manifest["execution"].update(
                tensorLayout="llama-rope-qk-permuted", materialization="stage-only-dequantize-to-torch",
            )

        def claim_half(manifest: dict) -> None:
            manifest["execution"].update(materialization="stage-only-dequantize-to-torch")

        _reseal(fixture.package(1, 2).root, claim_view)
        with self.assertRaisesRegex(NativeGgufError, "not the llama.cpp view of its range"):
            verify_native_gguf_stage(self.root / "stage-1-2")
        for start, end, change, message in (
            (1, 2, claim_torch, "out-of-range layer"), (0, 2, claim_half, "materialization contract"),
        ):
            root = fixture.package(start, end, llama_cpp_view=True).root
            _reseal(root, change)
            with self.subTest(message=message), self.assertRaisesRegex(NativeGgufError, message):
                verify_native_gguf_stage(root)

    def test_a_file_is_the_view_of_a_range_only_with_all_its_parts(self) -> None:
        source = parse_gguf(_Fixture(self.root).package(0, 2, llama_cpp_view=True).root / "native-stage.gguf")
        stage = {"layer_start": 0, "layer_end": 2, "total_layers": 3}
        self.assertEqual(read_view(source, **stage).output_block, 2)
        self.assertEqual(LLAMA_CPP_LAYOUT, f"llama-cpp-view/{LLAMA_CPP_VIEW_VERSION}")

        def without(start: str):
            return replace(source, tensors=tuple(each for each in source.tensors if not each.name.startswith(start)))

        def declaring(key: str, value: int):
            self.assertNotEqual(source.metadata_map()[key], value)
            return replace(source, metadata=tuple(
                replace(each, value=value) if each.key == key else each for each in source.metadata
            ))

        for name, other in (
            ("embedding", without("token_embd.")), ("norm", without("output_norm.")), ("last block", without("blk.2.")),
            ("count", declaring("llama.block_count", 2)), ("vocabulary", declaring("llama.vocab_size", 1)),
            ("version", declaring("mycellios.llama_cpp_view.version", LLAMA_CPP_VIEW_VERSION + 1)),
        ):
            with self.subTest(name), self.assertRaisesRegex(NativeGgufError, "not the llama.cpp view of its range"):
                read_view(other, **stage)

    def test_a_fleet_can_be_made_for_llama_cpp(self) -> None:
        fixture = _Fixture(self.root)
        fleet = build_native_gguf_fleet(
            fixture.source, self.root / "fleet", config_source=fixture.config, model_source="hf://fixture/model",
            model_revision="a" * 40, layers_per_stage=2, llama_cpp_view=True,
        )
        self.assertEqual([stage.llama_cpp_view for stage in fleet.stages], [True, True])
        self.assertEqual(fleet.stages[1].package_id, fixture.package(2, 3, llama_cpp_view=True).package_id)


class _FakeStage:
    """Records chunk sizes; logits make argmax equal to the input id + 1."""

    def __init__(self, *, tail: bool, hidden: int = 3, vocabulary: int = 16) -> None:
        self.calls: list[int] = []
        self.requested_rows: list[str] = []
        self.hidden_size = hidden
        self.vocabulary_size = vocabulary
        self.positions: dict[int, int] = {}

        class _Options:
            output_layer = None if tail else 5
            batch_tokens = 512
            interruptible = False

        self.options = _Options()

    def begin(self, request_id: int) -> None:
        if request_id in self.positions:
            raise ValueError("already began")
        self.positions[request_id] = 0

    def begin_from(self, request_id: int, source_request_id: int, count: int) -> None:
        if not 0 < count <= self.positions[source_request_id]:
            raise ValueError("beyond the source request")
        self.begin(request_id)
        self.positions[request_id] = count

    def end(self, request_id: int) -> None:
        self.positions.pop(request_id, None)

    def truncate(self, request_id: int, count: int) -> None:
        self.positions[request_id] = count

    def sequence_length(self, request_id: int) -> int:
        return self.positions[request_id]

    def forward_tokens(self, request_id: int, tokens, *, logits_rows: str = "all") -> StageOutput:
        tokens = np.asarray(tokens)
        self.calls.append(len(tokens))
        self.requested_rows.append(logits_rows)
        self.positions[request_id] += len(tokens)
        if self.options.output_layer is not None:
            return StageOutput(hidden=np.repeat(tokens[:, None], self.hidden_size, axis=1).astype(np.float32), logits=None)
        if logits_rows == "none":
            return StageOutput(hidden=None, logits=None)
        if logits_rows == "last":
            tokens = tokens[-1:]
        logits = np.zeros((len(tokens), self.vocabulary_size), dtype=np.float32)
        logits[np.arange(len(tokens)), (tokens + 1) % self.vocabulary_size] = 1.0
        return StageOutput(hidden=None, logits=logits)

    def forward_hidden(self, request_id: int, hidden, *, logits_rows: str = "all") -> StageOutput:
        return self.forward_tokens(request_id, np.asarray(hidden)[:, 0].astype(np.int64), logits_rows=logits_rows)


def _executor(stage: _FakeStage, *, head: bool, max_exact: int, window: int = 8):
    from distributed_runtime import llama_cpp_runtime

    executor = protocol._Executor.__new__(protocol._Executor)
    executor.runtime = llama_cpp_runtime
    executor.stage = stage
    executor.head = head
    executor.exact_window = window
    executor.report = BatchClassReport(classes=((1,),), exact_sizes=tuple(range(1, max_exact + 1)))
    executor.max_exact = max_exact
    return executor


def _serve(executor, requests: list[tuple]) -> list[tuple[int, int, int, bytes]]:
    source = io.BytesIO()
    for op, request_id, kwargs in requests:
        protocol.write_request(source, op, request_id, **kwargs)
    source.seek(0)
    sink = io.BytesIO()
    executor.serve(source, sink)
    sink.seek(0)
    responses = []
    while sink.tell() < len(sink.getvalue()):
        responses.append(protocol.read_response(sink))
    return responses


class ExecutorTests(unittest.TestCase):
    def test_frames_round_trip_and_reject_bad_magic(self) -> None:
        stream = io.BytesIO()
        protocol.write_request(stream, protocol.OP_TOKENS, -7, mode=protocol.MODE_ALL, arg=3, payload=b"abc")
        stream.seek(0)
        self.assertEqual(protocol.read_request(stream), (protocol.OP_TOKENS, protocol.MODE_ALL, -7, 3, b"abc"))
        with self.assertRaises(ValueError):
            protocol.read_request(io.BytesIO(b"XXXX" + bytes(protocol.REQUEST_HEADER.size - 4)))
        with self.assertRaises(EOFError):
            protocol.read_request(io.BytesIO(b"LCQ1"))

    def test_waves_are_cut_into_exact_chunks_and_prefill_runs_whole(self) -> None:
        stage = _FakeStage(tail=True)
        executor = _executor(stage, head=True, max_exact=3, window=8)
        tokens = np.arange(7, dtype=np.int32)
        prefill = np.arange(12, dtype=np.int32) % 16
        responses = _serve(executor, [
            (protocol.OP_BEGIN, 1, {}),
            (protocol.OP_TOKENS, 1, {"mode": protocol.MODE_NONE, "payload": prefill.tobytes()}),
            (protocol.OP_TOKENS, 1, {"mode": protocol.MODE_ALL, "payload": tokens.tobytes()}),
            (protocol.OP_TOKENS, 1, {"mode": protocol.MODE_LAST, "payload": tokens[:2].tobytes()}),
            (protocol.OP_CLOSE, 0, {}),
        ])

        self.assertEqual(stage.calls, [12, 3, 3, 1, 2])
        self.assertEqual(responses[1][1], protocol.KIND_EMPTY)
        status, kind, rows, data = responses[2]
        self.assertEqual((status, kind, rows), (protocol.STATUS_OK, protocol.KIND_TOKENS, 7))
        self.assertEqual(np.frombuffer(data, dtype=np.int32).tolist(), [1, 2, 3, 4, 5, 6, 7])
        self.assertEqual(np.frombuffer(responses[3][3], dtype=np.int32).tolist(), [2])
        self.assertEqual(json.loads(responses[4][3]), {"closed": True})

    def test_request_begins_from_another_one_and_a_refusal_keeps_serving(self) -> None:
        stage = _FakeStage(tail=True)
        source = protocol.SOURCE_REQUEST_ID.pack(1)
        responses = _serve(_executor(stage, head=True, max_exact=3), [
            (protocol.OP_BEGIN, 1, {}),
            (protocol.OP_TOKENS, 1, {"payload": np.arange(9, dtype=np.int32).tobytes()}),
            (protocol.OP_BEGIN_FROM, 2, {"arg": 6, "payload": source}),
            (protocol.OP_BEGIN_FROM, 3, {"arg": 10, "payload": source}),
            (protocol.OP_CLOSE, 0, {}),
        ])
        self.assertEqual([status for status, *_ in responses], [
            protocol.STATUS_OK, protocol.STATUS_OK, protocol.STATUS_OK, protocol.STATUS_ERROR, protocol.STATUS_OK])
        self.assertEqual(stage.positions, {1: 9, 2: 6})

    def test_large_prompt_projects_only_the_final_row_without_skipping_kv(self) -> None:
        stage = _FakeStage(tail=True)
        stage.options.batch_tokens = 64
        executor = _executor(stage, head=False, max_exact=2)
        hidden = np.arange(129 * 3, dtype=np.float32).reshape(-1, 3)
        stage.begin(10)
        last = executor._forward(10, hidden, protocol.MODE_LAST, chunk=2)
        self.assertEqual(last.tolist(), [1])
        self.assertEqual(stage.calls, [64, 64, 1])
        self.assertEqual(stage.requested_rows, ["none", "none", "last"])
        self.assertEqual(stage.sequence_length(10), 129)
        stage.truncate(10, 0)
        every = executor._forward(10, hidden, protocol.MODE_ALL, chunk=2)
        self.assertEqual(every.tolist(), ((hidden[:, 0] + 1) % 16).astype(np.int32).tolist())
        self.assertEqual(stage.requested_rows[-3:], ["all", "all", "all"])
        stage.truncate(10, 0)
        wave = executor._forward(10, hidden[:5], protocol.MODE_LAST, chunk=2)
        self.assertEqual(stage.calls[-3:], [2, 2, 1])
        self.assertEqual(stage.requested_rows[-3:], ["none", "none", "last"])
        self.assertEqual(wave.tolist(), every[4:5].tolist())

    def test_last_stage_scores_every_word_when_it_draws_them(self) -> None:
        stage = _FakeStage(tail=True)
        tokens = np.arange(5, dtype=np.int32)
        responses = _serve(_executor(stage, head=True, max_exact=2), [
            (protocol.OP_BEGIN, 1, {}),
            (protocol.OP_TOKENS, 1, {"mode": protocol.MODE_ALL_SCORES, "payload": tokens.tobytes()}),
            (protocol.OP_TOKENS, 1, {"mode": protocol.MODE_LAST_SCORES, "payload": tokens.tobytes()}),
            (protocol.OP_CLOSE, 0, {}),
        ])
        self.assertEqual(stage.calls, [2, 2, 1] * 2)
        self.assertEqual(stage.requested_rows, ["all"] * 3 + ["none", "none", "last"])
        every = np.zeros((5, 16), dtype=np.float32)
        every[np.arange(5), tokens + 1] = 1.0
        for (status, kind, rows, data), wanted in zip(responses[1:3], (every, every[-1:])):
            self.assertEqual((status, kind, rows), (protocol.STATUS_OK, protocol.KIND_HIDDEN, len(wanted)))
            self.assertEqual(np.frombuffer(data, dtype=np.float32).reshape(rows, -1).tolist(), wanted.tolist())

    def test_failed_later_microbatch_restores_the_previous_kv_cursor(self) -> None:
        class Failure(_FakeStage):
            def forward_tokens(self, request_id, tokens, *, logits_rows="all"):
                result = super().forward_tokens(request_id, tokens, logits_rows=logits_rows)
                if len(self.calls) == 3:
                    raise ValueError("second microbatch failed")
                return result

        stage = Failure(tail=True)
        executor = _executor(stage, head=True, max_exact=2)
        stage.begin(10)
        executor._forward(10, np.array([0]), protocol.MODE_LAST, chunk=2)
        with self.assertRaisesRegex(ValueError, "second microbatch failed"):
            executor._forward(10, np.arange(5), protocol.MODE_ALL, chunk=2)
        self.assertEqual(stage.sequence_length(10), 1)
        self.assertEqual(executor._forward(10, np.arange(5), protocol.MODE_ALL, chunk=2).tolist(), [1, 2, 3, 4, 5])
        self.assertEqual(stage.sequence_length(10), 6)

    def test_non_tail_stage_returns_hidden_rows(self) -> None:
        stage = _FakeStage(tail=False, hidden=3)
        executor = _executor(stage, head=False, max_exact=2)
        hidden = np.repeat(np.arange(5, dtype=np.float32)[:, None], 3, axis=1)
        responses = _serve(executor, [
            (protocol.OP_BEGIN, 2, {}),
            (protocol.OP_HIDDEN, 2, {"mode": protocol.MODE_ALL, "payload": hidden.tobytes()}),
            (protocol.OP_CLOSE, 0, {}),
        ])

        status, kind, rows, data = responses[1]
        self.assertEqual((status, kind, rows), (protocol.STATUS_OK, protocol.KIND_HIDDEN, 5))
        self.assertEqual(np.frombuffer(data, dtype=np.float32).reshape(5, 3).tolist(), hidden.tolist())
        self.assertEqual(stage.calls, [2, 2, 1])

    def test_errors_are_reported_and_the_loop_continues(self) -> None:
        stage = _FakeStage(tail=True)
        executor = _executor(stage, head=True, max_exact=4)
        responses = _serve(executor, [
            (protocol.OP_BEGIN, 1, {}),
            (protocol.OP_BEGIN, 1, {}),
            (42, 1, {}),
            (protocol.OP_TRUNCATE, 1, {"arg": 0}),
            (protocol.OP_CLOSE, 0, {}),
        ])

        self.assertEqual(responses[0][0], protocol.STATUS_OK)
        self.assertEqual(responses[1][0], protocol.STATUS_ERROR)
        self.assertIn("already began", json.loads(responses[1][3])["error"])
        self.assertEqual(responses[2][0], protocol.STATUS_ERROR)
        self.assertEqual(responses[3][0], protocol.STATUS_OK)

    def test_executor_imports_nothing_from_the_package(self) -> None:
        # The child loads this file by path in a process without Torch.
        source = Path(protocol.__file__).read_text(encoding="utf-8")
        self.assertNotIn("import torch", source)
        self.assertNotIn("from .", source)
        self.assertNotIn("distributed_runtime", source.split('"""', 2)[2])


class RunnerShutdownTests(unittest.TestCase):
    @staticmethod
    def _runner(process):
        from distributed_runtime.llama_cpp_stage_runner import LlamaCppStageRunner

        runner = LlamaCppStageRunner.__new__(LlamaCppStageRunner)
        runner._lock = threading.RLock()
        runner._profile_control = None
        runner._process = process
        return runner

    def test_begin_from_counts_the_copied_positions(self) -> None:
        replies = io.BytesIO()
        protocol.write_response(replies, protocol.STATUS_OK, protocol.KIND_EMPTY, 0, b"")
        protocol.write_response(replies, protocol.STATUS_ERROR, protocol.KIND_JSON, 0, b'{"error": "full"}')
        replies.seek(0)
        process = Mock(stdin=io.BytesIO(), stdout=replies)
        process.poll.return_value = None
        runner = self._runner(process)
        runner._admission, runner._positions = threading.Lock(), {5: 40}
        runner.begin_from(6, 5, 32)
        process.stdin.seek(0)
        self.assertEqual(
            protocol.read_request(process.stdin),
            (protocol.OP_BEGIN_FROM, 0, 6, 32, protocol.SOURCE_REQUEST_ID.pack(5)),
        )
        with self.assertRaisesRegex(RuntimeError, "full"):
            runner.begin_from(7, 5, 32)
        with self.assertRaisesRegex(ValueError, "has not received BEGIN"):
            runner.begin_from(7, 9, 32)
        self.assertEqual(runner._positions, {5: 40, 6: 32})

    def test_only_the_last_stage_returns_the_scores_of_the_words(self) -> None:
        import torch

        scores = np.arange(12, dtype=np.float32).reshape(2, 6)
        replies = io.BytesIO()
        for rows in (scores, scores[-1:], scores[-1:]):
            protocol.write_response(replies, protocol.STATUS_OK, protocol.KIND_HIDDEN, len(rows), rows.tobytes())
        replies.seek(0)
        process = Mock(stdin=io.BytesIO(), stdout=replies)
        process.poll.return_value = None
        runner = self._runner(process)
        runner._positions, runner.hidden_size, runner.tail = {5: 40}, 3, True
        hidden = torch.arange(6, dtype=torch.float32).reshape(1, 2, 3)
        runner.spec = SimpleNamespace(first=False)
        self.assertEqual(runner.forward_scores(5, hidden, all_rows=True).tolist(), scores.tolist())
        self.assertEqual(runner.forward_scores(5, hidden).tolist(), scores[-1:].tolist())
        runner.spec = SimpleNamespace(first=True)  # a complete model reads words
        runner.forward_scores(5, torch.tensor([[7, 8]]))
        self.assertEqual(runner.sequence_length(5), 46)
        process.stdin.seek(0)
        for op, mode, payload in (
            (protocol.OP_HIDDEN, protocol.MODE_ALL_SCORES, hidden.numpy().tobytes()),
            (protocol.OP_HIDDEN, protocol.MODE_LAST_SCORES, hidden.numpy().tobytes()),
            (protocol.OP_TOKENS, protocol.MODE_LAST_SCORES, np.array([7, 8], dtype=np.int32).tobytes()),
        ):
            self.assertEqual(protocol.read_request(process.stdin), (op, mode, 5, 0, payload))
        runner.tail = False
        with self.assertRaisesRegex(RuntimeError, "only the last stage"):
            runner.forward_scores(5, hidden)

    def test_a_complete_model_reads_a_long_prompt_in_chunks(self) -> None:
        import torch

        replies = io.BytesIO()
        for _ in range(2):
            protocol.write_response(replies, protocol.STATUS_OK, protocol.KIND_EMPTY, 0, b"")
        replies.seek(0)
        process = Mock(stdin=io.BytesIO(), stdout=replies)
        process.poll.return_value = None
        runner = self._runner(process)
        runner.spec, runner.tail = SimpleNamespace(first=True), True
        runner._positions, runner._meanwhile, runner._paused = {5: 0}, None, 0
        rest = read_chunks(runner, 5, torch.arange(10).reshape(1, 10), chunk=4)
        self.assertEqual(rest.tolist(), [[8, 9]])  # it projects these
        self.assertEqual(runner.sequence_length(5), 8)
        process.stdin.seek(0)
        for chunk in ([0, 1, 2, 3], [4, 5, 6, 7]):
            self.assertEqual(
                protocol.read_request(process.stdin),
                (protocol.OP_TOKENS, protocol.MODE_NONE, 5, 0, np.array(chunk, dtype=np.int32).tobytes()),
            )
        runner.spec = SimpleNamespace(first=False)
        with self.assertRaisesRegex(RuntimeError, "needs hidden states"):
            runner.forward_ids(5, torch.tensor([[1]]))

    def test_close_releases_both_pipes_even_after_an_independent_exit(self) -> None:
        for exit_code in (None, 1):
            with self.subTest(exit_code=exit_code):
                process = Mock(stdin=io.BytesIO(), stdout=io.BytesIO())
                process.poll.return_value = exit_code
                protocol.write_response(process.stdout, protocol.STATUS_OK, protocol.KIND_JSON, 0, b'{}')
                process.stdout.seek(0)
                runner = self._runner(process)
                runner.close()
                self.assertTrue(process.stdin.closed and process.stdout.closed)
                process.poll.return_value = 0
                runner.close()
                process.kill.assert_not_called()
                if exit_code is not None:
                    process.communicate.assert_not_called()

    def test_timeout_of_the_executor_close_reaps_it_and_closes_pipes(self) -> None:
        process = Mock(stdin=io.BytesIO(), stdout=io.BytesIO())
        process.poll.return_value = None
        process.communicate.side_effect = subprocess.TimeoutExpired("executor", 10)
        self._runner(process).close()
        process.communicate.assert_called_once_with(timeout=10)
        process.kill.assert_called_once_with()
        process.wait.assert_called_once_with(timeout=10)
        self.assertTrue(process.stdin.closed and process.stdout.closed)

    def test_incomplete_startup_frame_cleans_up_the_child(self) -> None:
        from distributed_runtime.llama_cpp_stage_runner import LlamaCppExecutorConfig, LlamaCppStageRunner
        from distributed_runtime.model import StageModelSpec

        with tempfile.TemporaryDirectory() as temporary:
            fixture = _Fixture(Path(temporary))
            package = fixture.package(0, 2)
            spec = StageModelSpec(
                model_name="fixture", layer_start=0, layer_end=2, total_layers=fixture.layers, threads=1,
                artifact_identity=package.artifact_identity, stage_package_identity=package.package_identity,
                canonical_model_source=package.model_source, canonical_model_revision=package.model_revision,
            )
            process = Mock(stdin=io.BytesIO(), stdout=io.BytesIO(b"short"))
            process.poll.return_value = None
            config = LlamaCppExecutorConfig(build_dir=temporary, view_cache=str(fixture.root / "views"))
            with (
                patch("distributed_runtime.llama_cpp_stage_runner.subprocess.Popen", return_value=process),
                patch("distributed_runtime.llama_cpp_view.parse_gguf", wraps=parse_gguf) as second_scan,
            ):
                with self.assertRaises(EOFError):
                    LlamaCppStageRunner(spec, str(package.root), package.package_id, config)
            second_scan.assert_not_called()
            process.kill.assert_called_once_with()
            process.wait.assert_called_once_with(timeout=10)
            self.assertTrue(process.stdin.closed and process.stdout.closed)


class LaunchArgumentTests(unittest.TestCase):
    def _parse(self, *extra: str, **others):
        import argparse

        parser = argparse.ArgumentParser()
        parser.set_defaults(**others)
        add_native_gguf_arguments(parser)
        return native_gguf_runtime_from_args(parser.parse_args(["--native-gguf-package", "pkg", "--native-gguf-package-id", "a" * 64, *extra]))

    def test_torch_remains_the_default_executor(self) -> None:
        self.assertIsNone(self._parse().llama_cpp)

    def test_llama_cpp_needs_a_build_and_a_view_cache(self) -> None:
        with self.assertRaisesRegex(ValueError, "llama-cpp-build-dir"):
            self._parse("--native-gguf-executor", "llama-cpp", "--llama-cpp-build-dir", "build")
        runtime = self._parse(
            "--native-gguf-executor", "llama-cpp", "--llama-cpp-build-dir", "build",
            "--llama-cpp-view-cache", "views", "--llama-cpp-gpu-layers", "99",
        )
        self.assertEqual(runtime.llama_cpp.gpu_layers, 99)
        self.assertEqual(runtime.llama_cpp.build, "llama.cpp-b12613-win-vulkan-x64")

    def test_rejects_an_unpinned_build(self) -> None:
        with self.assertRaisesRegex(ValueError, "not pinned"):
            self._parse(
                "--native-gguf-executor", "llama-cpp", "--llama-cpp-build-dir", "build",
                "--llama-cpp-view-cache", "views", "--llama-cpp-build", "llama.cpp-unknown",
            )

    def test_compact_budget_is_per_sequence_and_cannot_be_overbooked(self) -> None:
        from distributed_runtime.engine import PipelineEngineConfig

        flags = ("--native-gguf-executor", "llama-cpp", "--llama-cpp-build-dir", "build",
                 "--llama-cpp-view-cache", "views", "--llama-cpp-compact-cpu")
        entry = self._parse(*flags, "--llama-cpp-max-sequences", "2", "--llama-cpp-context-tokens", "768")
        self.assertTrue(entry.llama_cpp.compact_cpu)
        self.assertEqual(entry.llama_cpp.batch_tokens, 64)
        self.assertEqual(entry.llama_cpp.context_tokens, 768)
        for name, value in (("max-sequences", "5"), ("context-tokens", "127"), ("context-tokens", "1048577")):
            with self.assertRaisesRegex(ValueError, "budget"):
                self._parse(*flags, "--llama-cpp-" + name, value)
        with self.assertRaisesRegex(ValueError, "exceed stage capacity"):
            PipelineEngineConfig(model_name="pkg", boundaries=(0, 8), native_gguf_stages=(entry,),
                                 max_active_sequences=2, max_retained_sessions=1)
        with self.assertRaisesRegex(ValueError, "llama-cpp"):
            self._parse("--llama-cpp-compact-cpu")

    def test_a_cpu_stage_computes_the_largest_chunk_at_once_up_to_a_limit(self) -> None:
        flags = ("--native-gguf-executor", "llama-cpp", "--llama-cpp-build-dir", "build",
                 "--llama-cpp-view-cache", "views", "--llama-cpp-compact-cpu")
        for largest, batch in ((None, 64), (16, 64), (64, 64), (200, 200), (256, 256), (4_096, 256)):
            entry = self._parse(*flags, max_prefill_chunk_tokens=largest)
            self.assertEqual(entry.llama_cpp.batch_tokens, batch, largest)
        entry = self._parse(*flags, "--llama-cpp-gpu-layers", "9", max_prefill_chunk_tokens=64)
        self.assertEqual(entry.llama_cpp.batch_tokens, 512)


_BUILD_DIR = os.environ.get("MYCELLIOS_LLAMA_CPP_DIR")
_MODEL = os.environ.get("MYCELLIOS_LLAMA_CPP_MODEL")
_CONFIG = os.environ.get("MYCELLIOS_LLAMA_CPP_CONFIG")


@unittest.skipUnless(_BUILD_DIR, "pinned llama.cpp build is not configured")
class PhysicalTwoStageTests(unittest.TestCase):
    """A two-stage split equals one stage, and waves equal one-token steps."""

    @unittest.skipUnless(_MODEL and _CONFIG, "GGUF model and config are not configured")
    def test_split_and_waves_match_one_stage(self) -> None:
        self._check_split(_MODEL, _CONFIG, compact_cpu=False)

    @unittest.skipUnless(_MODEL and _CONFIG, "GGUF model and config are not configured")
    def test_compact_cpu_full_prefill_block_and_waves_match_one_stage(self) -> None:
        if int(os.environ.get("MYCELLIOS_LLAMA_CPP_GPU_LAYERS", "0")):
            self.skipTest("the compact CPU profile requires a CPU-only campaign")
        self._check_split(_MODEL, _CONFIG, compact_cpu=True)

    def test_split_of_a_model_with_experts_matches_one_stage(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            self._check_split(*write_expert_model(Path(temporary), layers=5), compact_cpu=True)

    def _check_split(self, model: str | Path, model_config: str | Path, *, compact_cpu: bool) -> None:
        import torch

        from distributed_runtime.llama_cpp_stage_runner import LlamaCppExecutorConfig
        from distributed_runtime.llama_cpp_install import select_build
        from distributed_runtime.native_gguf_runtime import build_native_gguf_stage_runner

        total = int(json.loads(Path(model_config).read_text(encoding="utf-8"))["num_hidden_layers"])
        cut = total // 2
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            config = LlamaCppExecutorConfig(
                build_dir=_BUILD_DIR, view_cache=str(root / "views"),
                build=select_build(),
                gpu_layers=0 if compact_cpu else int(os.environ.get("MYCELLIOS_LLAMA_CPP_GPU_LAYERS", "0")),
                compact_cpu=compact_cpu, batch_tokens=64 if compact_cpu else 512,
                max_sequences=1, context_tokens=512,
            )
            runners = []
            for start, end in ((0, total), (0, cut), (cut, total)):
                package = build_native_gguf_stage(
                    model, root / f"stage-{start}-{end}", config_source=model_config,
                    layer_start=start, layer_end=end, total_layers=total,
                    model_source="hf://physical/model", model_revision=None, llama_cpp_view=end - start < total,
                )
                spec = StageModelSpec(
                    model_name="physical", layer_start=start, layer_end=end, total_layers=total, threads=4,
                    artifact_identity=package.artifact_identity, stage_package_identity=package.package_identity,
                    canonical_model_source=package.model_source, canonical_model_revision=package.model_revision,
                )
                runners.append(build_native_gguf_stage_runner(
                    spec, NativeGgufRuntimeConfig(str(package.root), package.package_id, llama_cpp=config),
                ))
            single, head, tail = runners
            self.assertEqual(len(list((root / "views").iterdir())), 1)  # only the complete model needed a copy
            try:
                prompt = torch.tensor([[1, 9690, 198, 2683, 359, 253, 5356, 5646, 11173, 3365, 3511, 308]])
                if compact_cpu:
                    prompt = prompt.repeat(1, 6)[:, :64].contiguous()
                for runner in runners:
                    runner.begin(0)
                _, token = single.forward_ids_with_tokens(0, prompt, token_mode="last")
                reference = [token]
                for _ in range(23):
                    _, token = single.forward_ids_with_tokens(0, torch.tensor([[token]]), token_mode="last")
                    reference.append(token)
                _, token = tail.forward_hidden(0, head.forward_ids(0, prompt), token_mode="last")
                split = [token]
                for _ in range(23):
                    _, token = tail.forward_hidden(0, head.forward_ids(0, torch.tensor([[token]])), token_mode="last")
                    split.append(token)
                self.assertEqual(split, reference)

                for runner in (head, tail):
                    runner.truncate(0, prompt.shape[1])
                waves: list[int] = []
                for start in range(0, 23, 17):
                    chunk = torch.tensor([reference[start:min(start + 17, 23)]])
                    _, tokens = tail.forward_hidden(0, head.forward_ids(0, chunk), token_mode="all")
                    waves.extend(tokens)
                self.assertEqual(waves, reference[1:])
                self.assertEqual(head.sequence_length(0), prompt.shape[1] + 23)

                # The scores that draw a word are those behind the likeliest one.
                for runner in runners:
                    runner.truncate(0, prompt.shape[1])
                chunk = torch.tensor([reference[:6]])
                scores = tail.forward_scores(0, head.forward_ids(0, chunk), all_rows=True)
                self.assertEqual(scores.argmax(axis=1).tolist(), reference[1:7])
                self.assertTrue(np.array_equal(scores, single.forward_scores(0, chunk, all_rows=True)))
                last = tail.forward_scores(0, head.forward_ids(0, torch.tensor([[reference[6]]])))
                self.assertEqual((last.shape[0], int(last.argmax())), (1, reference[7]))

                # A complete model reads a long prompt in chunks, like a route.
                single.end(0)
                single.begin(0)
                rest = read_chunks(single, 0, prompt, chunk=5)
                self.assertLess(rest.shape[1], prompt.shape[1])
                self.assertEqual(single.forward_ids_with_tokens(0, rest)[1], reference[0])
            finally:
                for runner in runners:
                    runner.close()
            for runner in runners:
                self.assertIsNotNone(runner._process.poll())
                self.assertTrue(runner._process.stdin.closed and runner._process.stdout.closed)


if __name__ == "__main__":
    unittest.main()
