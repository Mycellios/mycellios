import {
  selectRuntimeCapacityHardware,
  type HardwareProbe,
  type VerifiedGpuRuntimeEvidence,
} from "../worker/hardware.js";
import {
  acceleratorBackendCandidates,
  acceleratorPackTier,
  DEFAULT_ACCELERATOR_ROLLOUT,
  isVirtualDisplayAdapter,
  type AcceleratorRollout,
} from "./accelerator-selection.js";

export interface DesktopHardwareSelectionInput {
  platform: NodeJS.Platform;
  arch: string;
  osRelease: string;
  cpuModel?: string | undefined;
  rollout?: AcceleratorRollout | undefined;
}

export type DesktopHardwareGpu = HardwareProbe["gpus"][number];

/**
 * The most capable adapter, not the first: OS adapter ordering is not stable and
 * commonly puts an integrated GPU before a usable discrete accelerator. Adapters are
 * ranked by the pack this build has for them (CUDA/ROCm/MPS before DirectML before
 * none), then dedicated memory, then shared memory; virtual, remote-display and
 * software adapters are ignored. Ties keep the OS order.
 */
export function rankDesktopHardwareGpus(
  gpus: readonly DesktopHardwareGpu[],
  input: DesktopHardwareSelectionInput,
): DesktopHardwareGpu[] {
  return gpus
    .map((gpu, index) => ({
      gpu, index,
      tier: acceleratorPackTier(acceleratorBackendCandidates({
        platform: input.platform, arch: input.arch, osRelease: input.osRelease,
        gpuVendor: gpu.vendor, gpuModel: gpu.model, cpuModel: input.cpuModel,
      }, "auto", input.rollout ?? DEFAULT_ACCELERATOR_ROLLOUT)[0]),
    }))
    .filter(({ gpu }) => !isVirtualDisplayAdapter(gpu.model))
    .sort((left, right) => right.tier - left.tier ||
      right.gpu.physicalVramMb - left.gpu.physicalVramMb ||
      (right.gpu.sharedMemoryMb ?? 0) - (left.gpu.sharedMemoryMb ?? 0) ||
      left.index - right.index)
    .map(({ gpu }) => gpu);
}

/** The adapter contribution prepares; undefined when only virtual adapters exist. */
export function selectDesktopHardwareGpu(
  gpus: readonly DesktopHardwareGpu[],
  input: DesktopHardwareSelectionInput,
): DesktopHardwareGpu | undefined {
  return rankDesktopHardwareGpus(gpus, input)[0];
}

/** Use measured accelerator memory, or an explicit fraction of real system RAM for CPU fallback. */
export function selectWorkerCapacityHardware(
  hardware: HardwareProbe,
  selected: DesktopHardwareGpu | undefined,
  cpuModel?: string | undefined,
  runtime?: VerifiedGpuRuntimeEvidence | undefined,
): DesktopHardwareGpu {
  return selectRuntimeCapacityHardware(hardware, selected, runtime, cpuModel);
}
