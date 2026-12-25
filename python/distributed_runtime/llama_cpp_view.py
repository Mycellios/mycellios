"""The GGUF that llama.cpp loads for a stage, and how to read or derive it.

llama.cpp needs a self-contained model, and a stage only owns the tensors of its
range. So the view planned here:

* renames ``blk.N`` to ``blk.(N - layer_start)`` and rewrites the block count;
* adds a copy of the last block to every non-tail stage. llama.cpp exposes the
  residual stream only as the *input* of a block, so the extra block's input is
  the stage output. It is computed and discarded;
* declares no tokenizer (``tokenizer.ggml.model = none``) with the vocabulary
  size the stage needs: the real size for the head and the tail, one for a
  middle stage, whose token embedding is never read;
* supplies the tensors llama.cpp requires but the stage does not use: a unit
  ``output_norm`` for non-tail stages, a one-row token embedding for middle
  stages and, for a tail stage whose model has a separate output matrix, a
  token embedding copied from that matrix (same shape and type).

A package made for llama.cpp has the view as its weights: the node keeps them
once, and what it verifies at every start is what llama.cpp reads. A package with
the original names (``native_gguf.py``) also serves the other executors. Its view
is a second copy, a cache derived from verified bytes. The name of that file binds
the package id and this module's view version, and it is rebuilt when missing.
"""

from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import struct
import uuid

from .native_gguf import (
    GgufDocument,
    GgufMetadata,
    GgufTensor,
    NativeGgufError,
    NativeGgufStagePackage,
    NATIVE_GGUF_STAGE_WEIGHTS,
    StageTensor,
    copy_from,
    parse_gguf,
    write_gguf,
)

LLAMA_CPP_VIEW_VERSION = 1
_GGML_TYPE_F32 = 0
_GGUF_STRING = 8
_GGUF_UINT32 = 4


@dataclass(frozen=True, slots=True)
class LlamaCppView:
    path: Path
    block_count: int
    output_block: int | None
    vocabulary_size: int
    kv_bytes_per_token: int | None = None

    @property
    def tail(self) -> bool:
        return self.output_block is None


def llama_cpp_view_path(package: NativeGgufStagePackage, cache_root: str | os.PathLike[str]) -> Path:
    return Path(cache_root) / f"{package.package_id}-v{LLAMA_CPP_VIEW_VERSION}.gguf"


def ensure_llama_cpp_view(package: NativeGgufStagePackage, cache_root: str | os.PathLike[str]) -> LlamaCppView:
    """Return the view for ``package``: its own weights, or a copy written atomically when missing."""

    source = parse_gguf(package.root / NATIVE_GGUF_STAGE_WEIGHTS)
    return _ensure_view_from_inspection(package, source, cache_root)


def _ensure_view_from_inspection(
    package: NativeGgufStagePackage, source: GgufDocument, cache_root: str | os.PathLike[str],
) -> LlamaCppView:
    """Consume the authenticated header immediately, never across launches."""

    if source.path != package.root / NATIVE_GGUF_STAGE_WEIGHTS or source.file_sha256 != package.stage_gguf_sha256:
        raise NativeGgufError("native GGUF stage weights differ from the sealed package")
    stage = {"layer_start": package.layer_start, "layer_end": package.layer_end, "total_layers": package.total_layers}
    if package.llama_cpp_view:
        return read_view(source, **stage)
    destination = llama_cpp_view_path(package, cache_root)
    plan, metadata, view = plan_view(source, destination, **stage)
    if not destination.is_file():
        destination.parent.mkdir(parents=True, exist_ok=True)
        temporary = destination.with_name(f".{destination.name}.{uuid.uuid4().hex}.tmp")
        try:
            write_gguf(
                temporary, metadata, plan, version=source.version, alignment=source.alignment,
                copy=copy_from(source.path),
            )
            os.replace(temporary, destination)
        finally:
            if temporary.exists():
                temporary.unlink()
    return view


def read_view(source: GgufDocument, *, layer_start: int, layer_end: int, total_layers: int) -> LlamaCppView:
    """Describe a file that is already the view of a range."""

    architecture = source.architecture
    metadata = source.metadata_map()
    layers = layer_end - layer_start
    output_block = None if layer_end == total_layers else layers
    block_count = layers if output_block is None else layers + 1
    by_name = {tensor.name: tensor for tensor in source.tensors}
    blocks = {int(name.split(".", 2)[1]) for name in by_name if name.startswith("blk.")}
    embedding = by_name.get("token_embd.weight")
    if (
        embedding is None
        or "output_norm.weight" not in by_name
        or blocks != set(range(block_count))
        or metadata.get(f"{architecture}.block_count") != block_count
        or metadata.get(f"{architecture}.vocab_size") != embedding.dimensions[1]
        or metadata.get("mycellios.llama_cpp_view.version") != LLAMA_CPP_VIEW_VERSION
    ):
        raise NativeGgufError("native GGUF stage is not the llama.cpp view of its range")
    return LlamaCppView(
        source.path, block_count, output_block, embedding.dimensions[1], _kv_bytes_per_token(source, layers),
    )


def plan_view(
    source: GgufDocument, destination: Path, *, layer_start: int, layer_end: int, total_layers: int,
) -> tuple[list[StageTensor], list[GgufMetadata], LlamaCppView]:
    """What to write in ``destination`` for a stage that has the original names."""

    architecture = source.architecture
    hidden = source.metadata_map().get(f"{architecture}.embedding_length")
    if not isinstance(hidden, int) or hidden < 1:
        raise NativeGgufError("GGUF embedding length is missing")
    head = layer_start == 0
    tail = layer_end == total_layers
    layers = layer_end - layer_start
    by_name = {tensor.name: tensor for tensor in source.tensors}

    planned: list[StageTensor] = []

    def copy(tensor: GgufTensor, name: str | None = None) -> None:
        planned.append(StageTensor.copy_of(tensor, name))

    def synthetic(name: str, dimensions: tuple[int, ...], values: list[float]) -> None:
        payload = struct.pack(f"<{len(values)}f", *values)
        planned.append(StageTensor(name, dimensions, _GGML_TYPE_F32, len(payload), payload=payload))

    blocks: dict[int, list[GgufTensor]] = {}
    for tensor in source.tensors:
        if tensor.name.startswith("blk."):
            index = int(tensor.name.split(".", 2)[1])
            if not layer_start <= index < layer_end:
                raise NativeGgufError("native GGUF stage holds a block outside its range")
            blocks.setdefault(index, []).append(tensor)
    if sorted(blocks) != list(range(layer_start, layer_end)):
        raise NativeGgufError("native GGUF stage blocks are not contiguous")

    # Token embedding and vocabulary.
    token_embedding = by_name.get("token_embd.weight")
    output = by_name.get("output.weight")
    if head or (tail and token_embedding is not None):
        if token_embedding is None:
            raise NativeGgufError("head stage lacks token_embd.weight")
        copy(token_embedding)
        vocabulary = token_embedding.dimensions[1]
    elif tail:
        if output is None:
            raise NativeGgufError("tail stage lacks both output.weight and token_embd.weight")
        copy(output, "token_embd.weight")
        vocabulary = output.dimensions[1]
    else:
        synthetic("token_embd.weight", (hidden, 1), [0.0] * hidden)
        vocabulary = 1

    for tensor in source.tensors:
        if tensor.name.startswith("rope_freqs."):
            copy(tensor)

    for index in range(layer_start, layer_end):
        for tensor in blocks[index]:
            suffix = tensor.name.split(".", 2)[2]
            copy(tensor, f"blk.{index - layer_start}.{suffix}")
    output_block: int | None = None
    block_count = layers
    if not tail:
        output_block = layers
        for tensor in blocks[layer_end - 1]:
            suffix = tensor.name.split(".", 2)[2]
            copy(tensor, f"blk.{layers}.{suffix}")
        block_count = layers + 1
        synthetic("output_norm.weight", (hidden,), [1.0] * hidden)
    else:
        norm = by_name.get("output_norm.weight")
        if norm is None:
            raise NativeGgufError("tail stage lacks output_norm.weight")
        copy(norm)
        if output is not None and token_embedding is not None:
            copy(output)

    metadata = [
        entry for entry in source.metadata
        if entry.key not in (f"{architecture}.block_count", f"{architecture}.vocab_size")
        and not entry.key.startswith("tokenizer.")
    ]
    metadata.extend((
        GgufMetadata(f"{architecture}.block_count", _GGUF_UINT32, block_count),
        GgufMetadata(f"{architecture}.vocab_size", _GGUF_UINT32, vocabulary),
        GgufMetadata("tokenizer.ggml.model", _GGUF_STRING, "none"),
        GgufMetadata("mycellios.llama_cpp_view.version", _GGUF_UINT32, LLAMA_CPP_VIEW_VERSION),
    ))
    view = LlamaCppView(destination, block_count, output_block, vocabulary, _kv_bytes_per_token(source, layers))
    return planned, metadata, view


def _kv_bytes_per_token(source: GgufDocument, layers: int) -> int | None:
    """What each token takes in the layers of the stage.

    It comes from verified metadata instead of rereading and hashing a multi-GiB
    package for each performance challenge. The extra output block is budgeted
    separately.
    """

    architecture = source.architecture
    metadata = source.metadata_map()
    hidden = metadata.get(f"{architecture}.embedding_length")
    heads = metadata.get(f"{architecture}.attention.head_count")
    kv_heads = metadata.get(f"{architecture}.attention.head_count_kv", heads)
    if type(heads) is int and heads > 0 and type(kv_heads) is int and kv_heads > 0 and type(hidden) is int:
        key = metadata.get(f"{architecture}.attention.key_length", hidden // heads)
        value = metadata.get(f"{architecture}.attention.value_length", key)
        if type(key) is int and key > 0 and type(value) is int and value > 0:
            return 2 * kv_heads * (key + value) * layers
    return None
