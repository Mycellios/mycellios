"""Offline fixed-workload timing for one full stage or one head and an external tail."""

from __future__ import annotations

import argparse
import json
import math
from statistics import median

import torch

from distributed_runtime.engine import (
    DistributedPipelineEngine, GenerationInput, LocalPipelineEngine, PipelineEngineConfig,
)
from distributed_runtime.native_gguf import verify_native_gguf_stage
from distributed_runtime.native_gguf_runtime import NativeGgufRuntimeConfig
from distributed_runtime.protocol import TensorCodec


# "The capital of France is" with BOS. Full-prefix Transformers Lfm2ForCausalLM
# greedy IDs, FP32 using decoded Q8_0 tensors, no KV cache or stage executor.
PROMPT = (1, 1098, 5706, 803, 4481, 856)
REFERENCES = {
    "hf://LiquidAI/LFM2.5-350M": (5242, 523, 941, 5271, 3869, 856, 4192, 906, 779, 1529, 2061, 3869),
    "hf://LiquidAI/LFM2.5-1.2B-Instruct": (5242, 523, 1311, 856, 779, 1529, 15666, 1069, 3771, 797, 4481, 810),
}


def measure(engine, reference: tuple[int, ...], runs: int) -> dict:
    if not 3 <= runs <= 20:
        raise ValueError("expected 3 to 20 samples")
    samples = []
    for index in range(runs + 1):
        request = GenerationInput(index + 1, torch.tensor([PROMPT]), len(reference))
        result, = engine.generate([request])
        if result.token_ids != reference or result.finish_reason != "length" or result.reused_kv_tokens:
            raise RuntimeError(f"LFM2 reference mismatch or reused history on generation {index}")
        if not all(math.isfinite(v) and v > 0 for v in (result.ttft_ms, result.tpot_ms, result.total_ms)):
            raise RuntimeError("invalid LFM2 timing")
        # tpot_ms averages only inter-token intervals. Prefill is separate.
        if index:
            samples.append({
                "firstTokenMs": result.ttft_ms,
                "decodeTokensPerSecond": 1000 / result.tpot_ms,
                "totalMs": result.total_ms,
            })
    return {
        "promptTokens": len(PROMPT), "generatedTokens": len(reference),
        "verifiedGenerations": runs + 1, "warmups": 1,
        "samples": samples,
        "median": {key: median(row[key] for row in samples) for key in samples[0]},
    }


def benchmark(args: argparse.Namespace) -> dict:
    remote = bool(args.tail_host)
    if remote != bool(args.tail_port) or remote != bool(args.root_host):
        raise ValueError("provide tail host, tail port and root host together")
    package = verify_native_gguf_stage(
        args.package, expected_package_id=args.package_id,
        expected_layer_start=0, expected_layer_end=8 if remote else 16, expected_total_layers=16,
    )
    if package.architecture != "lfm2" or package.model_source not in REFERENCES:
        raise ValueError("expected an authenticated LFM2 benchmark package")
    binding = NativeGgufRuntimeConfig(str(package.root), package.package_id, magnitude_lfm2=True)
    route = dict(
        model_name=str(package.root), codec=TensorCodec.FP16, threads_per_stage=2, device=args.device,
        prefill_chunk_tokens=3, max_active_sequences=1, root_batch_window_ms=0,
    )
    if remote:
        engine = DistributedPipelineEngine(PipelineEngineConfig(
            **route, boundaries=(0, 8, 16), native_gguf_stages=(binding, None),
            spawn_local_stages=False, first_stage_host=args.tail_host, first_stage_port=args.tail_port,
            return_bind_host=args.root_host, return_advertise_host=args.root_host, return_port=0,
            route_probe_interval_seconds=30, route_probe_timeout_seconds=10,
            startup_timeout_seconds=90, socket_timeout_seconds=60,
        ))
    else:
        engine = LocalPipelineEngine(PipelineEngineConfig(
            **route, boundaries=(0, 16), native_gguf_stages=(binding,),
        ))
    try:
        timings = measure(engine, REFERENCES[package.model_source], args.runs)
        return {
            "model": package.model_source, "identity": package.artifact_identity,
            "packageId": package.package_id, "torch": str(torch.__version__),
            "route": "external-tail-fp16" if remote else "single-stage",
            "threads": 2, "prefillChunkTokens": 3,
            "observed": engine.execution_topology, **timings,
        }
    finally:
        engine.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", required=True)
    parser.add_argument("--package-id", required=True)
    parser.add_argument("--device", choices=("cpu", "directml"), default="cpu")
    parser.add_argument("--runs", type=int, choices=range(3, 21), default=3)
    parser.add_argument("--tail-host")
    parser.add_argument("--tail-port", type=int)
    parser.add_argument("--root-host")
    print(json.dumps(benchmark(parser.parse_args()), allow_nan=False))


if __name__ == "__main__":
    main()
