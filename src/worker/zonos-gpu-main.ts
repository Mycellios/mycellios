/** Source-bound ZONOS replica with a separately reserved physical Vulkan device. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { totalmem } from "node:os";
import { resolve } from "node:path";
import { z } from "zod";
import { ZONOS_MODEL, ZONOS_WEIGHT_DIGEST } from "../contracts/speech.js";
import { loadWorkerConfig } from "../core/config.js";
import { readNativeRuntimeBuildMetadata } from "../core/native-build-identity.js";
import { WorkerAgent } from "./agent.js";
import { loadOrCreateWorkerAdmissionCredential, workerAdmissionSigner } from "./admission-credential.js";
import { NodeEnrollmentBootstrap } from "./enrollment-bootstrap.js";
import { kokoroGpuBuildIdentity, kokoroGpuConfigSchema, speechGpuWorkPolicy } from "./kokoro-gpu-replica.js";

const configPath = process.env.MYCELLIOS_ZONOS_GPU_CONFIG;
if (!configPath) throw new Error("zonos_gpu_configuration_missing");
const cfg = kokoroGpuConfigSchema.extend({
  modelId: z.literal(ZONOS_MODEL), modelDigest: z.literal(ZONOS_WEIGHT_DIGEST),
  memoryMiB: z.number().int().min(2560), port: z.number().int().min(1024).max(65535),
  deviceClass: z.literal("intel-iris-xe-uma").optional(),
}).parse(JSON.parse(readFileSync(configPath, "utf8").replace(/^\uFEFF/u, "")));
const runtime = readNativeRuntimeBuildMetadata(resolve(import.meta.dirname, "../.."));
if (!runtime.buildIdentity || !runtime.revision) throw new Error("zonos_gpu_release_provenance_required");
const buildIdentity = kokoroGpuBuildIdentity({ base: runtime.buildIdentity, cfg,
  workerEntrySha256: createHash("sha256").update(readFileSync(new URL(import.meta.url))).digest("hex") });
if (process.argv.includes("--print-build-identity")) {
  process.stdout.write(`${JSON.stringify({ revision: runtime.revision, buildIdentity })}\n`);
  process.exit(0);
}

const workerConfig = process.env.GPU_MESH_WORKER_CONFIG;
const credentialPath = process.env.MYCELLIOS_WORKER_CREDENTIAL_PATH;
if (!workerConfig || !credentialPath) throw new Error("zonos_gpu_configuration_missing");
const config = loadWorkerConfig(resolve(workerConfig));
const execution = config.deployment.execution;
const baseUrl = `http://127.0.0.1:${cfg.port}/`;
if (config.adapter.kind !== "kokoro" || config.adapter.model !== cfg.modelId || config.adapter.baseUrl !== baseUrl
  || config.deployment.modelDigest !== cfg.modelDigest || !config.deployment.activationId
  || execution?.deviceType !== "gpu" || execution.backend !== "vulkan" || execution.precision !== "q4_0"
  || execution.deviceName !== cfg.deviceName || execution.fallback
  || execution.stages?.length !== 1 || execution.stages[0]!.nodeId !== cfg.nodeId
  || execution.stages[0]!.deviceType !== "gpu" || execution.stages[0]!.backend !== "vulkan"
  || execution.stages[0]!.precision !== "q4_0" || execution.stages[0]!.fallback) {
  throw new Error("zonos_gpu_execution_configuration_invalid");
}

const workAdmissionPolicy = speechGpuWorkPolicy(cfg, path => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/u, "")));
if (workAdmissionPolicy(cfg.modelId, new Date())) throw new Error("physical_owner_policy_rejected_zonos");
const coordinatorUrl = process.env.GPU_MESH_COORDINATOR ?? "https://www.mycellios.com";
const enrollmentPath = process.env.MYCELLIOS_WORKER_ENROLLMENT_PATH?.trim();
const enrollment = enrollmentPath ? new NodeEnrollmentBootstrap(resolve(enrollmentPath), coordinatorUrl) : null;
const agent = new WorkerAgent(config, {
  ...(enrollment ? { beforeSignedAdmission: input => enrollment.redeem(input) } : {}),
  coordinatorUrl,
  admissionSigner: workerAdmissionSigner(loadOrCreateWorkerAdmissionCredential(resolve(credentialPath))),
  // The physical GPU memory is already booked on the enrolled physical node.
  hardwareCapacityOverride: { id: "cpu-memory", vendor: "cpu", model: "Host RAM; Vulkan budget reserved on physical native node",
    physicalVramMb: 0, sharedMemoryMb: Math.floor(totalmem() / 4 / 1048576), unifiedMemory: true },
  workAdmissionPolicy, agentVersion: runtime.version, buildIdentity,
  ...(process.env.MYCELLIOS_NETWORK_TOKEN?.trim() ? { networkToken: process.env.MYCELLIOS_NETWORK_TOKEN.trim() } : {}),
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void agent.stop());
await agent.start();
