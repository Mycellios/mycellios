"""Private Muse CPU probe. Run as a script without importing Torch."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import time

import numpy as np

import llama_cpp_executor as ex
import llama_cpp_runtime as rt


BUILD = "llama.cpp-b12613-ubuntu-x64"
# BOS followed by "1, 2, 3, 4, 5," in the Muse tokenizer.
PROMPT = [200000, 29, 24, 220, 30, 24, 220, 31, 24, 220, 32, 24, 220, 33, 24]


# "La capital de Francia es"
SPANISH = [200000, 3771, 7963, 336, 48541, 957]


def receive(peer, expected):
    status, kind, count, data = ex.read_response(peer.stdout)
    if status != ex.STATUS_OK or kind != expected:
        raise RuntimeError("invalid Muse worker response")
    if kind == ex.KIND_TOKENS:
        if count != 1 or len(data) != 4:
            raise RuntimeError("expected one Muse token")
        token = int(np.frombuffer(data, np.int32)[0])
        if not 0 <= token < 202048:
            raise RuntimeError("invalid Muse token")
        return token
    if kind == ex.KIND_JSON:
        return json.loads(data)


def request(peer, op, expected=ex.KIND_EMPTY, data=b""):
    ex.write_request(peer.stdin, op, 0, mode=ex.MODE_LAST, payload=data)
    return receive(peer, expected)


def check_prompt(local, peer, role):
    """Hash all vocabulary rows outside the timed run, before greedy selection."""
    local.stage.begin(0)
    try:
        if role == "tail":
            op, mode, seq, _, data = ex.read_request(sys.stdin.buffer)
            if (op, mode, seq, len(data)) != (ex.OP_HIDDEN, ex.MODE_ALL, 0, len(PROMPT) * 6656 * 4):
                raise ValueError("invalid Muse control frame")
            hidden = np.frombuffer(data, np.float32).reshape(len(PROMPT), 6656)
            output = local.stage.forward_hidden(0, hidden)
        else:
            output = local.stage.forward_tokens(0, PROMPT)
            if peer:
                ex.write_request(peer.stdin, ex.OP_HIDDEN, 0, mode=ex.MODE_ALL, payload=output.hidden.tobytes())
                return receive(peer, ex.KIND_JSON)["logits_sha256"]
        if output.logits.shape != (len(PROMPT), 202048) or not np.isfinite(output.logits).all():
            raise ValueError("invalid Muse control logits")
        return hashlib.sha256(output.logits.tobytes()).hexdigest()
    finally:
        local.stage.end(0)


def measure(local, peer, args, startup, digest, info):
    def forward(tokens):
        result = local._forward(0, np.array(tokens, np.int32), ex.MODE_LAST, chunk=1)
        if peer is None:
            return int(result[0])
        return request(peer, ex.OP_HIDDEN, ex.KIND_TOKENS, result.tobytes())

    for trial in range(args.trials):
        local.stage.begin(0)
        if peer:
            request(peer, ex.OP_BEGIN)
        start = time.monotonic()
        ids = [forward(SPANISH if args.spanish else PROMPT)]
        first = time.monotonic()
        while len(ids) < args.tokens and ids[-1] != 200001:
            ids.append(forward([ids[-1]]))
        elapsed = time.monotonic() - first
        local.stage.end(0)
        if peer:
            request(peer, ex.OP_END)
        print(json.dumps(dict(role=args.role, trial=trial, threads=args.threads, spanish=args.spanish,
                              startup_s=startup, first_s=first - start, decode_s=elapsed,
                              logits_sha256=digest, cpu=local.info()["cpu_variant"],
                              worker_cpu=info.get("cpu_variant"),
                              tokens_per_s=(len(ids)-1)/elapsed, ids=ids)), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--spanish", action="store_true")
    parser.add_argument("--threads", type=int, default=5)
    parser.add_argument("--tokens", type=int, default=24)
    parser.add_argument("--trials", type=int, default=1)
    parser.add_argument("role", choices=["full", "head", "tail"])
    parser.add_argument("model", type=Path)
    parser.add_argument("build_dir", type=Path)
    parser.add_argument("worker", nargs=argparse.REMAINDER, help="transport command for head only")
    args = parser.parse_args()
    if bool(args.worker) != (args.role == "head"):
        parser.error("only head requires a worker command")
    if not 2 <= args.tokens <= 496 or args.trials < 1 or args.threads < 1:
        parser.error("expected 2–496 tokens, positive trials and threads")
    start = time.monotonic()
    if args.role != "tail" and rt._sha256_file(args.model) != {
        "full": "ded20b3bb3e98b9872a53e6e4c59b4b2e4c77d793c9559ac5c534d415addeb91",
        "head": "8f3af2e0eb55e54c1eceb6e2c18851092f57d9305113ff2a925ed5b2a4ee2db5",
    }[args.role]:
        parser.error("unqualified Muse weights")
    local = ex._Executor(rt, dict(
        build=BUILD, build_dir=args.build_dir, view=args.model, head=args.role != "tail",
        output_layer=24 if args.role == "head" else None, muse_residual=args.role == "tail",
        gpu_layers=0, threads=args.threads, context_tokens=512, batch_tokens=64,
        max_sequences=1, compact_cpu=True, exact_window=1, self_test_positions=1,
    ))
    peer = None
    try:
        if args.role == "tail":
            ex._write_json(sys.stdout.buffer, ex.STATUS_OK, local.info())
            digest = check_prompt(local, None, args.role)
            ex._write_json(sys.stdout.buffer, ex.STATUS_OK, {"logits_sha256": digest})
            local.serve(sys.stdin.buffer, sys.stdout.buffer)
            return
        info = {}
        if args.worker:
            peer = subprocess.Popen(args.worker, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            info = receive(peer, ex.KIND_JSON)
            if (info["runtime_abi"] != local.info()["runtime_abi"] or not info["tail"] or info["layer_count"] != 28 or info["hidden_size"] != 6656
                    or info["vocabulary_size"] != 202048 or info["backend"] != "cpu"):
                raise RuntimeError("incompatible Muse worker")
        startup = time.monotonic() - start
        digest = check_prompt(local, peer, args.role)
        measure(local, peer, args, startup, digest, info)
        if peer:
            request(peer, ex.OP_CLOSE, ex.KIND_JSON)
            if peer.wait(timeout=15):
                raise RuntimeError("Muse worker failed to exit cleanly")
    finally:
        local.stage.close()
        if peer:
            if peer.poll() is None:
                peer.kill()
                peer.wait()
            peer.stdin.close()
            peer.stdout.close()


if __name__ == "__main__":
    main()
