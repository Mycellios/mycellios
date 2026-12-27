import { z } from "zod";
import { canonicalJson, sha256Text } from "../core/json.js";
import { deploymentMetricsFromCanaryEvidence } from "./deployment-canary.js";
import {
  DEPLOYMENT_CANARY_CHALLENGE_MAX_OUTPUT_TOKENS as maxTokens,
  DEPLOYMENT_CANARY_CHALLENGE_PROMPT as prompt,
  DEPLOYMENT_CANARY_CHALLENGE_SAMPLES as samples,
  DEPLOYMENT_CANARY_CHALLENGE_WARMUPS as warmups,
} from "./evidence-challenge.js";
import type { ModelDeployment, WorkerCapabilities } from "./types.js";

import { isMagnitudeModel, magnitudeProfile, wholeModelDeployment } from "./replica-profile.js";
import { isMuseModel, museProfile } from "./muse.js";

export const isWholeModel = (id: string) => isMagnitudeModel(id) || isMuseModel(id);
export const isWholeAdapter = (kind: string | undefined) => kind === "magnitude" || kind === "muse";
const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const approvalSchema = z.object({
  nodeId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
  buildSourceId: digest,
  profile: z.union([magnitudeProfile, museProfile]),
  answerDigest: digest,
  outputTokens: z.int().min(1).max(maxTokens),
  // Only an independently qualified single-GPU host may earn Credits.
  credits: z.object({ hostFingerprintSha256: digest, gpuFingerprintSha256: digest }).strict().optional(),
}).strict().refine(a => !a.credits || a.profile.backend === "cuda");
type Approval = z.infer<typeof approvalSchema>;
type Worker = { id: string; identityKind: string | null; identityId: string | null; capabilities: WorkerCapabilities };

const cache = new Map<string, { value: string; approvals: Approval[] }>();
function approvedDevices(adapter: string): Approval[] {
  const muse = adapter === "muse";
  const value = muse ? process.env.MYCELLIOS_MUSE_APPROVALS : process.env.MYCELLIOS_MAGNITUDE_APPROVALS;
  if (!value) return [];
  const previous = cache.get(adapter);
  if (previous?.value === value) return previous.approvals;
  const approvals: Approval[] = [];
  cache.set(adapter, { value, approvals });
  try {
    const list = z.array(approvalSchema).max(256).parse(JSON.parse(value));
    const gpus = new Set<string>();
    const devices = new Set<string>();
    const aliases = new Map<string, string>();
    for (const a of list) {
      const { model, modelDigest, precision, layers } = a.profile;
      if (muse !== isMuseModel(model)) return [];
      if (muse) {
        if (!a.credits || gpus.has(a.credits.gpuFingerprintSha256)) return [];
        gpus.add(a.credits.gpuFingerprintSha256);
      }
      const key = canonicalJson({ modelDigest, precision, layers });
      if (devices.has(a.nodeId) || (aliases.has(model) && aliases.get(model) !== key)) return [];
      devices.add(a.nodeId);
      aliases.set(model, key);
    }
    approvals.push(...list);
  } catch { /* Invalid operator input disables this optional route. */ }
  return approvals;
}

/** Bind both in-flight and completed measurements to the same execution environment. */
export function replicaExecutorIdentity(capabilities: WorkerCapabilities): string | null {
  const executor = capabilities.distributedExecutor;
  if (!executor) return null;
  const { nodeId, computeMode, cpuEligible, acceleration, physicalIdentity } = executor;
  return sha256Text(canonicalJson({
    build: capabilities.buildIdentity, nodeId, computeMode, cpuEligible, physicalIdentity,
    state: acceleration?.state, device: acceleration?.deviceName, backend: acceleration?.backend,
  }));
}

export function replicaApproval(worker: Worker, deployment: ModelDeployment, funded = false): Approval | null {
  const { distributedExecutor: executor, buildIdentity } = worker.capabilities;
  if (worker.identityKind !== "device" || !executor || executor.nodeId !== worker.identityId
    || (deployment.adapter !== "magnitude" && deployment.adapter !== "muse") || !deployment.activationId || deployment.mode !== "replica"
    || deployment.maxConcurrency !== 1 || deployment.nativeReplicaEvidence || deployment.internalPipeline || deployment.stage) return null;
  const entry = approvedDevices(deployment.adapter).find(a => a.nodeId === worker.identityId && a.buildSourceId === buildIdentity?.sourceId);
  if (!entry) return null;
  const { profile, nodeId, buildSourceId, credits } = entry;
  const expected = wholeModelDeployment(deployment.adapter, profile, nodeId, buildSourceId, deployment.activationId);
  if (expected.deploymentId !== deployment.deploymentId || profile.model !== deployment.model
    || profile.modelDigest !== deployment.modelDigest || profile.memoryMiB !== deployment.peakVramMb
    || profile.contextLimit !== deployment.contextLimit || canonicalJson(expected.execution) !== canonicalJson(deployment.execution)) return null;
  const gpu = executor.acceleration;
  if (profile.backend === "cpu") {
    if (!executor.cpuEligible || executor.computeMode === "gpu-only") return null;
  } else if (executor.computeMode === "cpu-only" || gpu?.state !== "gpu-ready" || gpu.backend !== "cuda"
    || gpu.deviceName !== profile.deviceName) return null;
  const identity = executor.physicalIdentity;
  if ((funded || deployment.adapter === "muse") && (!credits || !identity || credits.hostFingerprintSha256 !== identity.hostFingerprintSha256
    || identity.gpuFingerprintsSha256.length !== 1 || identity.gpuFingerprintsSha256[0] !== credits.gpuFingerprintSha256)) return null;
  return entry;
}

export function verifiedReplica(worker: Worker, deployment: ModelDeployment, sessionId: string | null | undefined,
  now: number, funded = false): boolean {
  const approval = replicaApproval(worker, deployment, funded);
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
