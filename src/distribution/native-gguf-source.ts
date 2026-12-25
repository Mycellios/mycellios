import type {
  RuntimePipelineManifestV2,
  RuntimeVirtualStageManifest,
} from "./runtime-manifest.js";
import { isRecord } from "./python-value-guards.js";
import { ggufManifestReferenceFields, matchesGgufManifestReference, type GgufTensorManifest } from "../contracts/gguf-tensor-manifest.js";

/**
 * A pinned quantized GGUF from which every node builds its own stage package.
 *
 * The coordinator seals this source, and the engine that runs the stages,
 * into the launch description. Each node receives or fetches the tensor
 * manifest, checks it against `tensorManifestId`, downloads only
 * its stage's tensors by HTTPS range and verifies each one before building
 * the package (`python -m distributed_runtime.native_gguf_remote fetch-stage`).
 * The node's stage preparer then adds the package and, for llama.cpp, its own
 * pinned build directory to the local command.
 */
export const NATIVE_GGUF_SOURCE_SCHEMA = "mycellios-native-gguf-source/1";

export type NativeGgufExecutor = "torch" | "llama-cpp" | "magnitude-lfm2";

// Manual trials only. Select one complete profile before comparing any field.
export const LFM2_PROFILES = [
  {
    sha256: "be036a757295e550098b85e13f6af2735d0fa73b41e1156a40c7d8e8e32a5766",
    size: 379_217_632,
    identity: "sha256:d79e817ee0d4adc1ab5804a33a7f6adc1fc73d6133dc7b490c02e021ea9c1c82",
    manifest: "d111daae116c5e4fc2a62492d6e6593005b349dbc1b59cce7be866828b4a8bf4",
    source: "hf://LiquidAI/LFM2.5-350M",
    revision: "9921cd4d82c0e3986887aa4b376f9446729ef8a3",
    hiddenSize: 1024,
  },
  {
    sha256: "f6b981dcb86917fa463f78a362320bd5e2dc45445df147287eedb85e5a30d26a",
    size: 1_246_253_888,
    identity: "sha256:5159ea0df4dd845c7c19dc004e469c43d89371febc12171bef89047d287f57c3",
    manifest: "0d5aa66ece49374d2f5e8b1224a7ad3136cc460c36322fa3ff1239ddf90c842e",
    source: "hf://LiquidAI/LFM2.5-1.2B-Instruct",
    revision: "b9d816ab510f9a28dca37cb182e9da8b0226e13c",
    hiddenSize: 2048,
  },
] as const;

export interface PythonNativeGgufSourceConfiguration {
  schema: typeof NATIVE_GGUF_SOURCE_SCHEMA;
  artifactUrl: string;
  artifactSha256: string;
  artifactSizeBytes: number;
  tensorManifestUrl?: string | undefined;
  tensorManifest?: GgufTensorManifest | undefined;
  tensorManifestId: string;
  executor: NativeGgufExecutor;
  /** Sealed by the coordinator. Older/manual launches may omit it. */
  llamaCpp?: { contextTokens: number; maxSequences: number; maxChunkTokens?: number; waitingTokens?: number };
}

/** Host-local flags only a node's preparer may add, never the coordinator. */
export const LLAMA_CPP_HOST_FLAGS = [
  "--llama-cpp-build-dir",
  "--llama-cpp-build",
  "--llama-cpp-view-cache",
  "--llama-cpp-gpu-layers",
] as const;

/** Tokens of the conversations that may wait in the RAM of a node. */
export const MAX_LLAMA_CPP_WAITING_TOKENS = 10_000_000;
/** The most that a stage on CPU computes at once (native_gguf_runtime.py). */
const MAX_LLAMA_CPP_CHUNK_TOKENS = 256;
/** The words of the other chats wait behind a chunk, so no link may take longer to send it. */
const MAX_CHUNK_TRANSFER_MS = 200;
const LLAMA_CPP_BUILD = /^llama\.cpp-b\d{1,8}-[a-z0-9]+(?:-[a-z0-9]+){0,4}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_URL_LENGTH = 2_048;

interface SourceContext {
  runtimeModel: {
    snapshotIdentity?: string;
    artifactIdentity?: string;
    canonicalSource?: string;
    canonicalRevision?: string | null;
  };
  /** True when any per-stage native, RAM-backed MoE or paged-KV binding exists. */
  hasStageBindings: boolean;
  hasStagePackageIdentities: boolean;
  retainedSessions: number;
  retainedSessionTokens: number;
}

export function normalizeNativeGgufSource(
  manifest: RuntimePipelineManifestV2,
  value: unknown,
  context: SourceContext,
): PythonNativeGgufSourceConfiguration | null {
  if (value === undefined) return null;
  if (!isRecord(value)) throw new Error("python_native_gguf_source_is_invalid");
  const keys = Object.keys(value).sort();
  const expected = [
    "artifactSha256",
    "artifactSizeBytes",
    "artifactUrl",
    "executor",
    ...(value.llamaCpp === undefined ? [] : ["llamaCpp"]),
    "schema",
    ...(value.tensorManifest === undefined ? [] : ["tensorManifest"]),
    "tensorManifestId",
    ...(value.tensorManifestUrl === undefined ? [] : ["tensorManifestUrl"]),
  ];
  if (keys.join(",") !== expected.join(",")) {
    throw new Error("python_native_gguf_source_keys_are_invalid");
  }
  if (value.schema !== NATIVE_GGUF_SOURCE_SCHEMA) {
    throw new Error("python_native_gguf_source_schema_is_invalid");
  }
  const source: PythonNativeGgufSourceConfiguration = {
    schema: NATIVE_GGUF_SOURCE_SCHEMA,
    artifactUrl: httpsUrl(value.artifactUrl, "artifact_url"),
    artifactSha256: digest(value.artifactSha256, "artifact_sha256"),
    artifactSizeBytes: positiveInteger(value.artifactSizeBytes, "artifact_size_bytes"),
    ...(value.tensorManifest !== undefined
      ? { tensorManifest: ggufManifestReferenceFields.tensorManifest.unwrap().parse(value.tensorManifest) } : {}),
    ...(value.tensorManifestUrl !== undefined
      ? { tensorManifestUrl: httpsUrl(value.tensorManifestUrl, "tensor_manifest_url") } : {}),
    tensorManifestId: digest(value.tensorManifestId, "tensor_manifest_id"),
    executor: executor(value.executor),
  };
  if (!matchesGgufManifestReference(source)) throw new Error("python_native_gguf_source_manifest_reference_is_invalid");
  if (value.llamaCpp !== undefined) {
    const budget = value.llamaCpp;
    if (source.executor !== "llama-cpp" || !isRecord(budget)
        || !/^contextTokens,(?:maxChunkTokens,)?maxSequences(?:,waitingTokens)?$/.test(Object.keys(budget).sort().join(","))) {
      throw new Error("python_llama_cpp_budget_is_invalid");
    }
    const contextTokens = positiveInteger(budget.contextTokens, "context_tokens");
    const maxSequences = positiveInteger(budget.maxSequences, "max_sequences");
    const maxChunkTokens = budget.maxChunkTokens === undefined ? 0 : positiveInteger(budget.maxChunkTokens, "max_chunk_tokens");
    const waitingTokens = budget.waitingTokens === undefined ? 0 : positiveInteger(budget.waitingTokens, "waiting_tokens");
    const active = Math.max(manifest.plans.prefill.microBatchSize, manifest.plans.decode.microBatchSize);
    // With tokens for them, the retained conversations wait outside the sequences.
    const waits = waitingTokens > 0 && context.retainedSessionTokens > 0 && context.retainedSessionTokens <= waitingTokens;
    if (contextTokens < 128 || contextTokens > 1_048_576 || maxSequences > 4 || waitingTokens > MAX_LLAMA_CPP_WAITING_TOKENS
      || maxChunkTokens > MAX_LLAMA_CPP_CHUNK_TOKENS
      || (waitingTokens > 0 && context.retainedSessions > 0 && !waits)
      || active + (waits ? 0 : context.retainedSessions) > maxSequences) {
      throw new Error("python_llama_cpp_budget_is_invalid");
    }
    source.llamaCpp = { contextTokens, maxSequences, ...(maxChunkTokens ? { maxChunkTokens } : {}),
      ...(waitingTokens ? { waitingTokens } : {}) };
  }
  const model = context.runtimeModel;
  if (
    model.snapshotIdentity === undefined
    || model.artifactIdentity === undefined
    || model.canonicalSource === undefined
    || model.canonicalRevision === undefined
  ) {
    throw new Error("python_native_gguf_source_requires_global_model_coordinates");
  }
  const lfm2 = LFM2_PROFILES.find(profile => profile.sha256 === source.artifactSha256);
  if (source.executor === "magnitude-lfm2" && (
    !lfm2
    || source.artifactSizeBytes !== lfm2.size
    || source.tensorManifestId !== lfm2.manifest
    || model.artifactIdentity !== lfm2.identity
    || model.canonicalSource !== lfm2.source
    || model.canonicalRevision !== lfm2.revision
    || manifest.plans.decode.speculation.mode !== "disabled"
    || Math.max(manifest.plans.prefill.microBatchSize, manifest.plans.decode.microBatchSize) + context.retainedSessions > 4
    || manifest.totalLayers !== 16 || manifest.hiddenSize !== lfm2.hiddenSize
    || manifest.plans.prefill.activationCodec !== "fp16" || manifest.plans.decode.activationCodec !== "fp16"
  )) {
    throw new Error("magnitude_lfm2_source_or_plan_is_invalid");
  }
  if (context.hasStageBindings || context.hasStagePackageIdentities) {
    throw new Error("python_native_gguf_source_conflicts_with_stage_bindings");
  }
  for (const plan of [manifest.plans.prefill, manifest.plans.decode]) {
    for (const stage of plan.stages) assertPlainStage(stage);
  }
  return source;
}

/**
 * The largest chunk for a model with experts: the more tokens at once, the fewer
 * times a node uses an expert for only a few of them.
 */
export function largestExpertChunk(slowestLinkMbps: number, bytesPerToken: number): number {
  const sent = Math.floor(slowestLinkMbps * 125 * MAX_CHUNK_TRANSFER_MS / bytesPerToken);
  return Math.max(1, Math.min(MAX_LLAMA_CPP_CHUNK_TOKENS, sent));
}

/** The most that a chunk of a prompt may have. The root chooses the size for each text. */
export function maxPrefillChunkTokens(planned: number, source: PythonNativeGgufSourceConfiguration | null | undefined): number {
  return Math.max(planned, source?.llamaCpp?.maxChunkTokens ?? 0);
}

/** Coordinator-rendered flags; the package and host paths come from the node. */
export function nativeGgufSourceArguments(
  source: PythonNativeGgufSourceConfiguration | null | undefined,
): string[] {
  if (!source) return [];
  const args = ["--native-gguf-executor", source.executor];
  if (source.llamaCpp) {
    args.push("--llama-cpp-max-sequences", String(source.llamaCpp.maxSequences),
      "--llama-cpp-context-tokens", String(source.llamaCpp.contextTokens), "--llama-cpp-compact-cpu");
    // Nodes from before this option do not start with it.
    if (source.llamaCpp.waitingTokens) args.push("--llama-cpp-waiting-tokens", String(source.llamaCpp.waitingTokens));
  }
  return args;
}

/**
 * Guard for a command about to start on a node. The executor flag may appear
 * once with a known value; llama.cpp host flags only beside the llama.cpp
 * executor and a sealed native package binding.
 */
export function validateNativeGgufExecutorArguments(
  args: readonly unknown[],
  hasNativeBinding: boolean,
): void {
  const executors = flagValues(args, "--native-gguf-executor");
  if (executors.length > 1) throw new Error("native_gguf_executor_flag_is_repeated");
  const chosen = executors[0];
  if (executors.length && chosen !== "torch" && chosen !== "llama-cpp" && chosen !== "magnitude-lfm2") {
    throw new Error("native_gguf_executor_is_invalid");
  }
  if (chosen === "magnitude-lfm2" && !hasNativeBinding) {
    throw new Error("magnitude_lfm2_executor_requires_native_gguf_package");
  }
  const hostFlags = LLAMA_CPP_HOST_FLAGS.filter((flag) => args.includes(flag));
  const slots = flagValues(args, "--llama-cpp-max-sequences");
  const context = flagValues(args, "--llama-cpp-context-tokens");
  const waiting = flagValues(args, "--llama-cpp-waiting-tokens");
  const compact = args.filter(arg => arg === "--llama-cpp-compact-cpu").length;
  if (chosen !== "llama-cpp") {
    if (hostFlags.length || slots.length || context.length || waiting.length || compact) {
      throw new Error("llama_cpp_flags_require_llama_cpp_executor");
    }
    return;
  }
  if ((slots.length || context.length || waiting.length || compact) && (slots.length !== 1 || context.length !== 1
    || waiting.length > 1 || (waiting.length === 1
      && (!/^[1-9]\d*$/.test(String(waiting[0])) || Number(waiting[0]) > MAX_LLAMA_CPP_WAITING_TOKENS))
    || compact !== 1 || !/^[1-4]$/.test(String(slots[0])) || !/^[1-9]\d{2,6}$/.test(String(context[0]))
    || Number(context[0]) < 128 || Number(context[0]) > 1_048_576)) {
    throw new Error("llama_cpp_budget_is_invalid");
  }
  if (!hasNativeBinding) throw new Error("llama_cpp_executor_requires_native_gguf_package");
  for (const flag of ["--llama-cpp-build-dir", "--llama-cpp-build", "--llama-cpp-view-cache"]) {
    if (flagValues(args, flag).length !== 1) throw new Error(`llama_cpp_flag_is_missing:${flag}`);
  }
  if (!LLAMA_CPP_BUILD.test(String(flagValues(args, "--llama-cpp-build")[0]))) {
    throw new Error("llama_cpp_build_is_invalid");
  }
  const gpuLayers = flagValues(args, "--llama-cpp-gpu-layers");
  if (gpuLayers.length > 1 || (gpuLayers.length === 1 && !/^(?:0|[1-9]\d{0,3})$/.test(String(gpuLayers[0])))) {
    throw new Error("llama_cpp_gpu_layers_is_invalid");
  }
}

export function isLlamaCppBuild(value: unknown): value is string {
  return typeof value === "string" && LLAMA_CPP_BUILD.test(value);
}

function assertPlainStage(stage: RuntimeVirtualStageManifest): void {
  if (
    stage.execution !== undefined
    || stage.macroWave !== undefined
    || stage.dense !== undefined
    || stage.members.length !== 1
  ) {
    throw new Error(`python_native_gguf_source_stage_is_not_plain:${stage.stageId}`);
  }
}

function flagValues(args: readonly unknown[], flag: string): unknown[] {
  return args.flatMap((argument, index) => argument === flag ? [args[index + 1]] : []);
}

function httpsUrl(value: unknown, name: string): string {
  let url: URL;
  try {
    if (typeof value !== "string" || value.length > MAX_URL_LENGTH) throw new Error();
    url = new URL(value);
  } catch {
    throw new Error(`python_native_gguf_source_${name}_is_invalid`);
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.href !== value) {
    throw new Error(`python_native_gguf_source_${name}_is_invalid`);
  }
  return value as string;
}

function digest(value: unknown, name: string): string {
  if (typeof value !== "string" || !SHA256.test(value)) {
    throw new Error(`python_native_gguf_source_${name}_is_invalid`);
  }
  return value;
}

function positiveInteger(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new Error(`python_native_gguf_source_${name}_is_invalid`);
  }
  return value as number;
}

function executor(value: unknown): NativeGgufExecutor {
  if (value !== "torch" && value !== "llama-cpp" && value !== "magnitude-lfm2") {
    throw new Error("python_native_gguf_source_executor_is_invalid");
  }
  return value;
}
