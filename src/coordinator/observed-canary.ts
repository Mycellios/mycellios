import { createCoordinatorDeploymentCanaryEvidence } from "../contracts/deployment-canary.js";
import type { DeploymentCanaryChallenge } from "../contracts/evidence-challenge.js";
import type { ModelDeployment } from "../contracts/types.js";
import { replicaApproval, replicaExecutorIdentity } from "../contracts/whole-model-replica.js";
import { sha256Text } from "../core/json.js";
import type { StoredWorker } from "../storage/store.js";

export interface PendingCanarySample {
  startedAt: number;
  firstTokenAt: number | null;
  completedAt: number | null;
  nextTokenIndex: number;
  outputBytes: number;
  outputTokens: number | null;
  answer: string;
}

/** Retain only the digest of the bounded, public reference response. */
export function observedCanary(worker: StoredWorker, deployment: ModelDeployment, pending: {
  challenge: DeploymentCanaryChallenge;
  magnitudeIdentity: string | null;
  samples: Map<number, PendingCanarySample>;
}, now: number) {
  const { challenge } = pending;
  const approval = replicaApproval(worker, deployment);
  if (pending.magnitudeIdentity !== null) {
    if (!approval || replicaExecutorIdentity(worker.capabilities) !== pending.magnitudeIdentity) return null;
  } else if (deployment.adapter !== "mycellios-pipeline") return null;
  const samples = [...pending.samples.entries()].sort(([a], [b]) => a - b).map(([index, sample]) => ({
    sampleId: `sample-${index}`,
    outputTokens: sample.outputTokens!,
    activeMs: Math.max(1, sample.completedAt! - sample.startedAt),
    ttftMs: Math.max(0, sample.firstTokenAt! - sample.startedAt),
    completed: true as const,
    ...(approval ? { answerDigest: sha256Text(sample.answer) } : {}),
  }));
  if (approval && samples.some(s => s.answerDigest !== approval.answerDigest || s.outputTokens !== approval.outputTokens)) return null;
  const { challengeId, nonce, workerId, sessionId, issuedAt, expiresAt, model, modelDigest, activationId,
    promptDigest, maxOutputTokens, warmupSamples } = challenge;
  return createCoordinatorDeploymentCanaryEvidence({
    challengeId, nonce, workerId, sessionId, issuedAt, expiresAt, model, modelDigest, activationId,
    promptDigest, maxOutputTokens, warmupSamples, samples, observedAt: new Date(now).toISOString(),
  });
}
