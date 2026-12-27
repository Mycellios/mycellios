import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acceleratorRuntimeTargetPath,
  probeAcceleratorRuntime,
  selectAcceleratorPack,
  type AcceleratorProgressEvent,
  type AcceleratorRuntimeResult,
  type PrepareAcceleratorRuntimeOptions,
  type RuntimeCommandRunner,
} from "../src/node/accelerator-runtime.js";
import {
  acceleratorBackendCandidates,
  isVirtualDisplayAdapter,
  parseAcceleratorRollout,
  prepareBestAcceleratorRuntime,
  readAcceleratorRollout,
} from "../src/node/accelerator-selection.js";
import { rankDesktopHardwareGpus, selectDesktopHardwareGpu } from "../src/node/hardware-selection.js";
import { LINUX_CUDA_PACK, removeCopiedLinuxCpuTorch } from "../src/node/linux-cuda-runtime-pack.js";
import { withLinuxAmdMemory, withoutDuplicateLinuxNvidia } from "../src/worker/hardware.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function temporaryRoot() { const root = mkdtempSync(join(tmpdir(), "mycellios-accelerator-selection-")); roots.push(root); return root; }

const all = parseAcceleratorRollout(["directml-fallback", "backend-race", "linux-cuda"]);
const windows = { platform: "win32" as const, arch: "x64", osRelease: "10.0.26100" };

describe("accelerator rollout", () => {
  it("is off by default and reads only known names from the environment and the protected file", async () => {
    const root = temporaryRoot();
    expect(await readAcceleratorRollout(root, undefined)).toEqual({ "directml-fallback": false, "backend-race": false, "linux-cuda": false });
    expect(await readAcceleratorRollout(root, " Directml-Fallback ,unknown")).toMatchObject({ "directml-fallback": true, "backend-race": false });
    writeFileSync(join(root, "accelerator-rollout.json"), JSON.stringify({ schema: "mycellios-accelerator-rollout/1", enable: ["backend-race", 7] }));
    expect(await readAcceleratorRollout(root, "")).toMatchObject({ "directml-fallback": false, "backend-race": true });
    writeFileSync(join(root, "accelerator-rollout.json"), JSON.stringify({ schema: "other/1", enable: ["backend-race"] }));
    expect((await readAcceleratorRollout(root, ""))["backend-race"]).toBe(false);
  });
});

describe("accelerator backend candidates", () => {
  it("keeps exactly today's certified pack without a rollout", () => {
    for (const hardware of [
      { ...windows, gpuVendor: "nvidia", gpuModel: "NVIDIA GeForce RTX 2060" },
      { ...windows, gpuVendor: "amd", gpuModel: "AMD Radeon(TM) 890M Graphics" },
      { ...windows, gpuVendor: "intel", gpuModel: "Intel(R) Iris(R) Xe Graphics" },
      { ...windows, gpuVendor: "intel", gpuModel: "Intel(R) UHD Graphics 620" },
      { ...windows, gpuVendor: "amd", gpuModel: "AMD Radeon RX 580" },
      { platform: "linux" as const, arch: "x64", gpuVendor: "nvidia", gpuModel: "NVIDIA GeForce RTX 3060" },
    ]) {
      const certified = selectAcceleratorPack(hardware)?.backend;
      expect(acceleratorBackendCandidates(hardware)).toEqual(certified ? [certified] : []);
    }
  });

  it("adds DirectML as the general Windows fallback and never for virtual adapters", () => {
    expect(acceleratorBackendCandidates({ ...windows, gpuVendor: "intel", gpuModel: "Intel(R) UHD Graphics 620" }, "auto", all)).toEqual(["directml"]);
    expect(acceleratorBackendCandidates({ ...windows, gpuVendor: "intel", gpuModel: "Intel(R) Arc(TM) A770 Graphics" }, "auto", all)).toEqual(["directml"]);
    expect(acceleratorBackendCandidates({ ...windows, gpuVendor: "amd", gpuModel: "AMD Radeon RX 580" }, "auto", all)).toEqual(["directml"]);
    expect(acceleratorBackendCandidates({ ...windows, gpuVendor: "nvidia", gpuModel: "NVIDIA GeForce RTX 2060" }, "auto", all)).toEqual(["cuda", "directml"]);
    expect(acceleratorBackendCandidates({ ...windows, gpuVendor: "amd", gpuModel: "AMD Radeon(TM) 890M Graphics" }, "auto", all)).toEqual(["rocm", "directml"]);
    expect(acceleratorBackendCandidates({ ...windows, gpuVendor: "intel", gpuModel: "Intel(R) Iris(R) Xe Graphics" }, "auto", all)).toEqual(["directml"]);
    expect(acceleratorBackendCandidates({ ...windows, gpuVendor: "unknown", gpuModel: "Microsoft Basic Display Adapter" }, "auto", all)).toEqual([]);
    expect(acceleratorBackendCandidates({ ...windows, gpuVendor: "nvidia", gpuModel: "NVIDIA GeForce RTX 2060" }, "cpu", all)).toEqual([]);
    expect(acceleratorBackendCandidates({ ...windows, gpuVendor: "nvidia", gpuModel: "NVIDIA GeForce RTX 2060" }, "directml", all)).toEqual(["directml"]);
  });

  it("only offers Linux CUDA on opted-in physical x64 NVIDIA adapters", () => {
    const gpu = { platform: "linux" as const, arch: "x64", gpuVendor: "nvidia", gpuModel: "NVIDIA GeForce RTX 3090" };
    for (const preference of ["auto", "cuda"] as const) {
      expect(acceleratorBackendCandidates(gpu, preference)).toEqual([]);
      expect(acceleratorBackendCandidates(gpu, preference, all)).toEqual(["cuda"]);
      expect(acceleratorBackendCandidates({ ...gpu, arch: "arm64" }, preference, all)).toEqual([]);
      expect(acceleratorBackendCandidates({ ...gpu, gpuModel: "Virtual Display Adapter" }, preference, all)).toEqual([]);
    }
    expect(selectAcceleratorPack(gpu, "cuda")).toBe(LINUX_CUDA_PACK);
    expect(acceleratorRuntimeTargetPath(temporaryRoot(), "cuda", "linux")).toContain(LINUX_CUDA_PACK.id);
  });

  it("removes only the copied CPU Torch distribution before Linux CUDA installation", async () => {
    const staging = temporaryRoot();
    const site = join(staging, "lib", "python3.12", "site-packages");
    const cpu = ["torch", "torchgen", "functorch", "torch-2.13.0+cpu.dist-info"];
    for (const name of [...cpu, "transformers"]) mkdirSync(join(site, name), { recursive: true });
    await removeCopiedLinuxCpuTorch(staging);
    for (const name of cpu) expect(existsSync(join(site, name))).toBe(false);
    expect(existsSync(join(site, "transformers"))).toBe(true);
  });

  it("pins the CUDA closure for offline installation before the Torch wheel", () => {
    const wheels = LINUX_CUDA_PACK.installGroups.flat();
    expect(new Set(wheels.map(w => w.label)).size).toBe(20);
    expect(wheels.at(-1)?.label).toBe("torch");
    expect(wheels.reduce((sum, w) => sum + w.sizeBytes, 0)).toBe(3_549_283_791);
    for (const wheel of wheels) {
      const url = new URL(wheel.url);
      expect(url.origin).toBe(wheel.label === "torch" ? "https://download-r2.pytorch.org" : "https://files.pythonhosted.org");
      expect(url.pathname).toMatch(/\.whl$/);
      expect(wheel.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(url.hash).toBe(`#sha256=${wheel.sha256}`);
    }
  });

  it("recognizes virtual, remote and software display adapters", () => {
    for (const model of ["Microsoft Basic Display Adapter", "Microsoft Remote Display Adapter", "Parsec Virtual Display Adapter", "VMware SVGA 3D", "llvmpipe (LLVM 17.0.6, 256 bits)"]) {
      expect(isVirtualDisplayAdapter(model)).toBe(true);
    }
    for (const model of ["NVIDIA GeForce RTX 4090", "AMD Radeon(TM) 890M Graphics", "Intel(R) Arc(TM) A770 Graphics"]) {
      expect(isVirtualDisplayAdapter(model)).toBe(false);
    }
  });
});

describe("adapter ranking", () => {
  it("prefers the supported pack, then dedicated memory, then shared memory, ignoring virtual adapters", () => {
    const gpus = [
      { id: "gpu-0", vendor: "unknown", model: "Parsec Virtual Display Adapter", physicalVramMb: 0 },
      { id: "gpu-1", vendor: "intel", model: "Intel(R) Iris(R) Xe Graphics", physicalVramMb: 128, sharedMemoryMb: 8_192 },
      { id: "gpu-2", vendor: "nvidia", model: "NVIDIA GeForce RTX 3050 Laptop GPU", physicalVramMb: 4_096 },
      { id: "gpu-3", vendor: "nvidia", model: "NVIDIA GeForce RTX 4070", physicalVramMb: 12_282 },
    ];
    expect(rankDesktopHardwareGpus(gpus, windows).map((gpu) => gpu.id)).toEqual(["gpu-3", "gpu-2", "gpu-1"]);
    // Iris Xe listed before an unsupported discrete adapter keeps its DirectML pack.
    expect(selectDesktopHardwareGpu([gpus[1]!, { id: "gpu-4", vendor: "amd", model: "AMD Radeon RX 580", physicalVramMb: 8_192 }], windows)?.id).toBe("gpu-1");
    // With the DirectML fallback both have a pack; the dedicated memory decides.
    expect(selectDesktopHardwareGpu([gpus[1]!, { id: "gpu-4", vendor: "amd", model: "AMD Radeon RX 580", physicalVramMb: 8_192 }], { ...windows, rollout: all })?.id).toBe("gpu-4");
    expect(selectDesktopHardwareGpu([gpus[0]!], windows)).toBeUndefined();
  });
});

describe("Linux GPU detection", () => {
  it("takes nvidia-smi entries over chip-named lspci ones and adds amdgpu VRAM when unambiguous", () => {
    const lspci = [
      { id: "gpu-0", vendor: "nvidia", model: "GA106 [GeForce RTX 3060 Lite Hash Rate]", physicalVramMb: 0 },
      { id: "gpu-1", vendor: "amd", model: "Navi 32 [Radeon RX 7700 XT / 7800 XT]", physicalVramMb: 0 },
    ];
    const smi = [{ id: "gpu-0", vendor: "nvidia", model: "NVIDIA GeForce RTX 3060", physicalVramMb: 12_288, runtimeDeviceIndex: 0 }];
    expect(withoutDuplicateLinuxNvidia(lspci, smi).map((gpu) => gpu.id)).toEqual(["gpu-1"]);
    expect(withoutDuplicateLinuxNvidia(lspci, [])).toHaveLength(2);
    expect(withLinuxAmdMemory(lspci, [16_368])[1]).toMatchObject({ physicalVramMb: 16_368 });
    expect(withLinuxAmdMemory(lspci, [16_368, 512])[1]).toMatchObject({ physicalVramMb: 0 });
  });
});

describe("physical probe timing", () => {
  it("reports the measured matmul time and ignores an invalid one", async () => {
    const probe = (matmul: unknown): RuntimeCommandRunner => vi.fn(async () => ({ code: 0, stderr: "", stdout: "MYCELLIOS_RUNTIME_PROBE=" + JSON.stringify({
      backend: "directml", device: "privateuseone:0", device_name: "AMD Radeon(TM) 890M Graphics", torch_version: "2.4.1+cpu",
      python_version: "3.12.13", cuda_version: null, hip_version: null, precision: "float16", operation: "fp16_matmul",
      checksum: 32768, total_memory_bytes: 8_589_934_592, allocated_bytes: null, reserved_bytes: null, matmul_ms: matmul,
    }) + "\n" }));
    const runner = probe(0.8125);
    await expect(probeAcceleratorRuntime("python", "directml", { pythonPathAdditions: [], pathAdditions: [] }, runner, 0, "AMD Radeon(TM) 890M Graphics"))
      .resolves.toMatchObject({ matmulMilliseconds: 0.8125 });
    expect(String(vi.mocked(runner).mock.calls[0]![1][1])).toContain("payload['matmul_ms']");
    await expect(probeAcceleratorRuntime("python", "directml", { pythonPathAdditions: [], pathAdditions: [] }, probe(-1), 0, "AMD Radeon(TM) 890M Graphics"))
      .resolves.toMatchObject({ matmulMilliseconds: undefined });
  });
});

describe("best accelerator runtime", () => {
  const radeon = { ...windows, gpuVendor: "amd", gpuModel: "AMD Radeon(TM) 890M Graphics" };
  function fakePrepare(root: string, timings: Partial<Record<string, number | null>>) {
    return vi.fn(async (options: PrepareAcceleratorRuntimeOptions): Promise<AcceleratorRuntimeResult> => {
      const backend = options.preferredBackend as "rocm" | "directml" | "cuda";
      const runtimeRoot = join(root, `runtime-${backend}`);
      mkdirSync(runtimeRoot, { recursive: true });
      options.onProgress?.({ sequence: 1, at: "", phase: "detecting", backend, gpuVendor: "amd", gpuModel: radeon.gpuModel, cpuAvailable: true, percent: 2, message: "", recordLog: true });
      options.onProgress?.({ sequence: 2, at: "", phase: "ready", backend, gpuVendor: "amd", gpuModel: radeon.gpuModel, cpuAvailable: true, percent: 100, message: "", recordLog: true });
      const timing = timings[backend];
      if (timing === null || timing === undefined) {
        return { status: "gpu-fallback", requestedBackend: backend, effectiveBackend: "cpu", deviceType: "cpu", runtimeRoot: join(root, "base"), pythonExecutable: "python",
          pythonPathAdditions: [], pathAdditions: [], launchDevice: "cpu", deviceName: "CPU", precision: "float32", torchVersion: "2.13.0+cpu", fallbackReason: "probe failed" };
      }
      return { status: "gpu-ready", requestedBackend: backend, effectiveBackend: backend, deviceType: "gpu", runtimeRoot, pythonExecutable: "python",
        pythonPathAdditions: [], pathAdditions: [], launchDevice: backend === "directml" ? "directml:0" : "cuda:0", deviceName: radeon.gpuModel,
        precision: "float16", torchVersion: "test", probe: { matmulMilliseconds: timing } as never };
    });
  }

  it("keeps an explicit Linux CUDA request on CPU without rollout", async () => {
    const root = temporaryRoot();
    const hardware = { platform: "linux" as const, arch: "x64", gpuVendor: "nvidia", gpuModel: "NVIDIA RTX 3090" };
    const options = { hardware, baseRuntimeRoot: root, userDataPath: root, preferredBackend: "cuda" as const };
    const prepare = fakePrepare(root, { cuda: 1 });
    await prepareBestAcceleratorRuntime(options, prepare);
    await prepareBestAcceleratorRuntime({ ...options, rollout: all }, prepare);
    expect(prepare.mock.calls.map(([call]) => call.preferredBackend)).toEqual(["cpu", "cuda"]);
  });

  it("measures ROCm and DirectML once, keeps the faster verified one and records the choice", async () => {
    const root = temporaryRoot();
    const events: AcceleratorProgressEvent[] = [];
    const options = { baseRuntimeRoot: join(root, "base"), userDataPath: join(root, "user"), hardware: radeon, allowProvisioning: true,
      rollout: all, onProgress: (event: AcceleratorProgressEvent) => events.push(event) };
    const prepare = fakePrepare(root, { rocm: 2.5, directml: 1.25 });
    const result = await prepareBestAcceleratorRuntime(options, prepare);
    expect(result).toMatchObject({ status: "gpu-ready", effectiveBackend: "directml", backendChoice: { selected: "directml",
      measurements: [{ backend: "rocm", matmulMilliseconds: 2.5, verified: true }, { backend: "directml", matmulMilliseconds: 1.25, verified: true }] } });
    expect(prepare.mock.calls.map(([call]) => call.preferredBackend)).toEqual(["rocm", "directml"]);
    expect(existsSync(join(root, "runtime-rocm"))).toBe(false);
    expect(existsSync(join(root, "runtime-directml"))).toBe(true);
    expect(JSON.parse(readFileSync(join(root, "user", "accelerator-backend-choice.json"), "utf8"))).toMatchObject({ gpuModel: radeon.gpuModel, selected: "directml" });
    expect(events.map((event) => event.sequence)).toEqual(events.map((_, index) => index + 1));
    expect(events.map((event) => event.percent)).toEqual([...events.map((event) => event.percent)].sort((left, right) => left - right));
    expect(events.at(-1)?.message).toContain("Keeping DIRECTML");

    // The next start uses the recorded choice without measuring again.
    const again = fakePrepare(root, { rocm: 2.5, directml: 1.25 });
    await expect(prepareBestAcceleratorRuntime(options, again)).resolves.toMatchObject({ effectiveBackend: "directml" });
    expect(again.mock.calls.map(([call]) => call.preferredBackend)).toEqual(["directml"]);
  });

  it("keeps the verified backend when the other fails its probe, and falls back in order without a race", async () => {
    const root = temporaryRoot();
    const base = { baseRuntimeRoot: join(root, "base"), userDataPath: join(root, "user"), allowProvisioning: true };
    await expect(prepareBestAcceleratorRuntime({ ...base, hardware: radeon, rollout: all }, fakePrepare(root, { rocm: null, directml: 3 })))
      .resolves.toMatchObject({ effectiveBackend: "directml", backendChoice: { measurements: [{ backend: "rocm", verified: false }, { backend: "directml", verified: true }] } });
    const fallback = parseAcceleratorRollout(["directml-fallback"]);
    const nvidia = { ...windows, gpuVendor: "nvidia", gpuModel: "NVIDIA GeForce RTX 2060" };
    const prepare = fakePrepare(root, { cuda: null, directml: 4 });
    await expect(prepareBestAcceleratorRuntime({ ...base, userDataPath: join(root, "other"), hardware: nvidia, rollout: fallback }, prepare))
      .resolves.toMatchObject({ effectiveBackend: "directml" });
    expect(prepare.mock.calls.map(([call]) => call.preferredBackend)).toEqual(["cuda", "directml"]);
    // Without a rollout the single certified pack is prepared exactly as before.
    const single = fakePrepare(root, { cuda: 1 });
    await prepareBestAcceleratorRuntime({ ...base, hardware: nvidia }, single);
    expect(single.mock.calls.map(([call]) => call.preferredBackend)).toEqual([undefined]);
  });
});
