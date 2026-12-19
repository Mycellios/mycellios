"""Choose and exercise one private LFM2 route. No enrollment or paid fallback."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import ipaddress
import json
import math
from pathlib import Path
import re
import secrets
from statistics import median
import sys
import time

import torch

from .device import TorchExecutionDevice, resolve_torch_execution_device
from .engine import PipelineEngineConfig
from .magnitude_disk import Lfm2DiskPlan
from .magnitude_lfm2 import Lfm2Layout, StageMemory, context_limit, probe_directml
from .magnitude_trial import DISK_CHUNK_TOKENS, PROMPT, REFERENCE_CHUNK_TOKENS, REFERENCES, run_trial, trial_config
from .model import StageModelSpec
from .native_gguf import (
    GgufDocument, NativeGgufStagePackage, inspect_native_gguf_stage,
)
from .native_gguf_runtime import NativeGgufRuntimeConfig
from .protocol import TensorCodec
from .stage import StageProcessConfig, run_stage_process
from .stage_cli import JsonMetricSink


READY_SECONDS = 300
FULL, HEAD, TAIL = range(16), range(8), range(8, 16)


def _read(path: Path) -> dict:
    with path.open("rb") as stream:
        data = stream.read(65537)
    if len(data) > 65536:
        raise ValueError("oversized trial record")
    record = json.loads(data)
    if not isinstance(record, dict):
        raise ValueError("invalid trial record")
    return record


def _validate_package_id(value: str) -> None:
    if not isinstance(value, str) or not re.fullmatch(r"[a-f0-9]{64}", value):
        raise ValueError("expected a pinned LFM2 package ID")


def _inspect(binding: tuple[str, str], layers: range) -> tuple[NativeGgufStagePackage, Lfm2Layout, GgufDocument]:
    path, expected_id = binding
    _validate_package_id(expected_id)
    package, doc = inspect_native_gguf_stage(
        path, expected_package_id=expected_id, expected_layer_start=layers.start,
        expected_layer_end=layers.stop, expected_total_layers=16,
    )
    if package.architecture != "lfm2" or package.model_source not in REFERENCES:
        raise ValueError("expected a pinned dense LFM2 stage")
    layout = Lfm2Layout.from_document(doc, 16)
    if {t.name: t.torch_shape for t in doc.tensors} != layout.shapes(layers):
        raise ValueError("LFM2 stage tensor layout mismatch")
    return package, layout, doc


def _median_ms(record: dict, package: NativeGgufStagePackage, device: TorchExecutionDevice, weights: int) -> float:
    """Treat operator-provided timings only as preferences. Never trust a summary field."""
    observed = record["observed"]
    stage, = observed["stages"]
    execution = stage["execution"]
    rows = record["samples"]
    if not (
        record["model"] == package.model_source and record["identity"] == package.artifact_identity
        and record["packageId"] == package.package_id and record["route"] == "single-stage"
        and record["torch"] == str(torch.__version__) and record["threads"] == 2
        and record["prefillChunkTokens"] == REFERENCE_CHUNK_TOKENS and record["promptTokens"] == len(PROMPT)
        and record["generatedTokens"] == len(REFERENCES[package.model_source])
        and type(record["warmups"]) is int and record["warmups"] == 1
        and isinstance(rows, list) and 3 <= len(rows) <= 20 and record["verifiedGenerations"] == len(rows) + 1
        and observed["requested_device"] == execution["requested_device"] == device.requested
        and observed["total_stage_count"] == observed["observed_stage_count"] == 1
        and stage["stage"] == 0 and stage["layer_end"] == 16
        and "disk" not in execution and execution["executor"] == "magnitude-lfm2" and execution["precision"] == "float32"
        and execution["backend"] == device.backend and execution["device_name"] == device.name
        and execution["device"] == str(device.device) and execution["accelerated"] is device.accelerated
        and execution["weight_bytes"] == weights and execution["activeRequests"] == execution["historyBytes"] == 0
    ):
        raise ValueError("timing does not match this model, workload and device")
    for row in rows:
        first, rate, total = row["firstTokenMs"], row["decodeTokensPerSecond"], row["totalMs"]
        if not all(type(v) in (int, float) and 0 < v < 1e9 for v in (first, rate, total)):
            raise ValueError("invalid LFM2 timing sample")
        expected = first + (record["generatedTokens"] - 1) * 1000 / rate
        if not math.isclose(total, expected, abs_tol=0.001):
            raise ValueError("inconsistent LFM2 timing sample")
    return median(row["totalMs"] for row in rows)


def _private_ip(value: str) -> str:
    ip = ipaddress.IPv4Address(value)
    allowed = ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "127.0.0.0/8")
    if not any(ip in ipaddress.IPv4Network(net) for net in allowed):
        raise ValueError("the LFM2 trial requires a private IPv4 link")
    return str(ip)


@dataclass(frozen=True)
class Peer:
    root: str
    host: str
    port: int
    package_id: str

    def __post_init__(self):
        _private_ip(self.root)
        _private_ip(self.host)
        _validate_package_id(self.package_id)
        if type(self.port) is not int or not 1 <= self.port <= 65535:
            raise ValueError("expected a nonzero tail port")

    def fields(self) -> dict:
        return {"root": self.root, "host": self.host, "port": self.port, "packageId": self.package_id}


def _check_tail(record: dict, peer: Peer, identity: str, memory: StageMemory) -> int:
    generation = record["generation"]
    ready = record["readyAt"]
    if not (
        record["schema"] == "magnitude-tail/1" and record["peer"] == peer.fields()
        and record["identity"] == identity and record["layers"] == [8, 16] and record["codec"] == "fp16"
        and type(generation) is int and 0 < generation < 2**63
        and type(ready) is int and 0 <= time.time() - ready < READY_SECONDS
        and record["backend"] in ("cpu", "directml")
        and record["weightBytes"] == memory.weights and record["requiredBytes"] == memory.required
        and type(record["availableBytesAtAdmission"]) is int and memory.required <= record["availableBytesAtAdmission"]
    ):
        raise ValueError("stale or mismatched LFM2 tail")
    return generation


class _TailReady(JsonMetricSink):
    """Publish a single operator-local receipt only after loading and binding the listener."""

    def __init__(self, path: Path, peer: Peer, package: NativeGgufStagePackage, generation: int):
        super().__init__(None)
        self.output = path
        self.peer = peer
        self.package = package
        self.generation = generation
        self.execution = None

    def put_startup(self, value: dict) -> None:
        if value["event"] == "stage_runtime_ready":
            self.execution = value["execution"]
        super().put_startup(value)

    def set(self) -> None:
        execution = self.execution
        if not execution or execution["executor"] != "magnitude-lfm2":
            raise RuntimeError("missing LFM2 stage startup evidence")
        record = {
            "schema": "magnitude-tail/1", "identity": self.package.artifact_identity,
            "peer": self.peer.fields(), "generation": self.generation,
            "layers": [8, 16], "codec": "fp16", "readyAt": int(time.time()),
            "backend": execution["backend"], "weightBytes": execution["weight_bytes"],
            "executorId": execution["executorId"],
            "requiredBytes": execution["requiredBytes"],
            "availableBytesAtAdmission": execution["availableBytesAtAdmission"],
        }
        with self.output.open("x", encoding="utf-8") as stream:
            json.dump(record, stream, allow_nan=False)
        print("stage_ready", file=sys.stderr, flush=True)


def serve_tail(path: str, peer: Peer, device: str, limit: int, ready_file: Path) -> None:
    package, _, _ = _inspect((path, peer.package_id), TAIL)
    generation = secrets.randbelow(2**63 - 1) + 1
    event = _TailReady(ready_file, peer, package, generation)
    spec = StageModelSpec(
        "sealed-native-gguf", 8, 16, 16, 2, artifact_identity=package.artifact_identity,
        canonical_model_source=package.model_source, canonical_model_revision=package.model_revision,
        stage_package_identity=package.package_identity,
    )
    config = StageProcessConfig(
        spec=spec, pipeline_id=int(package.artifact_identity[7:23], 16), deployment_generation=generation,
        listen_host=peer.host, listen_port=peer.port, return_host=peer.root, return_port=0,
        next_host=None, next_port=None, next_layer_end=None, codec=TensorCodec.FP16,
        one_way_delay_ms=0, bandwidth_mbps=0, device=device, connect_timeout_seconds=READY_SECONDS,
        native_gguf=NativeGgufRuntimeConfig(
            str(package.root), package.package_id, magnitude_lfm2=True, magnitude_memory_bytes=limit,
        ),
    )
    run_stage_process(config, event, event)


@dataclass(frozen=True)
class Selection:
    report: dict
    package: NativeGgufStagePackage | None = None
    config: PipelineEngineConfig | None = None


def select_route(
    *, limit: int, full: tuple[str, str] | None = None, head: tuple[str, str] | None = None,
    allow_directml: bool = False, allow_disk: bool = False, timings: tuple[Path, ...] = (),
    peer: Peer | None = None, ready_file: Path | None = None, disk_context_tokens: int | None = None,
) -> Selection:
    """Choose locally first. A dry run never opens a connection or loads model weights."""
    if type(limit) is not int or limit <= 0:
        raise ValueError("expected a positive memory budget")
    if not full and not head:
        raise ValueError("provide a complete package or a head package")
    if (peer is None) != (ready_file is None) or (peer and not head):
        raise ValueError("external route requires a head, explicit peer and ready file")
    if timings and not full:
        raise ValueError("timings require a complete package")
    if allow_disk and (not full or peer):
        raise ValueError("disk paging requires a full local package without an external peer")
    if disk_context_tokens is not None and not allow_disk:
        raise ValueError("disk context requires --allow-disk")
    disk_context = context_limit(disk_context_tokens)
    full_package = head_package = None
    if full:
        full_package, layout, full_doc = _inspect(full, FULL)
    if head:
        head_package, head_layout, _ = _inspect(head, HEAD)
        if full_package and (full_package.artifact_identity != head_package.artifact_identity or layout != head_layout):
            raise ValueError("LFM2 full and head packages differ")
        layout = head_layout
    package = full_package or head_package
    full_memory, head_memory, tail_memory = (layout.memory(layers) for layers in (FULL, HEAD, TAIL))
    candidates = {}
    report = {
        "model": package.model_source, "identity": package.artifact_identity, "limitBytes": limit,
        "fullRequiredBytes": full_memory.required, "headRequiredBytes": head_memory.required,
        "tailRequiredBytes": tail_memory.required, "local": candidates,
    }
    cpu = resolve_torch_execution_device("cpu")
    devices = {"cpu": cpu}
    if allow_directml and full_package:
        try:
            devices["directml"] = resolve_torch_execution_device("directml")
        except (ImportError, OSError, RuntimeError):
            candidates["directml"] = {"eligible": False, "reason": "unavailable"}

    for name, device in devices.items():
        try:
            available = full_memory.available(device, limit)
            fits = bool(full_package) and full_memory.required <= available
            if fits and device.accelerated:
                probe_directml(device.device)
        except (OSError, RuntimeError):
            candidates[name] = {"eligible": False, "reason": "probe_failed"}
            continue
        candidates[name] = {
            "eligible": fits, "availableBytes": available,
            "reason": "fits" if fits else "insufficient_memory" if full_package else "no_full_package",
        }
    seen = set()
    for path in timings:
        record = _read(path)
        name = record["observed"]["requested_device"]
        if name not in ("cpu", "directml") or (name == "directml" and not allow_directml):
            raise ValueError("timing requires an allowed local device")
        if name in seen:
            raise ValueError("duplicate timing for a device")
        seen.add(name)
        if name not in devices:
            continue
        candidates[name]["medianMs"] = _median_ms(record, full_package, devices[name], full_memory.weights)

    eligible = [name for name, entry in candidates.items() if entry["eligible"]]
    if eligible:
        # Only compare like-for-like measured runs. CPU wins ties and cold starts.
        measured = all("medianMs" in candidates[name] for name in eligible)
        chosen = min(eligible, key=lambda name: candidates[name]["medianMs"]) if measured else eligible[0]
        return Selection(
            {**report, "route": "single-stage", "device": chosen,
             "reason": "measured_latency" if measured and len(eligible) > 1 else "local_fit"},
            full_package, trial_config(full_package, chosen, limit=limit),
        )

    if allow_disk:
        if disk_context < len(PROMPT) + len(REFERENCES[full_package.model_source]):
            raise ValueError("LFM2 disk context is too short for the trial prompt and output")
        disk_memory = layout.memory(FULL, context_tokens=disk_context)
        available = candidates["cpu"].get("availableBytes", 0)
        plan = Lfm2DiskPlan.build(
            full_doc, reserve=disk_memory.histories + disk_memory.workspace, available=available,
        )
        report["disk"] = {
            "requiredBytes": plan.required, "availableBytes": available,
            "maxContextTokens": disk_context, "reservedHistoryBytes": disk_memory.histories,
            "residentLayers": plan.prefix, "streamedLayers": len(plan.streamed),
            "compressedBufferLimitBytes": plan.buffer_bytes, "prefillChunkTokens": DISK_CHUNK_TOKENS,
        }
        if available < plan.required:
            return Selection({**report, "route": None, "reason": "insufficient_disk_stage_memory"})
        return Selection(
            {**report, "route": "disk-backed-cpu", "device": "cpu", "reason": "disk_fit"},
            full_package, trial_config(
                full_package, "cpu", limit=limit, disk_prefix=plan.prefix, disk_context_tokens=disk_context_tokens,
            ),
        )

    if head_memory.required > head_memory.available(cpu, limit):
        return Selection({**report, "route": None, "reason": "insufficient_head_memory"})
    if not head_package:
        return Selection({**report, "route": None, "reason": "need_head_package"})
    if not peer:
        return Selection({**report, "route": None, "reason": "need_ready_tail"})

    record = _read(ready_file)
    generation = _check_tail(record, peer, head_package.artifact_identity, tail_memory)
    config = trial_config(
        head_package, "cpu", limit=limit, tail_host=peer.host, tail_port=peer.port,
        root_host=peer.root, generation=generation,
    )
    return Selection(
        {**report, "route": "external-tail-fp16", "device": "cpu", "tailDevice": record["backend"],
         "tailAvailableBytesAtAdmission": record["availableBytesAtAdmission"], "reason": "split_fit",
         "tailExecutorId": record.get("executorId"), "hiddenSize": layout.hidden_size},
        head_package, config,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("plan", "run", "tail"):
        sub = commands.add_parser(name)
        tail = name == "tail"
        sub.add_argument("--memory-mib", type=int, required=True, help="operator budget on this host")
        sub.add_argument("--root-host", required=tail)
        sub.add_argument("--tail-host", required=tail)
        sub.add_argument("--tail-port", type=int, required=tail)
        sub.add_argument("--tail-id", required=tail)
        sub.add_argument("--ready-file", type=Path, required=tail)
        if tail:
            sub.add_argument("--package", required=True)
            sub.add_argument("--device", choices=("cpu", "directml"), default="cpu")
        else:
            sub.add_argument("--full", nargs=2, metavar=("PATH", "ID"))
            sub.add_argument("--head", nargs=2, metavar=("PATH", "ID"))
            sub.add_argument("--allow-directml", action="store_true")
            sub.add_argument("--allow-disk", action="store_true", help="allow CPU paging from the local full GGUF")
            sub.add_argument("--disk-context-tokens", type=int,
                             help="cap prompt plus output for paged CPU only (default 2048)")
            sub.add_argument("--timing", type=Path, action="append", default=[])
            if name == "run":
                sub.add_argument("--runs", type=int, choices=range(3, 21), default=3)
    args = parser.parse_args(argv)
    if args.memory_mib <= 0:
        parser.error("memory budget must be positive")
    limit = args.memory_mib << 20
    fields = (args.root_host, args.tail_host, args.tail_port, args.tail_id, args.ready_file)
    if any(value is not None for value in fields) and not all(fields):
        parser.error("provide both hosts, the tail port and ID, and the ready file together")
    try:
        peer = Peer(*fields[:4]) if args.ready_file else None
        if args.command == "tail":
            serve_tail(args.package, peer, args.device, limit, args.ready_file)
            return 0
        selection_started = time.perf_counter()
        selected = select_route(
            limit=limit, full=args.full, head=args.head, allow_directml=args.allow_directml,
            allow_disk=args.allow_disk, disk_context_tokens=args.disk_context_tokens,
            timings=args.timing, peer=peer, ready_file=args.ready_file,
        )
        if args.command == "plan" or selected.config is None:
            print(json.dumps(selected.report, allow_nan=False))
            return 0 if selected.config or args.command == "plan" else 2
        result = run_trial(selected.package, selected.config, args.runs, selection_started=selection_started)
        if sys.platform == "linux":
            import resource
            result["peakProcessRssBytes"] = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024
        print(json.dumps({**result, "selection": selected.report}, allow_nan=False))
        return 0
    except (KeyError, TypeError, ValueError, OSError, RuntimeError) as error:
        print(f"LFM2 {args.command} failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
