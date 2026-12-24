import type { WorkerCapabilities } from "../contracts/types.js";

type Executor = NonNullable<WorkerCapabilities["distributedExecutor"]>;
type LocalExecutor = Pick<Executor, "nodeId" | "stageHost" | "stagePort" | "computeMode" | "cpuEligible"
  | "llamaCppStageBuild" | "cpuHostFingerprintSha256" | "acceleration" | "isolation" | "physicalIdentity">;

/** Only advertise runtime capabilities. Process handles, commands and evidence stay off the wire. */
export function executorCapability(local: LocalExecutor, direct: Executor["directTransport"] | null): Executor {
  return {
    protocol: "gdlp-worker-tunnel/2",
    streamRecovery: "offset-ack-v1",
    nodeId: local.nodeId,
    stageHost: local.stageHost,
    stagePort: local.stagePort,
    runtime: "python-safetensors",
    computeMode: local.computeMode ?? "automatic",
    cpuEligible: local.cpuEligible === true,
    ...(local.llamaCppStageBuild ? { llamaCppStageBuild: local.llamaCppStageBuild } : {}),
    ...(local.cpuHostFingerprintSha256 ? { cpuHostFingerprintSha256: local.cpuHostFingerprintSha256 } : {}),
    ...(local.acceleration ? { acceleration: structuredClone(local.acceleration) } : {}),
    ...(local.isolation ? { isolation: structuredClone(local.isolation) } : {}),
    ...(direct ? { directTransport: structuredClone(direct) } : {}),
    ...(local.physicalIdentity ? { physicalIdentity: structuredClone(local.physicalIdentity) } : {}),
  };
}
