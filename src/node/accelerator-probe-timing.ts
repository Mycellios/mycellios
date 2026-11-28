/**
 * Appended to the physical FP16 probe after its correctness check: the mean time of
 * one 512 x 512 FP16 matmul on the verified device, synchronized, after one warm-up.
 * It ranks two verified backends for the same adapter (ROCm against DirectML); it is
 * never capacity, throughput or earnings evidence.
 */
export const PROBE_TIMING_LINES = [
  "import time",
  "bench_a = torch.full((512, 512), 0.25, device=device, dtype=torch.float16)",
  "bench_b = torch.eye(512, dtype=torch.float16).to(device)",
  "bench_c = bench_a @ bench_b; synchronize()",
  "started = time.perf_counter()",
  "for _ in range(16): bench_c = bench_a @ bench_b",
  "synchronize()",
  "payload['matmul_ms'] = round((time.perf_counter() - started) * 1000.0 / 16, 4)",
] as const;

/** The measured time, when the probe reported a usable one. */
export function probeMatmulMilliseconds(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 60_000 ? value : undefined;
}
