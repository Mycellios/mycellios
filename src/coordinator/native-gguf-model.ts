import { ggufTensorManifestSchema, type GgufTensorManifest } from "../contracts/gguf-tensor-manifest.js";
import { compileGgufModelProfile } from "../distribution/gguf-model-profile.js";
import { llamaCppSequenceSlots, minimumRouteMemory } from "../distribution/cost-model.js";
import type { AutoDistributionConfig } from "../distribution/auto-distribute.js";
import { NATIVE_GGUF_SOURCE_SCHEMA } from "../distribution/native-gguf-source.js";
import type { EngineActivationAuthority } from "./engine-activation-authority.js";
import type { NativeGgufModel } from "./model-activation-manager.js";
import { inspectHubModelCapacity, modelCapacityProfile, type ModelCapacityInput } from "./model-catalog.js";

const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 60_000;

export type ManifestFetcher = (url: string, maxBytes: number) => Promise<string>;
type ResolvedGguf = NativeGgufModel & {
  modelType: string | null;
  architecture: string | null;
  weightBytes: number;
};

/**
 * Resolve the certified GGUF of the engine activation authority for the one
 * model it certifies. The tensor manifest is fetched once, accepted only with
 * the pinned id and artifact identity, and then kept in memory. Any other
 * model keeps its safetensors route.
 */
export function createNativeGgufModelResolver(
  authority: EngineActivationAuthority,
  fetchManifest: ManifestFetcher = fetchBoundedText,
): (model: { id: string; source: string; revision: string | null }) => Promise<ResolvedGguf | null> {
  const artifact = authority.artifact;
  let manifest: Promise<GgufTensorManifest> | null = null;
  return async (model) => {
    if (!artifact || model.source !== authority.descriptor.model.modelId) return null;
    if (model.revision !== null && model.revision !== "main" && model.revision !== authority.descriptor.model.revision) {
      throw new Error("gguf_requested_revision_does_not_match_authority");
    }
    manifest ??= loadManifest(artifact, fetchManifest).catch((error: unknown) => {
      manifest = null;
      throw error;
    });
    const verified = await manifest;
    const config = JSON.parse(verified.configText) as Record<string, unknown>;
    return {
      modelType: typeof config.model_type === "string" ? config.model_type : null,
      architecture: Array.isArray(config.architectures) && typeof config.architectures[0] === "string"
        ? config.architectures[0] : null,
      weightBytes: verified.tensors.reduce((sum, tensor) => sum + tensor.sizeBytes, 0),
      profile: compileGgufModelProfile(verified, {
        modelId: model.source,
        canonicalSource: `hf://${authority.descriptor.model.modelId}`,
        canonicalRevision: authority.descriptor.model.revision,
      }),
      source: {
        schema: NATIVE_GGUF_SOURCE_SCHEMA,
        artifactUrl: artifact.url,
        artifactSha256: artifact.sha256,
        artifactSizeBytes: artifact.sizeBytes,
        tensorManifestUrl: artifact.tensorManifestUrl,
        tensorManifestId: artifact.tensorManifestId,
        executor: artifact.executor,
      },
    };
  };
}

/** Catalog inspection and execution share a single verified tensor manifest.
 * No safetensors index or full checkpoint is needed for a llama.cpp route. */
export function createNativeCapacityInspector(
  authorities: ReadonlyMap<string, EngineActivationAuthority>,
  resolvers: ReadonlyMap<string, ReturnType<typeof createNativeGgufModelResolver>>,
  config: Pick<AutoDistributionConfig, "runtime" | "workload">,
) {
  const active = config.workload.concurrentSequences;
  const retained = config.runtime.llamaCppRetainedSessions ?? 0;
  function modelCapacityKey(source: string): string | null {
    const authority = authorities.get(source);
    const artifact = authority?.artifact;
    return authority && artifact?.executor === "llama-cpp"
      ? ["llama-cpp-v1", artifact.tensorManifestId, authority.descriptor.model.revision, active, retained].join("/")
      : null;
  }
  async function modelCapacityInspector(input: ModelCapacityInput, fetcher?: typeof fetch) {
    const nativeCapacityKey = modelCapacityKey(input.source);
    if (!nativeCapacityKey) return inspectHubModelCapacity(input, fetcher);
    const resolved = await resolvers.get(input.source)?.({
      id: input.source, source: input.source, revision: input.revision,
    });
    if (!resolved || resolved.source.executor !== "llama-cpp" || !resolved.profile.source.canonicalRevision) {
      throw new Error("gguf_capacity_source_unavailable");
    }
    const { model } = resolved.profile;
    const memory = minimumRouteMemory(model, {
      contextTokens: input.contextTokens,
      concurrentSequences: active,
      llamaCppSlots: llamaCppSequenceSlots(active, retained),
    }, input.minimumNodes);
    return modelCapacityProfile({
      source: input.source, revision: resolved.profile.source.canonicalRevision, nativeCapacityKey,
      architecture: resolved.architecture, modelType: resolved.modelType, weightBytes: resolved.weightBytes,
      totalLayers: model.layers.length, hiddenSize: model.layers[0]!.activationElements,
      requiredVramMiB: Math.ceil(memory.totalBytes / (1024 * 1024)),
      minimumStageVramMiB: Math.ceil(memory.smallestStageBytes / (1024 * 1024)),
      minimumNodes: input.minimumNodes, contextTokens: input.contextTokens,
    });
  }
  return { modelCapacityKey, modelCapacityInspector };
}

async function loadManifest(
  artifact: NonNullable<EngineActivationAuthority["artifact"]>,
  fetchManifest: ManifestFetcher,
): Promise<GgufTensorManifest> {
  let document: unknown;
  try {
    document = JSON.parse(await fetchManifest(artifact.tensorManifestUrl, MAX_MANIFEST_BYTES));
  } catch (error) {
    throw new Error(`gguf_tensor_manifest_unavailable:${error instanceof Error ? error.message : "unknown"}`);
  }
  const parsed = ggufTensorManifestSchema.safeParse(document);
  if (!parsed.success) throw new Error("gguf_tensor_manifest_is_invalid");
  const manifest = parsed.data;
  if (manifest.manifestId !== artifact.tensorManifestId) {
    throw new Error("gguf_tensor_manifest_is_not_the_pinned_one");
  }
  if (manifest.source.sha256 !== artifact.sha256 || manifest.source.sizeBytes !== artifact.sizeBytes) {
    throw new Error("gguf_tensor_manifest_names_another_artifact");
  }
  return manifest;
}

async function fetchBoundedText(url: string, maxBytes: number): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: "follow" });
  if (response.status !== 200 || !response.body) throw new Error(`http_${response.status}`);
  if (!response.url.startsWith("https://")) throw new Error("redirect_left_https");
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new Error("manifest_too_large");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("manifest_too_large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
