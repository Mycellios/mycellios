import { isWholeAdapter, replicaExecutorIdentity } from "../contracts/whole-model-replica.js";
import { canonicalJson } from "../core/json.js";
import { engineHostFingerprint, llamaCppStageTarget } from "../contracts/native-launch-compatibility.js";
import type { WorkerCapabilities } from "../contracts/types.js";

/**
 * Worker registration and heartbeat documents are claims, not authority.
 * Remove every field that could affect measured routing before persistence.
 */
export function stripWorkerDeclaredEvidence(
  input: WorkerCapabilities,
): WorkerCapabilities {
  const capabilities = structuredClone(input);
  capabilities.deployments = capabilities.deployments.map((deployment) => {
    if (deployment.nativeReplicaEvidence || (["embedding", "kokoro", "transcription"].includes(deployment.adapter) && deployment.verificationState)) {
      const { nativeReplicaEvidence: _native, canaryEvidence: _canary, verificationState: _state, ...claim } = deployment;
      deployment = claim;
    }
    if (deployment.adapter !== "mycellios-pipeline" && !isWholeAdapter(deployment.adapter)) return deployment;
    const {
      canaryEvidence: _canaryEvidence,
      ...claim
    } = deployment;
    return {
      ...claim,
      verificationState: "pending",
      throughputSource: "default",
      tokensPerSecond: 1,
      ttftMs: 60_000,
    };
  });
  if (capabilities.distributedExecutor) {
    const {
      performanceEvidence: _performanceEvidence,
      engineProfiles: _engineProfiles,
      ...executor
    } = capabilities.distributedExecutor;
    capabilities.distributedExecutor = executor;
  }
  return capabilities;
}

/**
 * A normal heartbeat cannot overwrite coordinator observations, but an
 * artifact, activation, node, device or authenticated-session change revokes
 * them immediately.
 */
export function mergeCurrentSessionEvidence(
  workerId: string,
  sessionId: string,
  incoming: WorkerCapabilities,
  current: WorkerCapabilities | null,
): WorkerCapabilities {
  const sanitized = stripWorkerDeclaredEvidence(incoming);
  if (!current) return sanitized;
  // Delta seed heartbeats omit an unchanged digest list; keep only an exact match.
  const seed = sanitized.artifactSeed;
  if (seed && seed.verifiedBlobSha256s === undefined
      && current.artifactSeed?.inventoryRevision === seed.inventoryRevision
      && current.artifactSeed.verifiedBlobSha256s !== undefined) {
    sanitized.artifactSeed = { ...seed, verifiedBlobSha256s: [...current.artifactSeed.verifiedBlobSha256s] };
  }
  if (!sameBuildIdentity(sanitized, current)) {
    // A build-cohort change is a new executable claim even when the transport
    // session and deployment identifiers were reused. Coordinator-observed
    // canaries and performance profiles must be challenged again.
    return sanitized;
  }
  sanitized.deployments = sanitized.deployments.map((claim) => {
    if (["embedding", "kokoro", "transcription"].includes(claim.adapter)) {
      const verified = current.deployments.find(candidate => candidate.deploymentId === claim.deploymentId
        && candidate.model === claim.model && candidate.modelDigest === claim.modelDigest
        && candidate.activationId === claim.activationId && candidate.verificationState === "verified"
        && candidate.nativeReplicaEvidence?.workerId === workerId && candidate.nativeReplicaEvidence.sessionId === sessionId);
      return verified ? { ...claim, verificationState: "verified", nativeReplicaEvidence: structuredClone(verified.nativeReplicaEvidence!) } : claim;
    }
    if (claim.adapter !== "mycellios-pipeline" && !isWholeAdapter(claim.adapter)) return claim;
    if (isWholeAdapter(claim.adapter)
      && replicaExecutorIdentity(sanitized) !== replicaExecutorIdentity(current)) return claim;
    const verified = current.deployments.find(
      (candidate) =>
        candidate.adapter === claim.adapter && candidate.deploymentId === claim.deploymentId
        && (!isWholeAdapter(claim.adapter) || canonicalJson(candidate.execution) === canonicalJson(claim.execution))
        && candidate.model === claim.model
        && candidate.modelDigest === claim.modelDigest
        && candidate.activationId === claim.activationId
        && candidate.verificationState === "verified"
        && candidate.canaryEvidence?.workerId === workerId
        && candidate.canaryEvidence.sessionId === sessionId,
    );
    return verified
      ? {
          ...claim,
          verificationState: "verified",
          throughputSource: "measured",
          tokensPerSecond: verified.tokensPerSecond,
          ttftMs: verified.ttftMs,
          canaryEvidence: structuredClone(verified.canaryEvidence!),
        }
      : claim;
  });

  const incomingExecutor = sanitized.distributedExecutor;
  const currentExecutor = current.distributedExecutor;
  const evidence = currentExecutor?.performanceEvidence;
  if (
    incomingExecutor
    && currentExecutor
    && evidence
    && incomingExecutor.nodeId === currentExecutor.nodeId
    && evidence.workerId === workerId
    && evidence.sessionId === sessionId
    && evidence.nodeId === incomingExecutor.nodeId
    && runtimeIdentityMatches(incomingExecutor, evidence.profile)
  ) {
    incomingExecutor.performanceEvidence = structuredClone(evidence);
  }
  if (incomingExecutor && currentExecutor?.engineProfiles) {
    const profiles = currentExecutor.engineProfiles.filter(
      (profile) =>
        profile.workerId === workerId
        && profile.sessionId === sessionId
        && profile.nodeId === incomingExecutor.nodeId
        && profile.evidence.runtimePerformanceEvidenceId
          === incomingExecutor.performanceEvidence?.evidenceId
        && profile.hardwareFingerprintSha256
          === engineHostFingerprint(incomingExecutor, profile.backend)
        && engineRuntimeIdentityMatches(incomingExecutor, profile.backend, profile.runtimeAbi),
    );
    if (profiles.length > 0) incomingExecutor.engineProfiles = structuredClone(profiles);
  }
  return sanitized;
}

function sameBuildIdentity(
  left: WorkerCapabilities,
  right: WorkerCapabilities,
): boolean {
  const leftIdentity = left.buildIdentity;
  const rightIdentity = right.buildIdentity;
  if (!leftIdentity || !rightIdentity) return leftIdentity === rightIdentity;
  return leftIdentity.schema === rightIdentity.schema
    && leftIdentity.version === rightIdentity.version
    && leftIdentity.sourceId === rightIdentity.sourceId;
}

function runtimeIdentityMatches(
  executor: NonNullable<WorkerCapabilities["distributedExecutor"]>,
  profile: NonNullable<
    NonNullable<WorkerCapabilities["distributedExecutor"]>["performanceEvidence"]
  >["profile"],
): boolean {
  if (profile.backend === "cpu") {
    return executor.cpuEligible === true && executor.computeMode !== "gpu-only";
  }
  return executor.computeMode !== "cpu-only"
    && executor.acceleration?.state === "gpu-ready"
    && executor.acceleration.backend === profile.backend
    && normalize(executor.acceleration.deviceName ?? "") === normalize(profile.deviceName);
}

function engineRuntimeIdentityMatches(
  executor: NonNullable<WorkerCapabilities["distributedExecutor"]>,
  backend: NonNullable<
    NonNullable<WorkerCapabilities["distributedExecutor"]>["engineProfiles"]
  >[number]["backend"],
  runtimeAbi: string,
): boolean {
  if (runtimeAbi.startsWith("llama.cpp-")) {
    const target = llamaCppStageTarget(executor);
    return target?.backend === backend && target.runtimeAbi === runtimeAbi;
  }
  if (backend === "cpu") {
    return executor.cpuEligible === true && executor.computeMode !== "gpu-only";
  }
  return executor.computeMode !== "cpu-only"
    && executor.acceleration?.state === "gpu-ready"
    && executor.acceleration.backend === backend;
}

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}
