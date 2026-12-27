import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  prepareAcceleratorRuntime,
  selectAcceleratorPack,
  type AcceleratorBackend,
  type AcceleratorHardware,
  type AcceleratorProgressEvent,
  type AcceleratorRuntimeResult,
  type EffectiveRuntimeBackend,
  type PrepareAcceleratorRuntimeOptions,
} from "./accelerator-runtime.js";

/**
 * Phase 2 of specs/contribution-gpu-autosetup. Each newly enabled backend needs
 * physical qualification on that hardware before it is automatic, so these stay off
 * unless an administrator opts the node in (`MYCELLIOS_ACCELERATOR_ROLLOUT`, or
 * `accelerator-rollout.json` beside the node's protected configuration):
 *
 * - `directml-fallback`: a Windows GPU without a CUDA or ROCm pack (other Intel and
 *   AMD GPUs), or whose CUDA/ROCm pack fails, tries the DirectML pack instead of the CPU.
 * - `backend-race`: where ROCm and DirectML both apply (the Radeon 890M), measure the
 *   same physical probe on both once and keep the faster verified one.
 * - `linux-cuda`: Linux NVIDIA through the Linux CUDA pack (administrator opt-in).
 *
 * Every candidate still passes the physical FP16 probe before it is used.
 */
export const ACCELERATOR_ROLLOUT_FEATURES = ["directml-fallback", "backend-race", "linux-cuda"] as const;
export type AcceleratorRolloutFeature = typeof ACCELERATOR_ROLLOUT_FEATURES[number];
export type AcceleratorRollout = Readonly<Record<AcceleratorRolloutFeature, boolean>>;
export const DEFAULT_ACCELERATOR_ROLLOUT: AcceleratorRollout = Object.freeze({
  "directml-fallback": false, "backend-race": false, "linux-cuda": false,
});
export const ACCELERATOR_ROLLOUT_FILE = "accelerator-rollout.json";
const ROLLOUT_SCHEMA = "mycellios-accelerator-rollout/1";

export function parseAcceleratorRollout(values: Iterable<string>): AcceleratorRollout {
  const enabled = new Set([...values].map((value) => value.trim().toLowerCase()).filter(Boolean));
  return Object.freeze(Object.fromEntries(ACCELERATOR_ROLLOUT_FEATURES.map((feature) => [feature, enabled.has(feature)])) as Record<AcceleratorRolloutFeature, boolean>);
}

/** The environment list and the protected configuration file together; unknown names are ignored. */
export async function readAcceleratorRollout(
  configurationDirectory: string | undefined,
  environment: string | undefined = process.env.MYCELLIOS_ACCELERATOR_ROLLOUT,
): Promise<AcceleratorRollout> {
  const values = (environment ?? "").split(",");
  if (configurationDirectory) {
    const path = join(configurationDirectory, ACCELERATOR_ROLLOUT_FILE);
    try {
      const info = await lstat(path);
      if (info.isFile() && !info.isSymbolicLink() && info.size <= 4_096) {
        const value = JSON.parse(await readFile(path, "utf8")) as { schema?: unknown; enable?: unknown };
        if (value?.schema === ROLLOUT_SCHEMA && Array.isArray(value.enable)) {
          values.push(...value.enable.filter((item): item is string => typeof item === "string"));
        }
      }
    } catch { /* An absent or unreadable opt-in keeps the qualified defaults. */ }
  }
  return parseAcceleratorRollout(values);
}

const VIRTUAL_ADAPTER = /\b(?:microsoft basic (?:display|render)|remote display|remotefx|hyper-v|virtual (?:display|desktop|gpu|adapter)|vmware|virtualbox|vbox|parsec|citrix|spacedesk|indirect display|idd|qxl|virtio|bochs|cirrus|llvmpipe|swiftshader)\b/i;

/** Virtual, remote-display and software adapters never run contribution work. */
export function isVirtualDisplayAdapter(model: string | undefined): boolean {
  return VIRTUAL_ADAPTER.test(model ?? "");
}

/**
 * The backends to try for one adapter, best first. Without a rollout this is exactly
 * the single certified pack `selectAcceleratorPack` chooses.
 */
export function acceleratorBackendCandidates(
  hardware: AcceleratorHardware,
  preferred: "auto" | EffectiveRuntimeBackend = "auto",
  rollout: AcceleratorRollout = DEFAULT_ACCELERATOR_ROLLOUT,
): AcceleratorBackend[] {
  if (preferred === "cpu" || isVirtualDisplayAdapter(hardware.gpuModel)) return [];
  const platform = hardware.platform ?? process.platform;
  if (platform === "linux" && !rollout["linux-cuda"]) return [];
  if (preferred !== "auto") return selectAcceleratorPack(hardware, preferred) ? [preferred] : [];
  const arch = hardware.arch ?? process.arch;
  const vendor = (hardware.gpuVendor ?? "").trim().toLowerCase();
  const nvidia = vendor === "nvidia" || /nvidia|\b(?:rtx|gtx)\b/i.test(hardware.gpuModel ?? "");
  const candidates: AcceleratorBackend[] = [];
  const primary = selectAcceleratorPack(hardware)?.backend;
  if (primary) candidates.push(primary);
  if (rollout["linux-cuda"] && !primary && platform === "linux" && arch === "x64" && nvidia &&
      selectAcceleratorPack(hardware, "cuda")) {
    candidates.push("cuda");
  }
  if (rollout["directml-fallback"] && platform === "win32" && arch === "x64" && primary !== "directml" &&
      selectAcceleratorPack(hardware, "directml")) {
    candidates.push("directml");
  }
  return candidates;
}

/** Ranking tier of the best pack this build has for an adapter. */
export function acceleratorPackTier(backend: AcceleratorBackend | undefined): number {
  return backend === undefined ? 0 : backend === "directml" ? 1 : 2;
}

export interface AcceleratorBackendMeasurement {
  backend: AcceleratorBackend;
  matmulMilliseconds: number | null;
  verified: boolean;
}

export interface AcceleratorBackendChoice {
  schema: "mycellios-accelerator-backend-choice/1";
  gpuModel: string;
  candidates: AcceleratorBackend[];
  measurements: AcceleratorBackendMeasurement[];
  selected: AcceleratorBackend;
  decidedAt: string;
}

export type BestAcceleratorRuntimeResult = AcceleratorRuntimeResult & { backendChoice?: AcceleratorBackendChoice | undefined };

const BACKEND_CHOICE_FILE = "accelerator-backend-choice.json";
const RACED_BACKENDS: ReadonlySet<AcceleratorBackend> = new Set(["rocm", "directml"]);

/**
 * Prepares the most capable verified backend for the selected adapter: the certified
 * pack first, then (under the rollout) DirectML; where ROCm and DirectML both apply,
 * both are measured once and the faster verified one is kept and recorded.
 */
export async function prepareBestAcceleratorRuntime(
  options: PrepareAcceleratorRuntimeOptions & { rollout?: AcceleratorRollout | undefined },
  prepare: typeof prepareAcceleratorRuntime = prepareAcceleratorRuntime,
): Promise<BestAcceleratorRuntimeResult> {
  const rollout = options.rollout ?? DEFAULT_ACCELERATOR_ROLLOUT;
  const preferred = options.preferredBackend ?? "auto";
  const candidates = acceleratorBackendCandidates(options.hardware, preferred, rollout);
  if ((options.hardware.platform ?? process.platform) === "linux" && candidates.length === 0) {
    return prepare({ ...options, preferredBackend: "cpu" });
  }
  // The qualified single-pack path stays exactly as it was; a lone rollout candidate
  // (DirectML for an unlisted GPU, Linux CUDA) is asked for by name.
  if (preferred !== "auto" || candidates.length < 2) {
    const only = candidates[0];
    return await prepare(only && only !== selectAcceleratorPack(options.hardware)?.backend ? { ...options, preferredBackend: only } : options);
  }
  const gpuModel = options.hardware.gpuModel?.trim() ?? "";
  const choicePath = resolve(options.userDataPath, BACKEND_CHOICE_FILE);
  const previous = await readBackendChoice(choicePath, gpuModel, candidates);
  const ordered = previous ? [previous.selected, ...candidates.filter((backend) => backend !== previous.selected)] : candidates;
  const raced = !previous && rollout["backend-race"] ? candidates.filter((backend) => RACED_BACKENDS.has(backend)) : [];
  // Each attempt reports its own 0..100 progress; keep one monotonic sequence and bar.
  let sequence = 0;
  let floor = 0;
  const attempt = async (backend: AcceleratorBackend, index: number, count: number) => await prepare({
    ...options, preferredBackend: backend,
    onProgress: options.onProgress && ((event: AcceleratorProgressEvent) => {
      floor = Math.max(floor, Math.min(100, (index * 100 + event.percent) / count));
      options.onProgress?.({ ...event, sequence: ++sequence, percent: floor });
    }),
  });
  if (raced.length >= 2) {
    const results: AcceleratorRuntimeResult[] = [];
    for (const [index, backend] of raced.entries()) results.push(await attempt(backend, index, raced.length));
    const verified = results.filter((result) => result.status === "gpu-ready");
    const measurements = raced.map((backend, index): AcceleratorBackendMeasurement => ({
      backend, verified: results[index]!.status === "gpu-ready",
      matmulMilliseconds: results[index]!.status === "gpu-ready" ? results[index]!.probe?.matmulMilliseconds ?? null : null,
    }));
    if (verified.length > 0) {
      const best = [...verified].sort((left, right) =>
        (left.probe?.matmulMilliseconds ?? Number.POSITIVE_INFINITY) - (right.probe?.matmulMilliseconds ?? Number.POSITIVE_INFINITY))[0]!;
      const backendChoice: AcceleratorBackendChoice = {
        schema: "mycellios-accelerator-backend-choice/1", gpuModel, candidates, measurements,
        selected: best.effectiveBackend as AcceleratorBackend, decidedAt: new Date().toISOString(),
      };
      await writeBackendChoice(choicePath, backendChoice).catch(() => undefined);
      // Only the kept runtime stays installed; the package cache is untouched.
      for (const result of verified) {
        if (result !== best && resolve(result.runtimeRoot) !== resolve(options.baseRuntimeRoot) &&
            resolve(result.runtimeRoot) !== resolve(best.runtimeRoot)) {
          await rm(result.runtimeRoot, { recursive: true, force: true }).catch(() => undefined);
        }
      }
      options.onProgress?.({
        ...readyEvent(best, ++sequence),
        message: `${best.deviceName}: ${measurements.map((item) => `${item.backend.toUpperCase()} ${item.matmulMilliseconds === null ? "unverified" : `${item.matmulMilliseconds} ms`}`).join(", ")}. Keeping ${best.effectiveBackend.toUpperCase()}.`,
      });
      return { ...best, backendChoice };
    }
    // Neither raced backend verified: fall through to the remaining candidates.
    const remaining = candidates.filter((backend) => !raced.includes(backend));
    let last = results.at(-1)!;
    for (const [index, backend] of remaining.entries()) {
      last = await attempt(backend, index, remaining.length);
      if (last.status === "gpu-ready") return last;
    }
    return last;
  }
  let last: AcceleratorRuntimeResult | undefined;
  for (const [index, backend] of ordered.entries()) {
    last = await attempt(backend, index, ordered.length);
    if (last.status === "gpu-ready") return previous ? { ...last, backendChoice: previous } : last;
  }
  return last!;
}

function readyEvent(result: AcceleratorRuntimeResult, sequence: number): AcceleratorProgressEvent {
  return {
    sequence, at: new Date().toISOString(), phase: "ready", backend: result.effectiveBackend as AcceleratorBackend,
    gpuVendor: null, gpuModel: result.deviceName, cpuAvailable: true, percent: 100, message: "", recordLog: true,
  };
}

async function readBackendChoice(path: string, gpuModel: string, candidates: readonly AcceleratorBackend[]) {
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as Partial<AcceleratorBackendChoice>;
    const same = value.schema === "mycellios-accelerator-backend-choice/1" && value.gpuModel === gpuModel &&
      Array.isArray(value.candidates) && value.candidates.length === candidates.length &&
      value.candidates.every((backend, index) => backend === candidates[index]) &&
      typeof value.selected === "string" && candidates.includes(value.selected);
    return same ? value as AcceleratorBackendChoice : undefined;
  } catch { return undefined; }
}

async function writeBackendChoice(path: string, value: AcceleratorBackendChoice): Promise<void> {
  await mkdir(resolve(path, ".."), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}
