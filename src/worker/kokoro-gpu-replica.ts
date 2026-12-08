/**
 * Checks for the repository-built CUDA Kokoro worker (`kokoro-gpu-main.ts`,
 * specs/speech-replica/spec.md). The loopback speech service owns the model and
 * its reservation; this worker admits network work only while that service
 * proves the qualified CUDA execution, and reports a build identity bound to
 * what was qualified (worker entry, CUDA core, reservation guard, model digest
 * and the sealed base build), never to the service wrapper that hosts the core.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { NativeBuildIdentity } from "../contracts/build-identity.js";
import { evaluateNodeWorkPolicy } from "../contracts/node-work-policy.js";
import { KOKORO_MODEL, KOKORO_WEIGHT_DIGEST } from "../contracts/speech.js";

/** Legacy CUDA Kokoro API the speech service keeps serving (`legacyPort` 8890). */
export const KOKORO_GPU_HEALTH_URL = "http://127.0.0.1:8890/health";
/** The reservation must outlive the guard's own 20 s safety margin. */
export const KOKORO_GPU_RESERVATION_MARGIN_MS = 20_000;

const sha256Hex = z.string().regex(/^[a-f0-9]{64}$/);

/**
 * The node's `gpu-reservation.json`, the same file the speech service reads as
 * this model's `gpuConfig`. Unknown keys (timeline URL, reservation ids, the
 * former `wrapperSourceSha256`) are ignored, so the existing file can be used
 * unchanged.
 */
export const kokoroGpuConfigSchema = z.object({
  modelId: z.literal(KOKORO_MODEL),
  modelDigest: z.literal(KOKORO_WEIGHT_DIGEST),
  nodeId: z.string().min(1).max(256),
  consumerId: z.string().min(1).max(256),
  memoryMiB: z.literal(2048),
  deviceName: z.string().min(1).max(256),
  /** Qualified `kokoro_cuda_core.py` hash pinned by the reservation canary. */
  gpuCoreSourceSha256: sha256Hex,
  /** `replica_gpu_guard.py` (`kokoro_gpu_reservation.py` on older nodes). */
  guardSourceSha256: sha256Hex,
  /**
   * Optional operator pin of the hosting `speech_service.py`. When present the
   * service evidence must match it; it never enters the build identity.
   */
  serviceSourceSha256: sha256Hex.optional(),
  nativeConfigPath: z.string().min(1),
  nativeStatePath: z.string().min(1),
});
export type KokoroGpuConfig = z.infer<typeof kokoroGpuConfigSchema>;

const executionSchema = z.object({
  backend: z.literal("cuda"),
  precision: z.literal("float32"),
  tf32: z.literal(false),
  deviceName: z.string().min(1),
  modelDigest: z.string(),
  gpuCoreSourceSha256: sha256Hex,
  guardSourceSha256: sha256Hex,
  wrapperSourceSha256: sha256Hex,
  nativeCanary: z.object({ passed: z.literal(true), voice: z.literal("ef_dora") }),
  reservation: z.object({
    nodeId: z.string(), consumerId: z.string(), memoryMiB: z.number(), expiresAt: z.number().finite(),
  }),
});
const healthSchema = z.object({
  status: z.literal("ready"),
  artifact_identity: z.string(),
  runtime: z.literal("mycellios-kokoro/2"),
  execution: executionSchema,
});
export type KokoroGpuExecution = z.infer<typeof executionSchema>;

/**
 * Validates the speech service's `/health` on port 8890 against the configured
 * reservation. Every check of the former hand-deployed worker is kept: CUDA,
 * fp32 with TF32 off, the exact device, the qualified core and guard hashes,
 * the native canary and a live reservation for this node, consumer and budget.
 *
 * `wrapperSourceSha256` (now the hash of `speech_service.py`) must be a
 * well-formed hash but is compared only against an explicit
 * `serviceSourceSha256` pin: the launcher already pins the service file
 * (`speech-launcher.json` `sources`), the core it loads is hash-checked by the
 * service against the same reservation file, and tying admission to it would
 * make every service fix a requalification again.
 */
export function verifyKokoroGpuHealth(health: unknown, cfg: KokoroGpuConfig, now: number): KokoroGpuExecution {
  const parsed = healthSchema.safeParse(health);
  if (!parsed.success) throw new Error("kokoro_gpu_runtime_not_qualified");
  const { artifact_identity: identity, execution: gpu } = parsed.data;
  if (identity !== cfg.modelDigest || gpu.modelDigest !== cfg.modelDigest
    || gpu.deviceName !== cfg.deviceName
    || gpu.gpuCoreSourceSha256 !== cfg.gpuCoreSourceSha256
    || gpu.guardSourceSha256 !== cfg.guardSourceSha256
    || (cfg.serviceSourceSha256 !== undefined && gpu.wrapperSourceSha256 !== cfg.serviceSourceSha256)) {
    throw new Error("kokoro_gpu_runtime_not_qualified");
  }
  const reservation = gpu.reservation;
  if (reservation.nodeId !== cfg.nodeId || reservation.consumerId !== cfg.consumerId
    || reservation.memoryMiB !== cfg.memoryMiB || reservation.expiresAt <= now + KOKORO_GPU_RESERVATION_MARGIN_MS) {
    throw new Error("kokoro_gpu_reservation_not_qualified");
  }
  return gpu;
}

/**
 * Owner work policy read from the physical native node on every admission: the
 * node must be this reservation's node, contributing and not draining, and its
 * schedule and model allowlist must admit the model.
 */
export function speechGpuWorkPolicy(cfg: Pick<KokoroGpuConfig, "nodeId" | "nativeConfigPath" | "nativeStatePath"> & { modelId: string }, readJson: (path: string) => unknown) {
  return (model: string | null, at: Date): string | null => {
    try {
      const node = readJson(cfg.nativeConfigPath) as { nodeId?: unknown; policy?: unknown };
      const state = readJson(cfg.nativeStatePath) as { contributionEnabled?: unknown; draining?: unknown };
      if (node.nodeId !== cfg.nodeId || state.contributionEnabled !== true || state.draining !== false) return "physical_owner_paused";
      return evaluateNodeWorkPolicy(node.policy, model, at);
    } catch { return "physical_owner_policy_unavailable"; }
  };
}
export const kokoroGpuWorkPolicy = speechGpuWorkPolicy;

/**
 * `buildSourceId = sha256(JSON.stringify({ base, worker, core, guard, model }))`
 * with `base` the sealed runtime identity `{ schema, version, sourceId }`,
 * `worker` the SHA-256 of the compiled entry file and `core`, `guard`, `model`
 * the configured qualified hashes and model digest. The hosting service's hash
 * is deliberately absent.
 */
export function kokoroGpuBuildIdentity(input: {
  base: NativeBuildIdentity; workerEntrySha256: string;
  cfg: Pick<KokoroGpuConfig, "gpuCoreSourceSha256" | "guardSourceSha256"> & { modelDigest: `sha256:${string}` };
}): NativeBuildIdentity {
  if (!/^[a-f0-9]{64}$/.test(input.workerEntrySha256)) throw new Error("kokoro_gpu_worker_entry_hash_invalid");
  const base = { schema: input.base.schema, version: input.base.version, sourceId: input.base.sourceId };
  const overlay = JSON.stringify({ base, worker: input.workerEntrySha256, core: input.cfg.gpuCoreSourceSha256,
    guard: input.cfg.guardSourceSha256, model: input.cfg.modelDigest });
  return { schema: "mycellios-native-build-provenance/1", version: base.version,
    sourceId: `sha256:${createHash("sha256").update(overlay).digest("hex")}` };
}
