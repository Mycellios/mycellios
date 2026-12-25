import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DynamicModelActivationManager } from "../src/coordinator/model-activation-manager.js";
import { fetchNativeGgufStage } from "../src/worker/native-gguf-stage-preparer.js";
import { engineRuntimeGgufSourceSchema } from "../src/contracts/evidence-challenge.js";
import type { StoredRequestedModel } from "../src/storage/store.js";
import {
  ENGINE_ACTIVATION_AUTHORITY_SCHEMA,
  engineActivationAuthoritySchema,
} from "../src/coordinator/engine-activation-authority.js";
import { createNativeCapacityInspector, createNativeGgufModelResolver } from "../src/coordinator/native-gguf-model.js";
import { requestedModelCapacityViews } from "../src/coordinator/model-catalog.js";
import { minimumRouteMemory, stageMemoryBytes } from "../src/distribution/cost-model.js";
import {
  ggufTensorManifestIdentity,
  ggufTensorManifestSchema,
  type GgufTensorManifest,
} from "../src/contracts/gguf-tensor-manifest.js";
import {
  ENGINE_CERTIFICATION_SCHEMA,
  ENGINE_FAMILY_DESCRIPTOR_SCHEMA,
  sealEngineCertification,
} from "../src/contracts/engine-family.js";
import { sha256CanonicalEvidence } from "../src/core/json.js";
import { LLAMA_CPP_ARCHIVE_SHA256, LLAMA_CPP_STAGE_BUILDS } from "../src/contracts/native-launch-compatibility.js";
import {
  compileAutoDistribution,
  profileCompatibleModel,
  parseAutoDistributionConfig,
  type AutoDistributionConfig,
} from "../src/distribution/auto-distribute.js";
import { compileGgufModelProfile, ggufNativeModelIdentity } from "../src/distribution/gguf-model-profile.js";

const MIB = 1024 * 1024;
const MODEL = "HuggingFaceTB/SmolLM2-1.7B-Instruct";
const REVISION = "3".repeat(40);

function manifest(options: { tied?: boolean; layers?: number; configText?: string; experts?: boolean } = {}): GgufTensorManifest {
  const layers = options.layers ?? 8;
  const configText = options.configText ?? `${JSON.stringify({
    model_type: "llama", num_hidden_layers: layers, hidden_size: 2048,
    num_attention_heads: 32, num_key_value_heads: 8, tie_word_embeddings: options.tied ?? true,
  })}\n`;
  const tensors: Array<{ name: string; sizeBytes: number }> = [{ name: "token_embd.weight", sizeBytes: 80 * MIB }];
  for (let index = 0; index < layers; index += 1) {
    tensors.push({ name: `blk.${index}.attn_q.weight`, sizeBytes: 10 * MIB + index });
    tensors.push({ name: `blk.${index}.ffn_down${options.experts ? "_exps" : ""}.weight`, sizeBytes: 20 * MIB });
  }
  tensors.push({ name: "output_norm.weight", sizeBytes: 8_192 });
  if (options.tied === false) tensors.push({ name: "output.weight", sizeBytes: 90 * MIB });
  let offset = 4_096;
  const content = {
    schema: "gdlp-gguf-tensor-manifest/1" as const,
    source: { sha256: "a".repeat(64), sizeBytes: 0 },
    header: { sizeBytes: 4_096, sha256: "b".repeat(64) },
    architecture: options.experts ? "qwen3moe" : "llama",
    configText,
    tensors: tensors.map((tensor) => {
      const entry = { ...tensor, offset, sha256: "c".repeat(64) };
      offset += tensor.sizeBytes;
      return entry;
    }),
  };
  content.source.sizeBytes = offset;
  return ggufTensorManifestSchema.parse({ ...content, manifestId: ggufTensorManifestIdentity(content) });
}

function authority(pinned: GgufTensorManifest, executor: "torch" | "llama-cpp" = "llama-cpp") {
  const manifestDigest = `sha256:${pinned.manifestId}`;
  const descriptor = {
    schema: ENGINE_FAMILY_DESCRIPTOR_SCHEMA,
    familyId: "llama-cpp-gguf", version: "1.0.0", implementationDigest: `sha256:${"1".repeat(64)}`,
    tensorAbi: "mycellios-tensor-v1",
    model: { modelId: MODEL, revision: REVISION, manifestDigest,
      nativeAdapterId: "llama-cpp-gguf-v1", implementationContract: "mycellios-native-gguf-v1" },
    ownership: { embeddings: "head" as const, outputHead: "tail" as const, tokenizer: "root" as const, sharedTensorIds: [] },
    operations: ["prepare", "load", "prefill", "verify", "decode", "reset",
      "checkpoint", "rollback", "health", "receipt-observe", "unload"] as const,
    targets: [{ platform: "win32" as const, arch: "x64" as const, backend: "cpu" as const,
      runtimeAbi: "llama.cpp-b12613", quantizations: ["Q4_K_M"],
      context: { minTokens: 1, maxTokens: 4_096 }, graphMode: "optional" as const, minDriver: null }],
    boundaryConstraints: [],
  };
  return engineActivationAuthoritySchema.parse({
    schema: ENGINE_ACTIVATION_AUTHORITY_SCHEMA,
    descriptor,
    certification: sealEngineCertification({
      schema: ENGINE_CERTIFICATION_SCHEMA,
      descriptorDigest: sha256CanonicalEvidence(descriptor), sourceId: `sha256:${"3".repeat(64)}`,
      artifactManifestDigest: manifestDigest, status: "certified",
      validFrom: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      targets: descriptor.targets, hardwareClasses: ["amd-test-gpu"],
      parity: [{ kind: "tokens", evidenceDigest: `sha256:${"4".repeat(64)}`, evidenceClass: "lan" }],
    }),
    artifact: {
      format: "gguf",
      url: "https://huggingface.co/org/model-GGUF/resolve/0123/model-q4_k_m.gguf",
      sha256: pinned.source.sha256,
      sizeBytes: pinned.source.sizeBytes,
      tensorManifestUrl: "https://models.example/model-q4_k_m.tensors.json",
      tensorManifestId: pinned.manifestId,
      executor,
    },
    probe: { kind: "qwen3-dense-v1", quantization: "Q4_K_M", attentionHeads: 32, kvHeads: 8, headDim: 64,
      referenceDecodeMsPerToken: 8, referencePrefillMsPerToken: 0.4, minimumSamples: 7 },
  });
}

describe("GGUF model profiles from a tensor manifest", () => {
  it("keeps the managed example bounded to opted-in workers and the coordinator's per-model source", () => {
    const config = parseAutoDistributionConfig(JSON.parse(readFileSync("config/auto-distribute.managed-gguf.example.json", "utf8")));
    expect(config.nodes.every(n => n.agent.kind === "managed")).toBe(true);
    expect(config.distribution.eligibleNodeIds).toEqual(config.nodes.map(n => n.id));
    expect(config.distribution.maximumStages).toBe(8);
    expect(config.distribution.measuredLinksOnly).toBe(true);
    // The route score includes each new worker's initial 0.95 reliability.
    expect(config.workload.minRouteAvailability).toBeLessThanOrEqual(0.95 ** 3);
    expect(config.workload.minRouteAvailability).toBeGreaterThanOrEqual(0.85);
    expect(config.runtime.nativeGgufSource).toBeUndefined();
    expect(config.coordinator?.url).toBe("http://127.0.0.1:8787");
    expect(config.workload.concurrentSequences).toBe(1);
  });

  it("computes the same model identity as the Python stage packages", () => {
    const pinned = manifest({ configText: '{"model_type": "llama", "name": "café"}\n' });
    // python: native_gguf._native_model_identity("a" * 64, sha256(configText))
    expect(ggufNativeModelIdentity(pinned))
      .toBe("sha256:3dde0f804c2b70b1fb4a7e956ede7e0899b1d973af05a250137e1b19942af78f");
  });

  it("budgets each block's quantized bytes and a tied head on both ends", () => {
    const profile = compileGgufModelProfile(manifest(), { modelId: MODEL, canonicalSource: `hf://${MODEL}`, canonicalRevision: REVISION });
    expect(profile.source.format).toBe("gguf");
    expect(profile.source.revision).toBeNull();
    expect(profile.source.artifactIdentity).toBe(ggufNativeModelIdentity(manifest()));
    expect(profile.source.snapshotIdentityUint64Hex).toBe(profile.source.artifactIdentity.slice(7, 23));
    expect(profile.model.layers).toHaveLength(8);
    expect(profile.model.layers[3]).toMatchObject({ weightBytes: 30 * MIB + 3, kvBytesPerToken: 2 * 8 * 64 * 2, activationElements: 2048 });
    expect(profile.model.tiedEmbeddingAndHead).toBe(true);
    expect(profile.model.lmHeadBytes).toBe(80 * MIB + 8_192);
    const untied = compileGgufModelProfile(manifest({ tied: false }), { modelId: MODEL, canonicalSource: `hf://${MODEL}`, canonicalRevision: REVISION });
    expect(untied.model.tiedEmbeddingAndHead).toBe(false);
    expect(untied.model.lmHeadBytes).toBe(90 * MIB + 8_192);
  });

  it("budgets every expert of a layer, which are all in memory, and the cache of its own heads", () => {
    const experts = manifest({ experts: true, configText: JSON.stringify({
      model_type: "qwen3_moe", architectures: ["Qwen3MoeForCausalLM"], num_hidden_layers: 8, hidden_size: 2048,
      num_attention_heads: 32, num_key_value_heads: 4, head_dim: 128, num_experts: 128, num_experts_per_tok: 8,
    }) });
    const { model } = compileGgufModelProfile(experts, { modelId: MODEL, canonicalSource: `hf://${MODEL}`, canonicalRevision: REVISION });
    expect(model.layers[3]).toMatchObject({ weightBytes: 30 * MIB + 3, kvBytesPerToken: 2 * 4 * 128 * 2, activationElements: 2048 });
  });

  it("rejects a manifest whose blocks do not cover the configured layers", () => {
    const short = manifest({ layers: 4, configText: `${JSON.stringify({
      num_hidden_layers: 5, hidden_size: 2048, num_attention_heads: 32 })}` });
    expect(() => compileGgufModelProfile(short, { modelId: MODEL, canonicalSource: `hf://${MODEL}`, canonicalRevision: REVISION }))
      .toThrow("gguf_profile_block_has_no_tensors:4");
  });

  it("plans a route whose every stage builds its package from the pinned GGUF", () => {
    const pinned = manifest();
    const profile = compileGgufModelProfile(pinned, { modelId: MODEL, canonicalSource: `hf://${MODEL}`, canonicalRevision: REVISION });
    const source = {
      schema: "mycellios-native-gguf-source/1" as const,
      artifactUrl: "https://huggingface.co/org/model-GGUF/resolve/0123/model-q4_k_m.gguf",
      artifactSha256: pinned.source.sha256,
      artifactSizeBytes: pinned.source.sizeBytes,
      tensorManifestUrl: "https://models.example/model-q4_k_m.tensors.json",
      tensorManifestId: pinned.manifestId,
      executor: "llama-cpp" as const,
    };
    const config = configFixture();
    config.runtime = { ...config.runtime, nativeGgufSource: source };
    const { launch, manifest: routeManifest } = compileAutoDistribution(config, profile);
    expect(launch.configuration.nativeGgufSource).toMatchObject(source);
    const withSource = (changes: Partial<typeof source>) => ({
      ...config, runtime: { ...config.runtime, nativeGgufSource: { ...source, ...changes } },
    });
    for (const changes of [{ tensorManifestId: "e".repeat(64) }, { artifactSha256: "e".repeat(64) }, { artifactSizeBytes: 13 }]) {
      expect(() => compileAutoDistribution(withSource(changes), profile)).toThrow("native_gguf_profile_artifact_mismatch");
    }
    for (const changes of [{ source: "org/different" }, { revision: "1".repeat(40) }]) {
      expect(() => compileAutoDistribution({ ...config, model: { ...config.model, ...changes } }, profile))
        .toThrow("native_gguf_profile_tokenizer_mismatch");
    }
    expect(routeManifest.plans.prefill.activationCodec).toBe("fp32");
    expect(routeManifest.plans.decode.activationCodec).toBe("fp32");
    const activeSequences = Math.max(
      routeManifest.plans.prefill.microBatchSize,
      routeManifest.plans.decode.microBatchSize,
    );
    expect(launch.configuration.maxRetainedSessions).toBe(0);
    const root = launch.launchOrder.find((process) => process.kind === "root-engine")!;
    const retainedFlag = root.command.args.indexOf("--max-retained-sessions");
    expect(retainedFlag).toBeGreaterThanOrEqual(0);
    expect(root.command.args[retainedFlag + 1]).toBe("0");
    expect(launch.runtimeModel).toMatchObject({ source: MODEL, revision: null,
      artifactIdentity: profile.source.artifactIdentity, canonicalSource: `hf://${MODEL}`, canonicalRevision: REVISION });
    expect(launch.launchOrder).toHaveLength(2);
    for (const process of launch.launchOrder) {
      const index = process.command.args.indexOf("--native-gguf-executor");
      expect(process.command.args[index + 1]).toBe("llama-cpp");
      const args = process.command.args;
      expect(args[args.indexOf("--llama-cpp-max-sequences") + 1]).toBe(String(activeSequences));
      expect(args[args.indexOf("--llama-cpp-context-tokens") + 1]).toBe("128");
    }
    const { nativeGgufSource: _source, ...runtime } = config.runtime;
    expect(() => compileAutoDistribution({ ...config, runtime }, profile)).toThrow("model_is_not_automatically_distributable");
  });

  it("keeps long llama.cpp prompt blocks outside the exact decode window on fast links", async () => {
    const pinned = manifest();
    const resolved = await createNativeGgufModelResolver(authority(pinned, "llama-cpp"),
      async () => JSON.stringify(pinned))({ id: "model", source: MODEL, revision: null });
    const config = configFixture();
    config.workload.contextTokens = 4_096;
    config.workload.promptTokens = 384;
    config.runtime.nativeGgufSource = { ...resolved!.source, executor: "llama-cpp" };
    config.nodes[0]!.stageRoles = ["head"];
    config.nodes[1]!.stageRoles = ["tail"];
    config.links = ["node-a", "node-b"].map((from, i) => ({
      from, to: i === 0 ? "node-b" : "node-a",
      oneWayLatencyMs: 0.05, jitterP95Ms: 0, bandwidthMbps: 1_000, availability: 1, lossRate: 0,
    }));
    const { launch, manifest: route } = compileAutoDistribution(config, resolved!.profile);
    expect(route.plans.prefill.chunkTokens).toBe(64);
    expect(launch.launchOrder).toHaveLength(2);
    for (const process of launch.launchOrder) {
      const args = process.command.args;
      expect(args[args.indexOf("--max-prefill-chunk-tokens") + 1]).toBe("64");
      if (process.kind === "root-engine") {
        expect(args[args.indexOf("--prefill-chunk-tokens") + 1]).toBe("64");
      }
    }
    const explicit = {
      algorithm: "pinned", codec: "fp32" as const, microBatchSize: 1, prefillChunkTokens: 16,
      stages: [{ nodeId: "node-a", layerStart: 0, layerEnd: 4 }, { nodeId: "node-b", layerStart: 4, layerEnd: 8 }],
    };
    const fixed = compileAutoDistribution(config, resolved!.profile, { prefill: explicit, decode: explicit });
    expect(fixed.manifest.plans.prefill.chunkTokens).toBe(16);
    config.workload.promptTokens = 128;
    expect(compileAutoDistribution(config, resolved!.profile).manifest.plans.prefill.chunkTokens).toBe(64);
    config.workload.promptTokens = 8;
    expect(compileAutoDistribution(config, resolved!.profile).manifest.plans.prefill.chunkTokens).toBe(16);
  });

  it("charges the non-tail view, cache alignment and explicitly retained sequences before placing", async () => {
    const pinned = manifest();
    const resolved = await createNativeGgufModelResolver(authority(pinned, "llama-cpp"),
      async () => JSON.stringify(pinned))({ id: "model", source: MODEL, revision: null });
    const config = configFixture();
    config.workload.contextTokens = 513;
    config.runtime.nativeGgufSource = { ...resolved!.source, executor: "llama-cpp" };
    config.runtime.llamaCppRetainedSessions = 2;
    const { request, launch } = compileAutoDistribution(config, resolved!.profile);
    expect(request.topology.nodes[0]).toMatchObject({
      backend: { engine: "llama.cpp", modelFormats: ["gdlp-layer-gguf"] },
      capabilities: { computeApis: ["llama.cpp"], features: ["layer-range", "rank-local-kv", "rollback"] },
    });
    const stage = { nodeId: "node-a", layerStart: 0, layerEnd: 2 };
    const bytes = stageMemoryBytes(request.model, stage, request.workload, true, false);
    // Two owned blocks + a copy of block 1 for the boundary + synthetic output norm.
    expect(bytes).toBe((512 + 80 + 90) * MIB + 2 + 8192 + 3 * 2048 * 768 * 3);
    expect(launch.configuration.maxRetainedSessions).toBe(2);
    for (const process of launch.launchOrder) {
      const args = process.command.args;
      expect(args[args.indexOf("--llama-cpp-max-sequences") + 1]).toBe("3");
      expect(args[args.indexOf("--llama-cpp-context-tokens") + 1]).toBe("513");
    }
    // One node with the complete model keeps its conversations too.
    config.distribution = { ...config.distribution, minimumStages: 1, maximumStages: 1 };
    config.nodes.pop();
    for (const retained of [2, 0]) {
      config.runtime.llamaCppRetainedSessions = retained;
      const [root, ...others] = compileAutoDistribution(config, resolved!.profile).launch.launchOrder;
      expect(others).toEqual([]);
      const { args } = root!.command;
      expect(args[args.indexOf("--max-retained-sessions") + 1]).toBe(String(retained));
      expect(args[args.indexOf("--llama-cpp-max-sequences") + 1]).toBe(String(1 + retained));
    }
    config.runtime.llamaCppRetainedSessions = 2;
    config.workload.concurrentSequences = 3;
    expect(() => compileAutoDistribution(config, resolved!.profile)).toThrow("automatic_llama_cpp_active_sequences_exceed_capacity");
  });

  it("keeps many conversations in the memory that they need, and charges it to every stage", async () => {
    const pinned = manifest();
    const resolved = await createNativeGgufModelResolver(authority(pinned, "llama-cpp"),
      async () => JSON.stringify(pinned))({ id: "model", source: MODEL, revision: null });
    const config = configFixture();
    config.workload.contextTokens = 512;
    config.runtime.nativeGgufSource = { ...resolved!.source, executor: "llama-cpp" };
    const stage = { nodeId: "node-a", layerStart: 0, layerEnd: 2 };
    const plain = compileAutoDistribution(config, resolved!.profile);
    config.runtime.llamaCppWaitingTokens = 1_000;
    const { request, launch } = compileAutoDistribution(config, resolved!.profile);
    const bytes = (workload: typeof request.workload) => stageMemoryBytes(request.model, stage, workload, true, false);
    // The two owned blocks and the copied one keep each of those tokens.
    expect(bytes(request.workload) - bytes(plain.request.workload)).toBe(3 * 2_048 * 1_000);
    expect(launch.configuration).toMatchObject({ maxRetainedSessions: 64, maxRetainedSessionTokens: 1_000,
      nativeGgufSource: { llamaCpp: { contextTokens: 512, maxSequences: 1, waitingTokens: 1_000 } } });
    expect(launch.launchOrder).toHaveLength(2);
    for (const { command: { args }, kind } of launch.launchOrder) {
      expect(args[args.indexOf("--llama-cpp-max-sequences") + 1]).toBe("1");
      expect(args[args.indexOf("--llama-cpp-waiting-tokens") + 1]).toBe("1000");
      if (kind !== "root-engine") continue;
      expect(args[args.indexOf("--max-retained-sessions") + 1]).toBe("64");
      expect(args[args.indexOf("--max-retained-session-tokens") + 1]).toBe("1000");
    }
    for (const { command } of plain.launch.launchOrder) expect(command.args).not.toContain("--llama-cpp-waiting-tokens");
    expect(() => compileAutoDistribution({ ...config, runtime: { ...config.runtime, llamaCppRetainedSessions: 1 } },
      resolved!.profile)).toThrow("automatic_retained_slots_and_waiting_tokens_are_exclusive");
    expect(() => compileAutoDistribution({ ...config, runtime: { ...config.runtime,
      nativeGgufSource: { ...resolved!.source, executor: "torch" } } }, resolved!.profile))
      .toThrow("automatic_retained_slots_require_llama_cpp");
  });
});

describe("chunks of the prompts on a llama.cpp route", () => {
  const linksAt = (...pairs: Array<[from: string, to: string, bandwidthMbps: number]>) => pairs.map(([from, to, bandwidthMbps]) =>
    ({ from, to, bandwidthMbps, oneWayLatencyMs: 5, jitterP95Ms: 1, lossRate: 0, availability: 0.999 }));

  /** The largest chunk that each node of the route accepts, and that of the first ones. */
  async function chunksOf(experts: boolean, change: (config: AutoDistributionConfig) => void = () => undefined) {
    const pinned = manifest({ experts });
    const resolved = await createNativeGgufModelResolver(authority(pinned, "llama-cpp"),
      async () => JSON.stringify(pinned))({ id: "model", source: MODEL, revision: null });
    const config = configFixture();
    config.workload = { ...config.workload, contextTokens: 2_048, promptTokens: 1_024 };
    config.runtime.nativeGgufSource = { ...resolved!.source, executor: "llama-cpp" };
    change(config);
    return compileAutoDistribution(config, resolved!.profile).launch.launchOrder.map(({ command: { args }, kind, maxPrefillChunkTokens }) => {
      expect(args[args.indexOf("--max-prefill-chunk-tokens") + 1]).toBe(String(maxPrefillChunkTokens));
      if (kind === "root-engine") expect(args[args.indexOf("--prefill-chunk-tokens") + 1]).toBe("64");
      return maxPrefillChunkTokens;
    });
  }

  it("lets the root send larger ones only to a model with experts", async () => {
    expect(await chunksOf(true)).toEqual([256, 256]);
    expect(await chunksOf(false)).toEqual([64, 64]);
    // Another executor reads the chunks of the plan.
    expect(await chunksOf(true, (config) => { config.runtime.nativeGgufSource!.executor = "torch"; })).toEqual([64, 64]);
  });

  it("keeps them small enough for the slowest link that carries the prompts", async () => {
    const speeds = (there: number, back: number) => (config: AutoDistributionConfig) => {
      config.nodes[0]!.stageRoles = ["head"];
      config.links = linksAt(["node-a", "node-b", there], ["node-b", "node-a", back]);
    };
    expect(await chunksOf(true, speeds(1_000, 10))).toEqual([256, 256]);
    expect(await chunksOf(true, speeds(50, 1_000))).toEqual([152, 152]);  // 8 KiB for each token, in 200 ms
    expect(await chunksOf(true, speeds(0.1, 1_000))).toEqual([64, 64]);
    const threeNodes = (first: number, second: number) => (config: AutoDistributionConfig) => {
      config.nodes = ["head", "middle", "tail"].map((role, index) => ({ ...config.nodes[0]!, id: `node-${index}`,
        endpoint: { host: `node-${index}`, port: 9_851 }, stageRoles: [role as "head"] }));
      config.distribution = { ...config.distribution, minimumStages: 3, maximumStages: 3 };
      config.workload.minRouteAvailability = 0.8;
      config.links = linksAt(["node-0", "node-1", first], ["node-1", "node-2", second], ["node-2", "node-0", 1_000]);
    };
    expect(await chunksOf(true, threeNodes(1_000, 50))).toEqual([152, 152, 152]);
    expect(await chunksOf(true, threeNodes(50, 1_000))).toEqual([152, 152, 152]);
    const alone = (config: AutoDistributionConfig) => {
      config.nodes = [config.nodes[0]!];
      config.distribution = { ...config.distribution, minimumStages: 1, maximumStages: 1 };
    };
    expect(await chunksOf(true, alone)).toEqual([256]);
  });
});

describe("certified GGUF resolution in the coordinator", () => {
  const model = { id: "smollm2-1.7b", source: MODEL, revision: null };

  it("builds two CPU targets from the actual installer pins and refuses a different archive", () => {
    const pins = readFileSync("python/distributed_runtime/llama_cpp_runtime.py", "utf8");
    const [windows, linux] = LLAMA_CPP_STAGE_BUILDS.map(runtimeAbi => {
      const runtimeArchiveSha256 = LLAMA_CPP_ARCHIVE_SHA256[runtimeAbi];
      const start = pins.indexOf(`"${runtimeAbi}": PinnedLlamaCppBuild(`);
      expect(start).toBeGreaterThan(0);
      expect(pins.slice(start).match(/archive_sha256="([a-f0-9]{64})"/)?.[1]).toBe(runtimeArchiveSha256);
      return { runtimeAbi, runtimeArchiveSha256, backends: ["cpu"] };
    });
    const root = mkdtempSync(join(tmpdir(), "engine-authority-"));
    try {
      const input = join(root, "input.json");
      const output = join(root, "out.json");
      const tensorManifestPath = join(root, "manifest.json");
      const pinned = manifest();
      writeFileSync(tensorManifestPath, JSON.stringify(pinned));
      const build = (extra: object, inline = false) => {
        writeFileSync(input, JSON.stringify({
          ...windows, additionalRuntimes: [extra], hardwareClasses: ["cpu"],
          modelId: MODEL, modelRevision: REVISION, quantization: "Q4_K_M", sourceRevision: "1".repeat(40),
          contextTokens: 4096, validDays: 1,
          artifact: { url: "https://models.example/model.gguf", ...pinned.source,
            ...(!inline ? { tensorManifestUrl: "https://models.example/tensors.json" } : {}),
            tensorManifestId: pinned.manifestId, tensorManifestPath },
          probe: { attentionHeads: 32, kvHeads: 8, headDim: 64,
            referenceDecodeMsPerToken: 10, referencePrefillMsPerToken: 1, minimumSamples: 7 },
          parity: { evidenceClass: "fixture", files: [tensorManifestPath] },
        }));
        return spawnSync(process.execPath, ["--import", "tsx", "scripts/build-llama-cpp-engine-authority.mts", input, output],
          { encoding: "utf8", timeout: 10_000 });
      };
      const good = build(linux!);
      expect(good.status, good.stderr).toBe(0);
      const { descriptor } = engineActivationAuthoritySchema.parse(JSON.parse(readFileSync(output, "utf8")));
      expect(descriptor.targets.map(t => t.runtimeAbi).sort()).toEqual(
        LLAMA_CPP_STAGE_BUILDS.map(name => `${name}-compact-cpu`).sort(),
      );
      expect(build({ ...linux, runtimeArchiveSha256: "9".repeat(64) }).stderr)
        .toContain("llama_cpp_runtime_archive_does_not_match_installer");
      expect(build({ ...linux, backends: ["vulkan"] }).stderr).toContain("llama_cpp_linux_requires_cpu");
      expect(build(linux!, true).status).toBe(0);
      const embedded = engineActivationAuthoritySchema.parse(JSON.parse(readFileSync(output, "utf8")));
      expect(embedded.artifact?.tensorManifest).toEqual(pinned);
      expect(embedded.artifact?.tensorManifestUrl).toBeUndefined();
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 35_000);

  it("carries one sealed manifest through planning and the worker without a second hosting service", async () => {
    const pinned = manifest();
    const owner = authority(pinned);
    const { tensorManifestUrl, ...artifact } = owner.artifact!;
    const embedded = { ...artifact, tensorManifest: pinned };
    const parse = (value: object) => engineActivationAuthoritySchema.parse({ ...owner, artifact: value });
    expect(() => parse(artifact)).toThrow("manifest_reference");
    expect(() => parse({ ...embedded, tensorManifestUrl })).toThrow("manifest_reference");
    expect(() => parse({ ...embedded, sizeBytes: artifact.sizeBytes + 1 })).toThrow("manifest_reference");
    expect(() => parse({ ...embedded, tensorManifest: { ...pinned, configText: "{}" } })).toThrow("identity_mismatch");
    const oversized = manifest({ configText: JSON.stringify({ note: "é".repeat(265_000) }) });
    expect(() => parse({ ...embedded, tensorManifest: oversized, tensorManifestId: oversized.manifestId }))
      .toThrow("embedded_tensor_manifest_too_large");
    const download = vi.fn(async () => { throw new Error("unexpected fetch"); });
    const resolved = (await createNativeGgufModelResolver(parse(embedded), download)(model))!;
    expect(download).not.toHaveBeenCalled();
    const config = configFixture();
    config.runtime.nativeGgufSource = { ...resolved.source, executor: "llama-cpp" };
    await expect(profileCompatibleModel(config)).rejects.toThrow("pinned_hub_tokenizer");
    config.model.revision = REVISION;
    expect(await profileCompatibleModel(config)).toEqual(resolved.profile);
    const { launch } = compileAutoDistribution(parseAutoDistributionConfig(config), resolved.profile);
    const source = launch.configuration.nativeGgufSource!;
    expect(source.tensorManifest).toEqual(pinned);
    expect(source.tensorManifestUrl).toBeUndefined();
    const { schema: _schema, executor: _executor, llamaCpp: _budget, ...coordinates } = source;
    const probe = engineRuntimeGgufSourceSchema.parse({ ...coordinates, modelSource: `hf://${MODEL}` });
    const root = mkdtempSync(join(tmpdir(), "inline-gguf-"));
    let path = "";
    try {
      const options = { source: probe, cacheDirectory: root, layerStart: 0, layerEnd: 4,
        modelSource: probe.modelSource, modelRevision: REVISION, llamaCppView: true };
      const run = async (args: string[]) => {
        expect(args).not.toContain("--manifest-url");
        expect(args[args.indexOf("--manifest-id") + 1]).toBe(pinned.manifestId);
        path = args[args.indexOf("--manifest") + 1]!;
        expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(pinned);
        return JSON.stringify({ destination: args[args.indexOf("--destination") + 1], packageId: "e".repeat(64),
          packageIdentity: `sha256:${"e".repeat(64)}`, modelIdentity: ggufNativeModelIdentity(pinned),
          layerStart: 0, layerEnd: 4, totalLayers: 8, weightsSizeBytes: 1024 });
      };
      await fetchNativeGgufStage(run, options);
      expect(existsSync(path)).toBe(false);
      await expect(fetchNativeGgufStage(async args => { await run(args); throw new Error("cancelled"); }, options))
        .rejects.toThrow("cancelled");
      expect(existsSync(path)).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("rejects early and expired authority even when a previous placement cached the index", async () => {
    const pinned = manifest();
    const owner = authority(pinned);
    const fetcher = vi.fn(async () => JSON.stringify(pinned));
    const resolve = createNativeGgufModelResolver(owner, fetcher);
    const clock = vi.spyOn(Date, "now");
    try {
      const first = Date.parse(owner.certification.validFrom);
      clock.mockReturnValue(first - 1);
      await expect(resolve(model)).rejects.toThrow("certification_is_not_current");
      expect(fetcher).not.toHaveBeenCalled();
      clock.mockReturnValue(first);
      expect((await resolve(model))?.source.tensorManifestId).toBe(pinned.manifestId);
      clock.mockReturnValue(Date.parse(owner.certification.expiresAt));
      await expect(resolve(model)).rejects.toThrow("certification_is_not_current");
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally { clock.mockRestore(); }
  });

  it("fetches the pinned manifest once and returns its profile and source", async () => {
    const pinned = manifest();
    const fetcher = vi.fn(async () => JSON.stringify(pinned));
    const resolve = createNativeGgufModelResolver(authority(pinned), fetcher);
    const first = await resolve(model);
    await resolve(model);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith("https://models.example/model-q4_k_m.tensors.json", 64 * MIB);
    expect(first?.source).toMatchObject({ tensorManifestId: pinned.manifestId, executor: "llama-cpp" });
    expect(first?.profile.source.artifactIdentity).toBe(ggufNativeModelIdentity(pinned));
    expect(await resolve({ ...model, source: "Qwen/Qwen3-0.6B" })).toBeNull();
    await expect(resolve({ ...model, revision: "5".repeat(40) })).rejects.toThrow("gguf_requested_revision");
  });

  it("admits a large GGUF across three small contributors without pricing a safetensors checkpoint", async () => {
    const pinned = manifest({ layers: 96, configText: JSON.stringify({ model_type: "llama",
      architectures: ["LlamaForCausalLM"], num_hidden_layers: 96, hidden_size: 2048,
      num_attention_heads: 32, num_key_value_heads: 8 }) });
    const owner = authority(pinned);
    const load = vi.fn(async () => JSON.stringify(pinned));
    const resolve = createNativeGgufModelResolver(owner, load);
    const config = configFixture();
    const inspector = () => createNativeCapacityInspector(new Map([[MODEL, owner]]), new Map([[MODEL, resolve]]), config);
    const input = { ...model, minimumNodes: 1, contextTokens: 513 };
    const fetcher = vi.fn(async () => { throw new Error("must not fetch the Hub checkpoint"); });
    const profile = await inspector().modelCapacityInspector(input, fetcher);
    expect(profile).toMatchObject({ compatible: true, revision: REVISION, totalLayers: 96,
      weightBytes: pinned.tensors.reduce((sum, tensor) => sum + tensor.sizeBytes, 0) });
    expect(profile.minimumStageVramMiB).toBeLessThan(1_000);
    expect(profile.nativeCapacityKey).toBe(inspector().modelCapacityKey(MODEL));
    const capacities = async (n: number) => (await requestedModelCapacityViews({
      requests: [{ ...input, autoActivate: true, profile: { ...profile }, profileError: null,
        activationRequestedAt: null, activationError: null, createdAt: 0, updatedAt: 0 }],
      workers: [], connectedWorkerIds: new Set(), activeModelIds: new Set(),
      executionNodesForModel: () => Array.from({ length: n }, (_, i) => ({ id: String(i), availableVramMiB: 1_792 })),
    }))[0]!.status;
    expect(await capacities(1)).toBe("waiting_capacity");
    expect(await capacities(3)).toBe("activating");
    const native = (await resolve(model))!;
    config.runtime.nativeGgufSource = { ...native.source, executor: "llama-cpp" };
    config.workload.contextTokens = input.contextTokens;
    config.distribution = { ...config.distribution, minimumStages: 1, maximumStages: 3 };
    config.nodes.push({ ...config.nodes[0]!, id: "node-c", endpoint: { host: "node-c", port: 9853 } });
    const { manifest: route } = compileAutoDistribution(config, native.profile);
    expect(route.plans.decode.stages).toHaveLength(3);
    expect(route.plans.decode.stages.every(stage => stage.memoryBytes <= 1_792 * MIB)).toBe(true);
    for (const keeps of [{ llamaCppRetainedSessions: 1 }, { llamaCppWaitingTokens: 513 }]) {
      const increased = await createNativeCapacityInspector(new Map([[MODEL, owner]]), new Map([[MODEL, resolve]]),
        { ...config, runtime: { ...config.runtime, ...keeps } }).modelCapacityInspector(input);
      expect(increased.nativeCapacityKey).not.toBe(profile.nativeCapacityKey);
      expect(increased.requiredVramMiB).toBeGreaterThan(profile.requiredVramMiB);
    }
    expect(load).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([true, false])("charges tied endpoints and duplicated boundary caches for every cut (tied=%s)", tied => {
    const pinned = manifest({ tied });
    const { model: profile } = compileGgufModelProfile(pinned, { modelId: MODEL, canonicalSource: MODEL, canonicalRevision: REVISION });
    const workload = { contextTokens: 513, concurrentSequences: 1, llamaCppSlots: 3 };
    const amount = (layerStart: number, layerEnd: number) => stageMemoryBytes(profile,
      { nodeId: "a", layerStart, layerEnd }, workload, layerStart === 0, layerEnd === 8);
    expect(minimumRouteMemory(profile, workload, 1).totalBytes).toBe(amount(0, 8));
    const lower = minimumRouteMemory(profile, workload, 3);
    // The fixture's smallest two blocks are also legal, distinct cuts.
    expect(lower.totalBytes).toBe(amount(0, 1) + amount(1, 2) + amount(2, 8));
    expect(lower.totalBytes).toBeLessThan(amount(0, 3) + amount(3, 6) + amount(6, 8));
    expect(() => minimumRouteMemory(profile, workload, 9)).toThrow("minimum_stages_exceed_model_layers");
  });

  it("refuses a manifest other than the pinned one and retries after a failure", async () => {
    const pinned = manifest();
    const other = manifest({ tied: false });
    const fetcher = vi.fn()
      .mockResolvedValueOnce(JSON.stringify(other))
      .mockRejectedValueOnce(new Error("http_503"))
      .mockResolvedValueOnce(JSON.stringify(pinned));
    const resolve = createNativeGgufModelResolver(authority(pinned), fetcher);
    await expect(resolve(model)).rejects.toThrow("gguf_tensor_manifest_is_not_the_pinned_one");
    await expect(resolve(model)).rejects.toThrow("gguf_tensor_manifest_unavailable:http_503");
    expect((await resolve(model))?.source.tensorManifestId).toBe(pinned.manifestId);
  });

  it("activates a certified model from its GGUF without profiling the checkpoint", async () => {
    const pinned = manifest();
    const resolver = createNativeGgufModelResolver(authority(pinned), async () => JSON.stringify(pinned));
    const root = mkdtempSync(join(tmpdir(), "mycellios-gguf-activation-"));
    try {
      const config = parseAutoDistributionConfig({ ...configFixture(), artifactsDirectory: root });
      const measuredCandidateEvidence = vi.fn(async () => null);
      const planned: unknown[] = [];
      const manager = new DynamicModelActivationManager({
        snapshot: () => ({ capacityNodes: [{ id: "node-a", availableVramMiB: 2_048 }, { id: "node-b", availableVramMiB: 2_048 }], config }),
        resolveManagedAgent: () => undefined,
        resolveNativeGgufModel: resolver,
        measuredCandidateEvidence,
        cwd: root,
        onPlanPrepared: (_modelId, stages) => {
          planned.push(stages);
          throw new Error("stop_after_plan");
        },
      });
      await manager.initialize();
      await expect(manager.activate({
        id: "smollm2", source: MODEL, revision: null, contextTokens: 128, minimumNodes: 2, autoActivate: true,
        profile: null, profileError: null, activationRequestedAt: Date.now(), activationError: null,
        createdAt: Date.now(), updatedAt: Date.now(),
      } as StoredRequestedModel)).rejects.toThrow("stop_after_plan");
      expect(planned).toHaveLength(1);
      expect(measuredCandidateEvidence).not.toHaveBeenCalled();
      const launch = JSON.parse(readFileSync(join(root, "smollm2", "python-launch.json"), "utf8"));
      expect(launch.configuration.nativeGgufSource.tensorManifestId).toBe(pinned.manifestId);
      expect(launch.runtimeModel.artifactIdentity).toBe(ggufNativeModelIdentity(pinned));
      await manager.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

function configFixture(): AutoDistributionConfig {
  const node = (id: string, port: number) => ({
    id, region: "test", endpoint: { host: id, port }, memoryMiB: 2_048, reserveMiB: 256,
    decodeScale: 1, prefillScale: 1, codecScale: 1, powerWatts: 20, availability: 0.99,
    agent: { kind: "managed" as const },
  });
  return {
    schema: "gdlp-auto-distribute/1",
    model: { source: MODEL, revision: null, publicName: "smollm2" },
    nodes: [node("node-a", 9_851), node("node-b", 9_852)],
    links: [],
    distribution: { minimumStages: 2, maximumStages: 2, allowLossyActivation: false },
    workload: { promptTokens: 8, outputTokens: 8, contextTokens: 128, concurrentSequences: 1,
      minRouteAvailability: 0.9, batchWindowMs: 0, p95: true },
    runtime: {
      pythonExecutable: "python", pythonPath: "python", hfHome: "runtime/hf-cache",
      apiEndpoint: { host: "0.0.0.0", port: 9_860 }, apiAdvertiseHost: "node-a",
      returnEndpoint: { host: "node-a", port: 9_861 }, returnBindHost: "0.0.0.0",
      threadsPerStage: 1, connectTimeoutSeconds: 60, readinessTimeoutMs: 120_000, maxOutputTokens: 128,
    },
    canary: { prompt: "OK", maxTokens: 8, timeoutMs: 120_000 },
  } as AutoDistributionConfig;
}
