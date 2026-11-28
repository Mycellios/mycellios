/**
 * Source-bound CUDA Kokoro replica on an already consenting physical contributor
 * (specs/speech-replica/spec.md). The speech service serves the model on 8890;
 * this worker admits network work only under its qualified CUDA evidence.
 *
 * `--print-build-identity` validates the configuration and release provenance,
 * prints the `buildSourceId` the worker will report and exits without
 * contacting the service or the coordinator.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { totalmem } from "node:os";
import { resolve } from "node:path";
import { loadWorkerConfig } from "../core/config.js";
import { readNativeRuntimeBuildMetadata } from "../core/native-build-identity.js";
import { WorkerAgent } from "./agent.js";
import { loadOrCreateWorkerAdmissionCredential, workerAdmissionSigner } from "./admission-credential.js";
import { NodeEnrollmentBootstrap } from "./enrollment-bootstrap.js";
import {
  KOKORO_GPU_HEALTH_URL, kokoroGpuBuildIdentity, kokoroGpuConfigSchema, kokoroGpuWorkPolicy, verifyKokoroGpuHealth,
} from "./kokoro-gpu-replica.js";

const configPath = process.env.MYCELLIOS_KOKORO_GPU_CONFIG;
if (!configPath) throw new Error("kokoro_gpu_configuration_missing");
const cfg = kokoroGpuConfigSchema.parse(JSON.parse(readFileSync(configPath, "utf8")));
const runtime = readNativeRuntimeBuildMetadata(resolve(import.meta.dirname, "../.."));
if (!runtime.buildIdentity || !runtime.revision) throw new Error("kokoro_gpu_release_provenance_required");
const buildIdentity = kokoroGpuBuildIdentity({ base: runtime.buildIdentity, cfg,
  workerEntrySha256: createHash("sha256").update(readFileSync(new URL(import.meta.url))).digest("hex") });
if (process.argv.includes("--print-build-identity")) {
  process.stdout.write(`${JSON.stringify({ revision: runtime.revision, base: runtime.buildIdentity, buildIdentity })}\n`);
  process.exit(0);
}
if (!process.env.GPU_MESH_WORKER_CONFIG || !process.env.MYCELLIOS_WORKER_CREDENTIAL_PATH) throw new Error("kokoro_gpu_configuration_missing");

const response = await fetch(KOKORO_GPU_HEALTH_URL, { redirect: "error", signal: AbortSignal.timeout(5000) });
if (!response.ok) throw new Error("kokoro_gpu_runtime_unavailable");
const gpu = verifyKokoroGpuHealth(await response.json(), cfg, Date.now());
const workAdmissionPolicy = kokoroGpuWorkPolicy(cfg, path => JSON.parse(readFileSync(path, "utf8")));
if (workAdmissionPolicy(cfg.modelId, new Date())) throw new Error("physical_owner_policy_rejected_kokoro_gpu");
// Codes and hashes only: no request content, no credential.
console.log(JSON.stringify({ phase: "native-gpu-replica-qualified", buildIdentity,
  execution: { backend: gpu.backend, precision: gpu.precision, deviceName: gpu.deviceName,
    gpuCoreSourceSha256: gpu.gpuCoreSourceSha256, guardSourceSha256: gpu.guardSourceSha256,
    serviceSourceSha256: gpu.wrapperSourceSha256 } }));

const coordinatorUrl = process.env.GPU_MESH_COORDINATOR ?? "https://www.mycellios.com";
const enrollmentPath = process.env.MYCELLIOS_WORKER_ENROLLMENT_PATH?.trim();
const enrollment = enrollmentPath ? new NodeEnrollmentBootstrap(resolve(enrollmentPath), coordinatorUrl) : null;
const agent = new WorkerAgent(loadWorkerConfig(resolve(process.env.GPU_MESH_WORKER_CONFIG)), {
  ...(enrollment ? { beforeSignedAdmission: input => enrollment.redeem(input) } : {}),
  coordinatorUrl,
  admissionSigner: workerAdmissionSigner(loadOrCreateWorkerAdmissionCredential(resolve(process.env.MYCELLIOS_WORKER_CREDENTIAL_PATH))),
  verifiedGpuRuntime: { status: "gpu-ready", backend: "cuda", deviceName: gpu.deviceName },
  // The physical GPU budget is booked once on the existing native node; this
  // logical replica advertises only its real host-RAM envelope.
  hardwareCapacityOverride: { id: "cpu-memory", vendor: "cpu", model: "Host RAM; CUDA budget reserved on physical native node",
    physicalVramMb: 0, sharedMemoryMb: Math.floor(totalmem() / 4 / 1048576), unifiedMemory: true },
  workAdmissionPolicy, agentVersion: runtime.version, buildIdentity,
  ...(process.env.MYCELLIOS_NETWORK_TOKEN?.trim() ? { networkToken: process.env.MYCELLIOS_NETWORK_TOKEN.trim() } : {}),
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void agent.stop());
await agent.start();
