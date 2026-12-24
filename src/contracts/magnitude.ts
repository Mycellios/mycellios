import { z } from "zod";
import { canonicalJson, sha256CanonicalEvidence, sha256Text } from "../core/json.js";
import { deploymentMetricsFromCanaryEvidence } from "./deployment-canary.js";
import {
  DEPLOYMENT_CANARY_CHALLENGE_MAX_OUTPUT_TOKENS as maxTokens,
  DEPLOYMENT_CANARY_CHALLENGE_PROMPT as prompt,
  DEPLOYMENT_CANARY_CHALLENGE_SAMPLES as samples,
  DEPLOYMENT_CANARY_CHALLENGE_WARMUPS as warmups,
} from "./evidence-challenge.js";
import type { ModelDeployment, WorkerCapabilities } from "./types.js";

export const isMagnitudeModel = (id: string) => id.startsWith("mycellios-magnitude-");
const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
export const magnitudeProfile = z.object({
  model: z.string().regex(/^mycellios-magnitude-[a-z0-9][a-z0-9._-]{0,106}$/),
  modelDigest: digest,
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  backend: z.enum(["cpu", "cuda"]),
  deviceName: z.string().trim().min(1).max(256),
  precision: z.string().regex(/^[a-z0-9_]{1,32}$/),
  layers: z.int().positive().max(4096),
  contextLimit: z.int().min(128).max(1_048_576),
  memoryMiB: z.int().positive().max(1_048_576),
}).strict();
export type MagnitudeProfile = z.infer<typeof magnitudeProfile>;

export function magnitudeDeployment(profile: MagnitudeProfile, nodeId: string, buildSourceId: string,
  activationId: string): ModelDeployment {
  const { backend, deviceName, precision, model, modelDigest, contextLimit } = profile;
  const deviceType = backend === "cpu" ? "cpu" as const : "gpu" as const;
  const device = { backend, deviceName, precision, deviceType, fallback: false };
  return {
    deploymentId: sha256CanonicalEvidence({ profile, nodeId, buildSourceId, activationId }),
    model, modelDigest, activationId, contextLimit, mode: "replica", adapter: "magnitude",
    peakVramMb: profile.memoryMiB, maxConcurrency: 1, freeSlots: 1, dataLocality: "local",
    verificationState: "pending", throughputSource: "default", tokensPerSecond: 1, ttftMs: 60_000,
    execution: { ...device, stages: [{ ...device, nodeId, stageIndex: 0, layerStart: 0, layerEnd: profile.layers }] },
  };
}

const approvalSchema = z.object({
  nodeId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
  buildSourceId: digest,
  profile: magnitudeProfile,
  answerDigest: digest,
  outputTokens: z.int().min(1).max(maxTokens),
  // Only an independently qualified single-GPU host may earn Credits.
  credits: z.object({ hostFingerprintSha256: digest, gpuFingerprintSha256: digest }).strict().optional(),
}).strict().refine(a => !a.credits || a.profile.backend === "cuda");
type Approval = z.infer<typeof approvalSchema>;
type Worker = { id: string; identityKind: string | null; identityId: string | null; capabilities: WorkerCapabilities };

let previous: string | undefined;
let approvals: Approval[] = [];
function approvedDevices(): Approval[] {
  const value = process.env.MYCELLIOS_MAGNITUDE_APPROVALS;
  if (value === previous) return approvals;
  previous = value;
  approvals = [];
  if (!value) return approvals;
  try {
    const list = z.array(approvalSchema).max(256).parse(JSON.parse(value));
    const devices = new Set<string>();
    const aliases = new Map<string, string>();
    for (const a of list) {
      const { model, modelDigest, precision, layers } = a.profile;
      const key = canonicalJson({ modelDigest, precision, layers });
      if (devices.has(a.nodeId) || (aliases.has(model) && aliases.get(model) !== key)) return [];
      devices.add(a.nodeId);
      aliases.set(model, key);
    }
    approvals = list;
  } catch { /* Invalid operator input disables this optional route. */ }
  return approvals;
}

/** Bind both in-flight and completed measurements to the same execution environment. */
export function magnitudeExecutorIdentity(capabilities: WorkerCapabilities): string | null {
  const executor = capabilities.distributedExecutor;
  if (!executor) return null;
  const { nodeId, computeMode, cpuEligible, acceleration, physicalIdentity } = executor;
  return sha256Text(canonicalJson({
    build: capabilities.buildIdentity, nodeId, computeMode, cpuEligible, physicalIdentity,
    state: acceleration?.state, device: acceleration?.deviceName, backend: acceleration?.backend,
  }));
}

export function magnitudeApproval(worker: Worker, deployment: ModelDeployment, funded = false): Approval | null {
  const { distributedExecutor: executor, buildIdentity } = worker.capabilities;
  if (worker.identityKind !== "device" || !executor || executor.nodeId !== worker.identityId
    || deployment.adapter !== "magnitude" || !deployment.activationId || deployment.mode !== "replica"
    || deployment.maxConcurrency !== 1 || deployment.nativeReplicaEvidence || deployment.internalPipeline || deployment.stage) return null;
  const entry = approvedDevices().find(a => a.nodeId === worker.identityId && a.buildSourceId === buildIdentity?.sourceId);
  if (!entry) return null;
  const { profile, nodeId, buildSourceId, credits } = entry;
  const expected = magnitudeDeployment(profile, nodeId, buildSourceId, deployment.activationId);
  if (expected.deploymentId !== deployment.deploymentId || profile.model !== deployment.model
    || profile.modelDigest !== deployment.modelDigest || profile.memoryMiB !== deployment.peakVramMb
    || profile.contextLimit !== deployment.contextLimit || canonicalJson(expected.execution) !== canonicalJson(deployment.execution)) return null;
  const gpu = executor.acceleration;
  if (profile.backend === "cpu") {
    if (!executor.cpuEligible || executor.computeMode === "gpu-only") return null;
  } else if (executor.computeMode === "cpu-only" || gpu?.state !== "gpu-ready" || gpu.backend !== "cuda"
    || gpu.deviceName !== profile.deviceName) return null;
  const identity = executor.physicalIdentity;
  if (funded && (!credits || !identity || credits.hostFingerprintSha256 !== identity.hostFingerprintSha256
    || identity.gpuFingerprintsSha256.length !== 1 || identity.gpuFingerprintsSha256[0] !== credits.gpuFingerprintSha256)) return null;
  return entry;
}

export function verifiedMagnitude(worker: Worker, deployment: ModelDeployment, sessionId: string | null | undefined,
  now: number, funded = false): boolean {
  const approval = magnitudeApproval(worker, deployment, funded);
  const evidence = deployment.canaryEvidence;
  if (!approval || !sessionId || !evidence || deployment.verificationState !== "verified"
    || deployment.throughputSource !== "measured" || evidence.promptDigest !== sha256Text(prompt)
    || evidence.warmupSamples !== warmups || evidence.maxOutputTokens !== maxTokens || evidence.samples.length !== samples
    || evidence.samples.some(s => s.answerDigest !== approval.answerDigest || s.outputTokens !== approval.outputTokens)) return false;
  try {
    const metrics = deploymentMetricsFromCanaryEvidence(evidence, {
      model: deployment.model, modelDigest: deployment.modelDigest, activationId: deployment.activationId!,
      workerId: worker.id, sessionId, now,
    });
    return metrics.ttftMs === deployment.ttftMs && metrics.tokensPerSecond === deployment.tokensPerSecond;
  } catch { return false; }
}
