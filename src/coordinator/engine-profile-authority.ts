import {
  engineRuntimeExactnessMatches,
  engineRuntimeProfileSchema,
  type EngineRuntimeProfile,
} from "../contracts/engine-runtime-profile.js";
import type { EngineRuntimeChallengeRequest } from "../contracts/evidence-challenge.js";
import type { MeshStore } from "../storage/store.js";
import { engineHostFingerprint } from "../contracts/native-launch-compatibility.js";

/**
 * Publishes only profiles whose two physical observations already belong to
 * this coordinator's current authenticated worker session. Worker claims can
 * never call this path successfully by merely embedding a sealed document.
 */
export async function publishCoordinatorEngineRuntimeProfile(
  store: MeshStore,
  workerId: string,
  value: unknown,
): Promise<EngineRuntimeProfile> {
  const profile = engineRuntimeProfileSchema.parse(value);
  const worker = (await store.getWorker(workerId));
  const executor = worker?.capabilities.distributedExecutor;
  if (!worker || !executor || profile.workerId !== workerId || profile.nodeId !== executor.nodeId) {
    throw new Error("engine_runtime_profile_worker_binding_is_invalid");
  }
  const build = worker.capabilities.buildIdentity;
  const performance = executor.performanceEvidence;
  const activationPlan = (await store.listEngineRuntimeActivationPlans()).find(
    (candidate) => candidate.workerId === workerId
      && candidate.modelId === profile.modelId
      && candidate.evidence.canaryEvidenceId === profile.evidence.deploymentCanaryEvidenceId
      && requestMatchesProfile(candidate.request, profile),
  );
  if (
    !build
    || build.sourceId !== profile.sourceId
    || engineHostFingerprint(executor, profile.backend) !== profile.hardwareFingerprintSha256
    || !performance
    || performance.evidenceId !== profile.evidence.runtimePerformanceEvidenceId
    || performance.sessionId !== profile.sessionId
    || performance.workerId !== profile.workerId
    || performance.nodeId !== profile.nodeId
    || !activationPlan
    // llama.cpp runs its own backends (cpu, vulkan) beside the Torch runtime
    // that the performance evidence measured; its exactness names the backend.
    || (activationPlan.request.probeKind !== "llama-cpp-gguf-v1"
      && performance.profile.backend !== profile.backend)
  ) {
    throw new Error("engine_runtime_profile_evidence_binding_is_invalid");
  }

  const capabilities = structuredClone(worker.capabilities);
  const current = capabilities.distributedExecutor!.engineProfiles ?? [];
  capabilities.distributedExecutor!.engineProfiles = [
    ...current.filter((candidate) => !sameProfileSlot(candidate, profile)),
    profile,
  ].sort((left, right) => left.profileId.localeCompare(right.profileId)).slice(-128);
  (await store.updateWorkerHeartbeat(worker.id, capabilities, worker.status));
  return profile;
}

function requestMatchesProfile(
  request: EngineRuntimeChallengeRequest,
  profile: EngineRuntimeProfile,
): boolean {
  return request.descriptorDigest === profile.descriptorDigest
    && request.certificationId === profile.certificationId
    && request.artifactManifestDigest === profile.artifactManifestDigest
    && request.modelId === profile.modelId
    && request.modelRevision === profile.modelRevision
    && request.backend === profile.backend
    && request.runtimeAbi === profile.runtimeAbi
    && request.quantization === profile.quantization
    && profile.capacity.contextTokens >= request.contextTokens
    && profile.capacity.maxKvTokens >= request.contextTokens
    && profile.capacity.maxLayerCount >= request.expectedLayerEnd - request.expectedLayerStart
    && profile.capacity.kvBytesPerToken === request.expectedKvBytesPerToken
    && request.requiredRoles.every((role) => profile.features.roles.includes(role))
    && engineRuntimeExactnessMatches(request, profile);
}

function sameProfileSlot(left: EngineRuntimeProfile, right: EngineRuntimeProfile): boolean {
  return left.descriptorDigest === right.descriptorDigest
    && left.certificationId === right.certificationId
    && left.artifactManifestDigest === right.artifactManifestDigest
    && left.backend === right.backend
    && left.runtimeAbi === right.runtimeAbi
    && left.quantization === right.quantization
    && left.capacity.contextTokens === right.capacity.contextTokens;
}
