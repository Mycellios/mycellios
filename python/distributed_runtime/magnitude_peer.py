"""Private LFM2-8B trial. Split selected experts over mutually authenticated TLS."""

from __future__ import annotations

import argparse
from collections import OrderedDict
import json
from pathlib import Path
import re
import socket
import ssl
import struct
import subprocess
import warnings

import torch

from .dense_tiering import available_host_memory_bytes
from .device import resolve_torch_execution_device
from .directml import video_memory_budget
from .magnitude_lfm2 import probe_directml
from .magnitude_moe import (
    DENSE_LAYERS, EXPERTS, EXPERT_WIDTH, LAYERS, LAYOUT, MIB, TOP_K, ExpertPager, ExpertPlan,
    _Pin, expert_projection, generate, inspect_model,
)
from .magnitude_route import _private_ip
from .magnitude_trial import PROMPT
from .native_gguf_disk_tiering import AuthenticatedGgufReader


# One sparse layer per exchange. Expert indices are bytes, rows are little-endian FP32.
# Both sides pin the exact same source. Never deserialize Python objects from the wire.
HEADER = struct.Struct("!BB")
RECEIPT = struct.Struct("!I")
WIDTH = LAYOUT.hidden_size
HELLO = b"mycellios-lfm2-experts/1 " + _Pin().stage_gguf_sha256.encode()
MAX_ROWS = 32 * TOP_K


def receive(stream, size):
    data = bytearray(size)
    view = memoryview(data)
    while view:
        count = stream.recv_into(view)
        if not count:
            raise ConnectionError("expert peer disconnected")
        view = view[count:]
    return data


def rows_from_wire(stream, count):
    rows = torch.frombuffer(receive(stream, count * WIDTH * 4), dtype=torch.float32).view(count, WIDTH)
    if not torch.isfinite(rows).all():
        raise ValueError("invalid expert activations")
    return rows


class RemoteExperts:
    def __init__(self, stream):
        self.stream = stream
        self.calls = self.rows = 0
        if receive(stream, len(HELLO)) != HELLO:
            raise ValueError("unexpected expert model or protocol")

    def evaluate(self, layer, x, indices):
        return self.submit(layer, x, indices)()

    def submit(self, layer, x, indices):
        groups = {}
        for index in indices.unique(sorted=True).tolist():
            if index % 2:
                groups[index] = torch.where(indices == index)[0]
        if not groups:
            return lambda: {}
        ids = bytes(i for i, tokens in groups.items() for _ in range(len(tokens)))
        rows = x[torch.cat(list(groups.values()))]
        self.stream.sendall(HEADER.pack(layer, len(ids)) + ids + rows.numpy().tobytes())

        def collect():
            output = rows_from_wire(self.stream, len(ids))
            self.rows += len(ids)
            self.calls += 1
            sizes = [len(tokens) for tokens in groups.values()]
            return dict(zip(groups, output.split(sizes), strict=True))

        return collect

    def finish(self):
        self.stream.sendall(HEADER.pack(0, 0))
        if not self.rows or receive(self.stream, RECEIPT.size) != RECEIPT.pack(self.rows):
            raise RuntimeError("missing or inconsistent expert receipt")


class DeviceExperts:
    """Encoded host cache backed by disk, plus whole decoded experts on the selected GPU."""

    def __init__(self, pager, device, gpu_bytes):
        self.pager, self.device = pager, device
        self.cache = OrderedDict()
        self.hits = self.uploads = 0
        self.size = 3 * WIDTH * EXPERT_WIDTH * 4
        # DirectML can lose the device well below the reported shared-memory
        # budget. Keep at most 64 triples and reuse the same allocations.
        self.slots = min(len(pager.plan.experts) // 2, gpu_bytes // self.size, 64)
        if device.accelerated:
            available, used = video_memory_budget(device.name)
            if self.slots < 1 or self.size * self.slots + 128 * MIB > available - used:
                raise RuntimeError("insufficient GPU memory for expert cache")
            probe_directml(device.device)
        elif gpu_bytes:
            raise ValueError("GPU cache requires DirectML")

    def project(self, layer, expert, rows):
        key = layer, expert
        if key in self.cache:
            self.pager.reader.check_cached_source()
            self.cache.move_to_end(key)
            self.hits += 1
            matrices = self.cache[key]
        else:
            matrices = self.pager.load(layer, expert)
            if self.device.accelerated:
                if len(self.cache) == self.slots:
                    _, recycled = self.cache.popitem(last=False)
                    for target, source in zip(recycled, matrices, strict=True):
                        target.copy_(source)
                    matrices = recycled
                else:
                    matrices = tuple(t.to(self.device.device) for t in matrices)
                self.cache[key] = matrices
                self.uploads += 1
        output = expert_projection(rows.to(self.device.device), matrices)
        if output.device.type != self.device.device.type:
            raise RuntimeError("unexpected expert compute device")
        return output.cpu()


@torch.no_grad()
def serve(stream, worker):
    stream.sendall(HELLO)
    total = 0
    for _ in range(2048 * (LAYERS - DENSE_LAYERS) + 1):
        layer, count = HEADER.unpack(receive(stream, HEADER.size))
        if layer == count == 0:
            if not total:
                raise ValueError("empty expert session")
            stream.sendall(RECEIPT.pack(total))
            return total
        if not DENSE_LAYERS <= layer < LAYERS or not 1 <= count <= MAX_ROWS:
            raise ValueError("invalid expert batch")
        indices = receive(stream, count)
        if any(index >= EXPERTS or index % 2 == 0 for index in indices) or indices != bytes(sorted(indices)):
            raise ValueError("unexpected expert assignment")
        rows = rows_from_wire(stream, count)
        output = torch.empty_like(rows)
        offset = 0
        for index in sorted(set(indices)):
            end = offset + indices.count(index)
            if end - offset > 32:
                raise ValueError("expert batch exceeds prefill")
            output[offset:end] = worker.project(layer, index, rows[offset:end])
            offset = end
        stream.sendall(output.numpy().tobytes())
        total += count
    raise ValueError("expert session exceeded its context")


def certificate_host(path: Path) -> str:
    """A paired worker's leaf certificate is the only discovery source."""
    result = subprocess.run(
        ["openssl", "x509", "-in", str(path), "-noout", "-ext", "subjectAltName"],
        check=True, capture_output=True, text=True, timeout=5,
    )
    addresses = re.findall(r"(?:^|,)\s*IP Address:([^,\s]+)", result.stdout.split("\n", 1)[-1])
    if len(addresses) != 1:
        raise ValueError("expected a single private IPv4 address in the trusted worker certificate")
    return _private_ip(addresses[0])


def tls_context(args):
    server = args.role == "worker"
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER if server else ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_3
    ctx.load_cert_chain(args.cert, args.key)
    ctx.load_verify_locations(cafile=args.trust)
    ctx.verify_mode = ssl.CERT_REQUIRED
    return ctx


def run_worker(args, ctx):
    device = resolve_torch_execution_device(args.device)
    gpu_bytes = args.gpu_mib * MIB
    # Reserve the accelerator allocation against host RAM as well for shared GPUs.
    plan = ExpertPlan.build(inspect_model(args.gguf), args.budget_mib * MIB - gpu_bytes,
                            args.cache_mib * MIB, 2048, worker_only=True)
    reader = AuthenticatedGgufReader(_Pin(), plan.document, plan.required_bytes)
    try:
        if plan.required_bytes + gpu_bytes > (available_host_memory_bytes() or 0):
            raise RuntimeError("insufficient shared memory for expert cache")
        worker = DeviceExperts(ExpertPager(plan, reader), device, gpu_bytes)
        with socket.socket() as listener:
            listener.bind((args.host, args.port))
            listener.settimeout(300)
            listener.listen(1)
            print("expert_ready", flush=True)
            rows = failures = completed = 0
            for _ in range(args.sessions):
                try:
                    raw, _ = listener.accept()
                except TimeoutError:
                    if not completed:
                        raise
                    break
                with raw:
                    raw.settimeout(30)
                    try:
                        with ctx.wrap_socket(raw, server_side=True) as stream:
                            stream.settimeout(180)
                            rows += serve(stream, worker)
                            completed += 1
                    except OSError:
                        failures += 1
                        if failures >= 4 or completed + failures == args.sessions:
                            raise
        return {"backend": device.backend, "rows": rows, "sessions": completed, "disconnects": failures,
                "gpuHits": worker.hits, "uploads": worker.uploads,
                "gpuSlots": worker.slots, **worker.pager.snapshot()}
    finally:
        reader.close()


def run_root(args, ctx):
    with socket.create_connection((args.host, args.port), timeout=30) as raw:
        raw.settimeout(180)
        with ctx.wrap_socket(raw, server_hostname=args.host) as stream:
            peer = RemoteExperts(stream)
            result = generate(args.gguf, tuple(args.prompt_ids), args.tokens, budget=args.budget_mib * MIB,
                              cache_bytes=args.cache_mib * MIB, peer=peer)
            peer.finish()
            return {**result, "remoteRows": peer.rows, "remoteBatches": peer.calls}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=("worker", "root"))
    parser.add_argument("--host", type=_private_ip, help="defaults to the worker certificate's private IP")
    parser.add_argument("--sessions", type=int, default=1, help="maximum worker connections including retries")
    parser.add_argument("--port", type=int, default=31863)
    for key in ("gguf", "cert", "key", "trust"):
        parser.add_argument("--" + key, type=Path, required=True)
    parser.add_argument("--budget-mib", type=int, required=True)
    parser.add_argument("--cache-mib", type=int, default=256)
    parser.add_argument("--gpu-mib", type=int, default=0)
    parser.add_argument("--device", choices=("cpu", "directml"), default="cpu")
    parser.add_argument("--tokens", type=int, default=4)
    parser.add_argument("--prompt-ids", type=int, nargs="+", default=PROMPT)
    args = parser.parse_args()
    if not 1 <= args.sessions <= 128 or (args.role == "root" and args.sessions != 1):
        parser.error("expected 1 to 128 worker connections")
    if not args.host:
        args.host = certificate_host(args.cert if args.role == "worker" else args.trust)
    if not 1 <= args.port <= 65535 or args.gpu_mib < 0:
        parser.error("invalid expert port or GPU budget")
    if args.role == "root" and (args.device != "cpu" or args.gpu_mib):
        parser.error("only the worker supports GPU placement")
    warnings.filterwarnings("error", message=".*fall back.*", category=UserWarning)
    torch.set_num_threads(2)
    result = (run_worker if args.role == "worker" else run_root)(args, tls_context(args))
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
