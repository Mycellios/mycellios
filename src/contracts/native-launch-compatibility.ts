import { LLAMA_CPP_STAGE_BUILDS } from "./llama-cpp-builds.js";
import type { WorkerCapabilities } from "./types.js";

export { LLAMA_CPP_STAGE_BUILDS, LLAMA_CPP_ARCHIVE_SHA256, type LlamaCppStageBuild } from "./llama-cpp-builds.js";

/** First release whose sealed Python launch options accept operationTimeoutSeconds. */
export const MINIMUM_NATIVE_LAUNCH_VERSION = "0.2.80";

/** Tunnel protocol identity alone does not guarantee Python launch-option compatibility. */
export function supportsCurrentNativeLaunch(version: string | undefined): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\+[A-Za-z0-9.-]+)?$/.exec(version ?? "");
  if (!match) return false;
  const [major, minor, patch] = match.slice(1).map(Number);
  if (![major, minor, patch].every(Number.isSafeInteger)) return false;
  return major! > 0 || minor! > 2 || (minor === 2 && patch! >= 80);
}

type Executor = NonNullable<WorkerCapabilities["distributedExecutor"]>;

export function llamaCppStageTarget(executor: Pick<Executor, "llamaCppStageBuild" | "cpuEligible" | "computeMode" | "acceleration">) {
  const build = executor.llamaCppStageBuild;
  if (!build || !LLAMA_CPP_STAGE_BUILDS.includes(build)) return null;
  const platform = build === LLAMA_CPP_STAGE_BUILDS[0] ? "win32" as const : "linux" as const;
  if (platform === "win32" && executor.computeMode !== "cpu-only" && executor.acceleration?.state === "gpu-ready") {
    return { build, platform, backend: "vulkan" as const, runtimeAbi: build };
  }
  if (executor.computeMode === "gpu-only" || !executor.cpuEligible) return null;
  return { build, platform, backend: "cpu" as const, runtimeAbi: `${build}-compact-cpu` };
}

/** CPU-only probes identify the host without claiming a GPU or a GPU contribution receipt. */
export function engineHostFingerprint(executor: Executor | undefined, backend: string) {
  return executor?.physicalIdentity?.hostFingerprintSha256
    ?? (backend === "cpu" && executor?.computeMode !== "gpu-only" && executor?.cpuEligible
      ? executor.cpuHostFingerprintSha256 : undefined);
}
