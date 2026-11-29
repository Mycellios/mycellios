/**
 * Linux x64 NVIDIA execution pack (specs/contribution-gpu-autosetup, phase 2.4).
 *
 * The code path exists end to end (selection behind the `linux-cuda` rollout, the
 * shared pinned download, isolated staging copy, `pip --no-index --no-deps` install,
 * physical FP16 probe and activation), but no artifact is pinned yet, so the pack is
 * never selectable. Enabling it needs, generated from a reviewed pip report for
 * `torch==2.13.0+cu126` on manylinux x86_64 / CPython 3.12 (never edited by hand):
 *
 * - the PyTorch CUDA 12.6 wheel from download.pytorch.org/whl/cu126, and
 * - its complete `nvidia-*` dependency closure (cuBLAS, cuDNN, cuFFT, cuRAND,
 *   cuSOLVER, cuSPARSE, cuSPARSELt, NCCL, NVJITLINK, NVTX, CUDA runtime/NVRTC/CUPTI)
 *   plus `triton`, each with its exact URL, size and SHA-256,
 *
 * installed in dependency order as `installGroups`, and physical qualification on a
 * Linux NVIDIA machine recorded in docs/STATUS_AND_EVIDENCE.md before the rollout
 * default changes. A CI or container run is not evidence.
 */
export const LINUX_CUDA_PACK = {
  id: "linux-x64-py312-torch213-cu126-v1",
  backend: "cuda",
  platform: "linux",
  arch: "x64",
  strategy: "pinned-download",
  launchDevice: "cuda",
  torchVersion: "2.13.0+cu126",
  // The CUDA wheel and its NVIDIA libraries are about 3.5 GiB compressed; keep room
  // for the cache, the extracted copy and rollback, as on Windows.
  minimumFreeBytes: 10 * 1024 ** 3,
  installGroups: [] as readonly (readonly { label: string; url: string; sha256: string; sizeBytes: number }[])[],
} as const;

/** True once every artifact of the pack is pinned; until then Linux NVIDIA stays on CPU. */
export function linuxCudaPackPinned(): boolean {
  return LINUX_CUDA_PACK.installGroups.some((group) => group.length > 0);
}
