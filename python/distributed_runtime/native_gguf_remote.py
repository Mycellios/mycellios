"""Build a native GGUF stage package from a remote GGUF, fetching only its tensors.

A requested model's GGUF can be many gigabytes, and each node needs only the
blocks of its stage. The coordinator publishes a *tensor manifest*, computed
once from the complete file: the artifact's SHA-256 and size, the SHA-256 of
its header and the offset, size and SHA-256 of every tensor. It also carries
the Hugging Face ``config.json`` the package seals.

A node then:

1. fetches the header with one HTTP range request and checks its hash;
2. parses it against the declared artifact size and checks that every tensor
   matches the manifest;
3. plans the package with ``build_native_gguf_stage``;
4. fetches only the tensors its stage needs, several ranges at a time, and
   writes them straight to their place. Each one is checked against its hash.

The result is byte-identical to a package built from the complete file: same
tensors, same metadata, same source identity. A package with anything that does
not match is never published, so a mirror or cache can serve the bytes without
being trusted.
"""

from __future__ import annotations

import argparse
from collections import deque
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import closing
from dataclasses import dataclass
import hashlib
from http.client import IncompleteRead
import io
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time
from typing import Any, BinaryIO, Callable, Iterator, Mapping, Sequence
import urllib.error
import urllib.request
import uuid

from .magnitude_profiles import LFM2_PROFILES
from .native_gguf import (
    CopyTensors,
    GgufDocument,
    GgufTensor,
    NativeGgufError,
    NativeGgufStagePackage,
    _canonical_json,
    build_native_gguf_stage,
    parse_gguf,
    parse_gguf_header,
    verify_native_gguf_stage,
)

TENSOR_MANIFEST_SCHEMA = "gdlp-gguf-tensor-manifest/1"
MAX_HEADER_BYTES = 256 * 1024 * 1024
MAX_MANIFEST_BYTES = 64 * 1024 * 1024
_FETCH_CHUNK = 8 * 1024 * 1024
_RANGE_BYTES = 32 * 1024 * 1024
_CONNECTIONS = 4

RangeFetcher = Callable[[int, int], bytes]
"""Return exactly ``length`` bytes starting at ``offset`` of the artifact."""


class TensorManifestError(NativeGgufError):
    """The remote artifact does not match its published tensor manifest."""


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def build_tensor_manifest(
    source_gguf: str | os.PathLike[str],
    config_source: str | os.PathLike[str],
) -> dict[str, Any]:
    """Describe a complete GGUF so nodes can fetch and verify any tensor alone."""

    document = parse_gguf(source_gguf)
    config_path = Path(config_source)
    if config_path.is_dir():
        config_path = config_path / "config.json"
    # The package seals the config file's exact bytes, so the manifest keeps
    # its original text rather than a re-serialized object.
    config_text = config_path.read_bytes().decode("utf-8")
    if not isinstance(json.loads(config_text), dict):
        raise TensorManifestError("model config must be a JSON object")
    with document.path.open("rb") as handle:
        header = handle.read(document.data_offset)
        tensors = []
        for tensor in sorted(document.tensors, key=lambda item: item.data_offset):
            handle.seek(tensor.data_offset)
            digest = hashlib.sha256()
            remaining = tensor.size_bytes
            while remaining:
                block = handle.read(min(_FETCH_CHUNK, remaining))
                if not block:
                    raise TensorManifestError(f"tensor {tensor.name!r} is truncated")
                digest.update(block)
                remaining -= len(block)
            tensors.append({
                "name": tensor.name,
                "offset": tensor.data_offset,
                "sizeBytes": tensor.size_bytes,
                "sha256": digest.hexdigest(),
            })
    without_id = {
        "schema": TENSOR_MANIFEST_SCHEMA,
        "source": {"sha256": document.file_sha256, "sizeBytes": document.path.stat().st_size},
        "header": {"sizeBytes": document.data_offset, "sha256": _sha256(header)},
        "architecture": document.architecture,
        "configText": config_text,
        "tensors": tensors,
    }
    return {**without_id, "manifestId": _sha256(_canonical_json(without_id))}


@dataclass(frozen=True, slots=True)
class TensorManifest:
    document: Mapping[str, Any]
    source_sha256: str
    source_size: int
    header_size: int
    header_sha256: str
    tensors: Mapping[str, Mapping[str, Any]]

    @property
    def manifest_id(self) -> str:
        return str(self.document["manifestId"])


def load_tensor_manifest(value: Mapping[str, Any], *, expected_manifest_id: str | None = None) -> TensorManifest:
    """Validate a manifest's shape and its content-addressed identity."""

    if not isinstance(value, Mapping) or value.get("schema") != TENSOR_MANIFEST_SCHEMA:
        raise TensorManifestError("tensor manifest schema is invalid")
    without_id = {key: item for key, item in value.items() if key != "manifestId"}
    manifest_id = _sha256(_canonical_json(without_id))
    if value.get("manifestId") != manifest_id:
        raise TensorManifestError("tensor manifest identity does not match its content")
    if expected_manifest_id is not None and manifest_id != expected_manifest_id:
        raise TensorManifestError("tensor manifest is not the expected one")
    source, header, tensors = value.get("source"), value.get("header"), value.get("tensors")
    if not isinstance(source, Mapping) or not isinstance(header, Mapping) or not isinstance(tensors, list):
        raise TensorManifestError("tensor manifest is incomplete")
    config_text = value.get("configText")
    try:
        config_valid = isinstance(config_text, str) and isinstance(json.loads(config_text), dict)
    except ValueError:
        config_valid = False
    if not config_valid:
        raise TensorManifestError("tensor manifest lacks a valid model config")
    source_size = _positive(source.get("sizeBytes"), "source size")
    header_size = _positive(header.get("sizeBytes"), "header size")
    if header_size > min(source_size, MAX_HEADER_BYTES):
        raise TensorManifestError("tensor manifest header size is invalid")
    by_name: dict[str, Mapping[str, Any]] = {}
    for entry in tensors:
        if not isinstance(entry, Mapping) or not isinstance(entry.get("name"), str):
            raise TensorManifestError("tensor manifest entry is invalid")
        offset = _non_negative(entry.get("offset"), "tensor offset")
        size = _positive(entry.get("sizeBytes"), "tensor size")
        if offset < header_size or offset + size > source_size:
            raise TensorManifestError(f"tensor {entry['name']!r} is outside the artifact")
        _digest(entry.get("sha256"))
        if entry["name"] in by_name:
            raise TensorManifestError(f"tensor {entry['name']!r} appears twice")
        by_name[entry["name"]] = entry
    return TensorManifest(
        document=value,
        source_sha256=_digest(source.get("sha256")),
        source_size=source_size,
        header_size=header_size,
        header_sha256=_digest(header.get("sha256")),
        tensors=by_name,
    )


def _copy_ranges(fetch: RangeFetcher, manifest: TensorManifest, connections: int) -> CopyTensors:
    """Write tensors of the artifact in its own order, each one checked against its hash."""

    def copy(output: BinaryIO, tensors: Sequence[tuple[GgufTensor, Sequence[int]]]) -> None:
        ordered = sorted(tensors, key=lambda item: item[0].data_offset)
        block = memoryview(b"")
        with closing(_read_ahead(fetch, _shared_ranges([tensor for tensor, _ in ordered]), connections)) as blocks:
            for tensor, places in ordered:
                digest = hashlib.sha256()
                output.seek(places[0])
                missing = tensor.size_bytes
                while missing:
                    block = block or memoryview(next(blocks))
                    part, block = block[:missing], block[missing:]
                    digest.update(part)
                    output.write(part)
                    missing -= len(part)
                if digest.hexdigest() != manifest.tensors[tensor.name]["sha256"]:
                    raise TensorManifestError(f"tensor {tensor.name!r} does not match the tensor manifest")
                for place in places[1:]:
                    _copy_within(output, places[0], place, tensor.size_bytes)

    return copy


def _shared_ranges(ordered: Sequence[GgufTensor]) -> Iterator[tuple[int, int]]:
    """Bounded ranges shared by adjacent tensors, never over a gap."""

    runs: list[tuple[int, int]] = []
    for tensor in ordered:
        start = runs.pop()[0] if runs and runs[-1][1] == tensor.data_offset else tensor.data_offset
        runs.append((start, tensor.data_offset + tensor.size_bytes))
    for start, end in runs:
        for offset in range(start, end, _RANGE_BYTES):
            yield offset, min(_RANGE_BYTES, end - offset)


def _read_ahead(fetch: RangeFetcher, ranges: Iterator[tuple[int, int]], connections: int) -> Iterator[bytes]:
    """The bytes of each range, in order, while the next ones are on their way."""

    with ThreadPoolExecutor(connections) as pool:
        waiting: deque[Future[bytes]] = deque()
        for offset, length in ranges:
            waiting.append(pool.submit(_fetch_exact, fetch, offset, length))
            if len(waiting) == connections:
                yield waiting.popleft().result()
        while waiting:
            yield waiting.popleft().result()


def _copy_within(file: BinaryIO, source: int, destination: int, size: int) -> None:
    for start in range(0, size, _FETCH_CHUNK):
        file.seek(source + start)
        block = file.read(min(_FETCH_CHUNK, size - start))
        file.seek(destination + start)
        file.write(block)


def build_remote_native_gguf_stage(
    fetch: RangeFetcher,
    manifest: TensorManifest,
    destination: str | os.PathLike[str],
    *,
    layer_start: int,
    layer_end: int,
    model_source: str,
    model_revision: str | None,
    total_layers: int | None = None,
    llama_cpp_view: bool = False,
    connections: int = _CONNECTIONS,
) -> NativeGgufStagePackage:
    """Fetch the header and this stage's tensors, verify them and build the package."""

    header = _fetch_exact(fetch, 0, manifest.header_size)
    if _sha256(header) != manifest.header_sha256:
        raise TensorManifestError("GGUF header does not match the tensor manifest")
    version, metadata, tensors, alignment, data_offset = parse_gguf_header(io.BytesIO(header), manifest.source_size)
    if data_offset != manifest.header_size:
        raise TensorManifestError("GGUF data section differs from the tensor manifest")
    if {tensor.name for tensor in tensors} != set(manifest.tensors):
        raise TensorManifestError("GGUF tensors differ from the tensor manifest")
    for tensor in tensors:
        entry = manifest.tensors[tensor.name]
        if entry["offset"] != tensor.data_offset or entry["sizeBytes"] != tensor.size_bytes:
            raise TensorManifestError(f"tensor {tensor.name!r} differs from the tensor manifest")

    if any(entry.key == "general.architecture" and entry.value == "lfm2" for entry in metadata):
        profile = LFM2_PROFILES.get(manifest.source_sha256)
        if not profile or manifest.manifest_id != profile.manifest_id:
            raise TensorManifestError("magnitude-lfm2 requires the pinned tensor manifest")

    target = Path(destination).expanduser().resolve()
    work = Path(tempfile.mkdtemp(prefix=".gguf-fetch-", dir=target.parent if target.parent.exists() else None))
    try:
        # The document has the identity of the complete artifact and the offsets
        # of its tensors. Only their header is here: the package gets the rest.
        artifact = work / "header.gguf"
        artifact.write_bytes(header)
        config = work / "config.json"
        config.write_bytes(str(manifest.document["configText"]).encode("utf-8"))
        document = GgufDocument(
            path=artifact.resolve(),
            version=version,
            metadata=metadata,
            tensors=tensors,
            alignment=alignment,
            data_offset=data_offset,
            file_sha256=manifest.source_sha256,
        )
        return build_native_gguf_stage(
            artifact,
            target,
            config_source=config,
            layer_start=layer_start,
            layer_end=layer_end,
            total_layers=total_layers,
            model_source=model_source,
            model_revision=model_revision,
            llama_cpp_view=llama_cpp_view,
            _source_document=document,
            _copy=_copy_ranges(fetch, manifest, connections),
        )
    finally:
        shutil.rmtree(work, ignore_errors=True)


def prepare_remote_native_gguf_stage(
    fetch: RangeFetcher,
    manifest: TensorManifest,
    destination: str | os.PathLike[str],
    *,
    layer_start: int,
    layer_end: int,
    model_source: str,
    model_revision: str | None,
    llama_cpp_view: bool = False,
    reuse_verified: bool = False,
) -> NativeGgufStagePackage:
    """Build a stage package, or reuse a verified one built from the same manifest.

    A cached package is reused only when it verifies and names the manifest's
    artifact, config, model coordinates and range. Anything else at the
    destination is discarded and rebuilt, so a damaged cache never runs.
    llama.cpp can also use a package made for any executor, with one more copy.
    """

    target = Path(destination).expanduser().resolve()
    if reuse_verified and target.exists():
        config_sha256 = _sha256(str(manifest.document["configText"]).encode("utf-8"))
        try:
            cached = verify_native_gguf_stage(target, expected_layer_start=layer_start, expected_layer_end=layer_end)
        except (NativeGgufError, OSError, ValueError):
            cached = None
        if cached is not None and (
            (llama_cpp_view or not cached.llama_cpp_view)
            and cached.source_gguf_sha256 == manifest.source_sha256
            and cached.config_sha256 == config_sha256
            and cached.model_source == model_source
            and cached.model_revision == model_revision
        ):
            return cached
        shutil.rmtree(target)
    return build_remote_native_gguf_stage(
        fetch, manifest, target,
        layer_start=layer_start, layer_end=layer_end,
        model_source=model_source, model_revision=model_revision,
        llama_cpp_view=llama_cpp_view,
    )


def fetch_tensor_manifest(
    url: str,
    *,
    expected_manifest_id: str,
    timeout_seconds: float = 60.0,
    max_bytes: int = MAX_MANIFEST_BYTES,
) -> TensorManifest:
    """Download a tensor manifest over HTTPS and accept only the pinned identity."""

    if not url.startswith("https://"):
        raise ValueError("tensor manifest URLs must use HTTPS")
    request = urllib.request.Request(url, headers={"User-Agent": "mycellios-node"})
    try:
        with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
            if not response.geturl().startswith("https://"):
                raise TensorManifestError("tensor manifest redirects must use HTTPS")
            if response.status != 200:
                raise TensorManifestError(f"tensor manifest request returned HTTP {response.status}")
            data = response.read(max_bytes + 1)
    except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
        raise TensorManifestError(f"tensor manifest request failed: {error}") from error
    if len(data) > max_bytes:
        raise TensorManifestError("tensor manifest is too large")
    try:
        document = json.loads(data.decode("utf-8"))
    except ValueError as error:
        raise TensorManifestError("tensor manifest is not JSON") from error
    return load_tensor_manifest(document, expected_manifest_id=expected_manifest_id)


def http_range_fetcher(url: str, *, timeout_seconds: float = 60.0, attempts: int = 3) -> RangeFetcher:
    """Fetch byte ranges over HTTPS, accepting only an exact 206 response."""

    if not url.startswith("https://"):
        raise ValueError("remote GGUF URLs must use HTTPS")

    def fetch(offset: int, length: int) -> bytes:
        last_error: Exception | None = None
        for attempt in range(attempts):
            request = urllib.request.Request(
                url,
                headers={"Range": f"bytes={offset}-{offset + length - 1}", "User-Agent": "mycellios-node"},
            )
            try:
                with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
                    if not response.geturl().startswith("https://"):
                        raise TensorManifestError("range redirects must use HTTPS")
                    if response.status != 206:
                        raise TensorManifestError(f"range request returned HTTP {response.status}")
                    interval, _, total = response.headers.get("Content-Range", "").partition("/")
                    if (interval != f"bytes {offset}-{offset + length - 1}"
                            or not (total == "*" or (total.isdecimal() and int(total) >= offset + length))):
                        raise TensorManifestError("range response has the wrong Content-Range")
                    data = response.read(length + 1)
                if len(data) < length:
                    raise IncompleteRead(data, length - len(data))
                if len(data) > length:
                    raise TensorManifestError("range response has the wrong length")
                return data
            except (urllib.error.URLError, TimeoutError, ConnectionError, IncompleteRead) as error:
                last_error = error
                if attempt + 1 < attempts:
                    time.sleep(min(8.0, 2.0 ** attempt))
        raise TensorManifestError(f"range request failed: {last_error}")

    return fetch


def file_range_fetcher(path: str | os.PathLike[str]) -> RangeFetcher:
    source = Path(path)

    def fetch(offset: int, length: int) -> bytes:
        with source.open("rb") as handle:
            handle.seek(offset)
            return handle.read(length)

    return fetch


def _fetch_exact(fetch: RangeFetcher, offset: int, length: int) -> bytes:
    data = fetch(offset, length)
    if not isinstance(data, (bytes, bytearray)) or len(data) != length:
        raise TensorManifestError("fetched range has the wrong length")
    return bytes(data)


def _positive(value: object, name: str) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or value < 1:
        raise TensorManifestError(f"tensor manifest {name} is invalid")
    return value


def _non_negative(value: object, name: str) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or value < 0:
        raise TensorManifestError(f"tensor manifest {name} is invalid")
    return value


def _digest(value: object) -> str:
    if not isinstance(value, str) or len(value) != 64 or any(char not in "0123456789abcdef" for char in value):
        raise TensorManifestError("tensor manifest digest is invalid")
    return value


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="GGUF tensor manifests and remote stage packages.")
    commands = parser.add_subparsers(dest="command", required=True)
    manifest_command = commands.add_parser("manifest", help="describe a complete local GGUF")
    manifest_command.add_argument("--source", required=True)
    manifest_command.add_argument("--config", required=True)
    manifest_command.add_argument("--output", required=True)
    fetch_command = commands.add_parser("fetch-stage", help="build one stage package from a remote GGUF")
    fetch_command.add_argument("--url", required=True)
    manifest_source = fetch_command.add_mutually_exclusive_group(required=True)
    manifest_source.add_argument("--manifest", help="local tensor manifest file")
    manifest_source.add_argument("--manifest-url", help="HTTPS URL of the tensor manifest")
    fetch_command.add_argument("--manifest-id", required=True)
    fetch_command.add_argument("--destination", required=True)
    fetch_command.add_argument("--layer-start", type=int, required=True)
    fetch_command.add_argument("--layer-end", type=int, required=True)
    fetch_command.add_argument("--model-source", required=True)
    fetch_command.add_argument("--model-revision")
    fetch_command.add_argument(
        "--llama-cpp-view", action="store_true", help="build the file that llama.cpp loads, for no other executor",
    )
    fetch_command.add_argument("--reuse-verified", action="store_true", help="keep a verified package already at the destination")
    args = parser.parse_args(argv)
    if args.command == "manifest":
        manifest = build_tensor_manifest(args.source, args.config)
        output = Path(args.output)
        temporary = output.with_name(f".{output.name}.{uuid.uuid4().hex}")
        temporary.write_text(json.dumps(manifest, sort_keys=True, separators=(",", ":")), encoding="utf-8")
        os.replace(temporary, output)
        print(json.dumps({"manifestId": manifest["manifestId"], "tensors": len(manifest["tensors"])}))
        return 0
    if args.manifest_url is not None:
        manifest = fetch_tensor_manifest(args.manifest_url, expected_manifest_id=args.manifest_id)
    else:
        manifest = load_tensor_manifest(
            json.loads(Path(args.manifest).read_text(encoding="utf-8")),
            expected_manifest_id=args.manifest_id,
        )
    package = prepare_remote_native_gguf_stage(
        http_range_fetcher(args.url),
        manifest,
        args.destination,
        layer_start=args.layer_start,
        layer_end=args.layer_end,
        model_source=args.model_source,
        model_revision=args.model_revision,
        llama_cpp_view=args.llama_cpp_view,
        reuse_verified=args.reuse_verified,
    )
    print(json.dumps(remote_stage_result(package)))
    return 0


def remote_stage_result(package: NativeGgufStagePackage) -> dict[str, Any]:
    """The JSON line the node's stage preparer reads after ``fetch-stage``."""

    return {
        "destination": str(package.root),
        "packageId": package.package_id,
        "packageIdentity": package.package_identity,
        "modelIdentity": package.artifact_identity,
        "layerStart": package.layer_start,
        "layerEnd": package.layer_end,
        "totalLayers": package.total_layers,
        "weightsSizeBytes": (package.root / "native-stage.gguf").stat().st_size,
    }


if __name__ == "__main__":
    sys.exit(main())
