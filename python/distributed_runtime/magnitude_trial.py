"""Offline fixed-workload timing for one full stage or one head and an external tail."""

from __future__ import annotations

import math
from statistics import median
from time import perf_counter

import torch

from .engine import DistributedPipelineEngine, GenerationInput, PipelineEngineConfig, TokenCallback
from .local_engine import LocalPipelineEngine
from .native_gguf import NativeGgufStagePackage
from .native_gguf_runtime import NativeGgufRuntimeConfig
from .protocol import TensorCodec


# Resident and remote timing records must continue to use the same workload.
REFERENCE_CHUNK_TOKENS = 3
# Paging repeats the entire read/dequantization schedule for every chunk.
# Amortize that work without allowing an unbounded prompt in one forward.
DISK_CHUNK_TOKENS = 32


# "The capital of France is" with BOS. Full-prefix Transformers Lfm2ForCausalLM
# greedy IDs, FP32 using decoded Q8_0 tensors, no KV cache or stage executor.
PROMPT = (1, 1098, 5706, 803, 4481, 856)
REFERENCES = {
    "hf://LiquidAI/LFM2.5-350M": (5242, 523, 941, 5271, 3869, 856, 4192, 906, 779, 1529, 2061, 3869),
    "hf://LiquidAI/LFM2.5-1.2B-Instruct": (5242, 523, 1311, 856, 779, 1529, 15666, 1069, 3771, 797, 4481, 810),
}


def measure(
    engine, reference: tuple[int, ...], runs: int, *, on_warmup_token: TokenCallback | None = None,
) -> dict:
    if not 3 <= runs <= 20:
        raise ValueError("expected 3 to 20 samples")
    samples = []
    for index in range(runs + 1):
        request = GenerationInput(index + 1, torch.tensor([PROMPT]), len(reference))
        result, = engine.generate([request], on_token=on_warmup_token if index == 0 else None)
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


def trial_config(
    package: NativeGgufStagePackage, device: str, *, limit: int | None = None,
    tail_host: str | None = None, tail_port: int | None = None, root_host: str | None = None,
    generation: int = 0, disk_prefix: int | None = None, disk_context_tokens: int | None = None,
) -> PipelineEngineConfig:
    binding = NativeGgufRuntimeConfig(
        str(package.root), package.package_id, magnitude_lfm2=True, magnitude_memory_bytes=limit,
        magnitude_disk_prefix=disk_prefix, magnitude_disk_context_tokens=disk_context_tokens,
    )
    route = dict(
        model_name=str(package.root), codec=TensorCodec.FP16, threads_per_stage=2, device=device,
        prefill_chunk_tokens=DISK_CHUNK_TOKENS if disk_prefix is not None else REFERENCE_CHUNK_TOKENS,
        max_active_sequences=1, root_batch_window_ms=0,
    )
    if tail_host:
        return PipelineEngineConfig(
            **route, boundaries=(0, 8, 16), native_gguf_stages=(binding, None),
            spawn_local_stages=False, first_stage_host=tail_host, first_stage_port=tail_port,
            return_bind_host=root_host, return_advertise_host=root_host, return_port=0,
            deployment_generation=generation, route_probe_interval_seconds=30, route_probe_timeout_seconds=10,
            startup_timeout_seconds=90, socket_timeout_seconds=60,
        )
    return PipelineEngineConfig(**route, boundaries=(0, 16), native_gguf_stages=(binding,))


def run_trial(
    package: NativeGgufStagePackage, config: PipelineEngineConfig, runs: int, *,
    selection_started: float | None = None,
) -> dict:
    remote = len(config.boundaries) > 2
    load_started = perf_counter()
    engine = DistributedPipelineEngine(config) if remote else LocalPipelineEngine(config)
    try:
        loaded = perf_counter()
        startup = {}

        def observe_first_token(client: int, token: int, index: int, arrived: float) -> None:
            if index == 0 and selection_started is not None:
                startup["startupToFirstTokenMs"] = (arrived - selection_started) * 1000

        timings = measure(
            engine, REFERENCES[package.model_source], runs,
            on_warmup_token=observe_first_token if selection_started is not None else None,
        )
        if selection_started is not None:
            startup["selectionMs"] = (load_started - selection_started) * 1000
            startup["engineLoadMs"] = (loaded - load_started) * 1000
            if startup.get("startupToFirstTokenMs", 0) < (loaded - selection_started) * 1000:
                raise RuntimeError("missing or invalid LFM2 startup timing")
        route = "external-tail-fp16" if remote else "single-stage"
        if config.native_gguf_stages[0].magnitude_disk_prefix is not None:
            route = "disk-backed-cpu"
        return {
            "model": package.model_source, "identity": package.artifact_identity,
            "packageId": package.package_id, "torch": str(torch.__version__),
            "route": route,
            "threads": config.threads_per_stage, "prefillChunkTokens": config.prefill_chunk_tokens,
            "observed": engine.execution_topology, **startup, **timings,
        }
    finally:
        engine.close()
