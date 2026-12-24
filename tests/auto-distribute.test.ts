import { describe, expect, it } from "vitest";
import {
  AUTO_DISTRIBUTE_SCHEMA,
  buildCellWorkerConfig,
  compileAutoDistribution,
  parseAutoDistributionConfig,
  type AutoDistributionConfig,
  type CompiledModelProfile,
} from "../src/distribution/auto-distribute.js";
import type { DistributedModelProfile } from "../src/distribution/types.js";

const MIB = 1024 * 1024;
const SNAPSHOT_HEX = "0000000000003039";
const ARTIFACT_IDENTITY = `sha256:${SNAPSHOT_HEX}${"a".repeat(48)}`;

describe("automatic compatible-model distribution", () => {
  it("forces a real multi-stage route and calculates layer boundaries", () => {
    const config = parseAutoDistributionConfig(configFixture());
    const compiled = compileAutoDistribution(config, profileFixture());

    expect(compiled.profile.compatibility.adapterId).toBe("transformers-llama-v1");
    expect(compiled.boundaries[0]).toBe(0);
    expect(compiled.boundaries.at(-1)).toBe(8);
    expect(compiled.boundaries).toHaveLength(3);
    expect(compiled.manifest.plans.decode.stages).toHaveLength(2);
    expect(compiled.manifest.plans.decode.stages.map((stage) => stage.anchor.memberId)).toEqual([
      "node-a",
      "node-b",
    ]);
    expect(compiled.launch.runtimeModel).toMatchObject({
      source: "local-compatible-model",
      revision: null,
      snapshotIdentity: "12345",
      artifactIdentity: ARTIFACT_IDENTITY,
    });
    expect(compiled.launch.launchOrder.at(-1)?.kind).toBe("root-engine");
  });

  it("keeps a model that fits one node unsplit when one stage is allowed", () => {
    const value = configFixture();
    value.distribution.minimumStages = 1;
    const compiled = compileAutoDistribution(parseAutoDistributionConfig(value), profileFixture());

    // node-a is the faster node and holds the complete model, so a second
    // stage would only add a network hop.
    expect(compiled.boundaries).toEqual([0, 8]);
    expect(compiled.manifest.plans.decode.stages.map((stage) => stage.anchor.memberId)).toEqual([
      "node-a",
    ]);
    expect(compiled.launch.launchOrder.map((process) => process.kind)).toEqual(["root-engine"]);
  });

  it("sends guessed words behind the pending one only where several nodes share the work", () => {
    const rootArguments = (value: AutoDistributionConfig) =>
      compileAutoDistribution(parseAutoDistributionConfig(value), profileFixture())
        .launch.launchOrder.at(-1)!.command.args;
    const value = configFixture();
    expect(rootArguments(value)).not.toContain("--lookahead-tokens");
    value.runtime.lookaheadTokens = 3;
    const divided = rootArguments(value);
    expect(divided[divided.indexOf("--lookahead-tokens") + 1]).toBe("3");
    value.distribution.minimumStages = 1;
    expect(rootArguments(value)).not.toContain("--lookahead-tokens");
    value.runtime.lookaheadTokens = 17;
    expect(() => parseAutoDistributionConfig(value)).toThrow();
  });

  it("uses a measured three-hop cycle when the minimum two-stage route would require an unknown link", () => {
    const config = configFixture();
    config.nodes.push({ ...config.nodes[1]!, id: "node-c", endpoint: { host: "127.0.0.1", port: 21003 } });
    config.distribution = { ...config.distribution, maximumStages: 3, measuredLinksOnly: true };
    config.nodes[1]!.stageRoles = ["middle"];
    config.nodes[2]!.stageRoles = ["tail"];
    config.links = [["node-a", "node-b"], ["node-b", "node-c"], ["node-c", "node-a"]].map(([from, to]) => ({
      from: from!, to: to!, oneWayLatencyMs: 5, bandwidthMbps: 800, jitterP95Ms: 1, lossRate: 0, availability: 1,
    }));
    const compiled = compileAutoDistribution(config, profileFixture());
    expect(compiled.manifest.plans.decode.stages.map(stage => stage.anchor.memberId))
      .toEqual(["node-a", "node-b", "node-c"]);
    config.links.pop();
    expect(() => compileAutoDistribution(config, profileFixture())).toThrow("no_feasible_automatic_2_stage_pipeline");
  });

  it("still splits a model no single node can hold when one stage is allowed", () => {
    const value = configFixture();
    value.distribution.minimumStages = 1;
    for (const node of value.nodes) node.memoryMiB = 768;
    const compiled = compileAutoDistribution(parseAutoDistributionConfig(value), profileFixture());

    expect(compiled.manifest.plans.decode.stages).toHaveLength(2);
    expect(compiled.boundaries[0]).toBe(0);
    expect(compiled.boundaries.at(-1)).toBe(8);
  });

  it("rejects a model.layers checkpoint when no adapter certified its architecture", () => {
    const profile = profileFixture();
    profile.compatibility = {
      selectiveSafetensors: false,
      requiresAdapter: true,
      adapterId: null,
      reasons: ["no certified selective-stage adapter for model_type='mistral'"],
    };

    expect(() => compileAutoDistribution(parseAutoDistributionConfig(configFixture()), profile))
      .toThrow(/model_is_not_automatically_distributable:no certified selective-stage adapter/);
  });

  it("refuses a cross-machine route whose return endpoint is not on the chosen root", () => {
    const value = twoMachineFixture();
    value.nodes[0] = { ...value.nodes[0]!, stageRoles: ["tail"] };
    value.nodes[1] = { ...value.nodes[1]!, stageRoles: ["head"] };
    // The root lands on the remote node-b, but the return still names node-a:
    // the tail would dial itself and time out instead of failing at planning.
    expect(() => compileAutoDistribution(parseAutoDistributionConfig(value), profileFixture()))
      .toThrow(/auto_distribute_root_endpoint_mismatch:node-b:returnEndpoint\.host=192\.168\.1\.10/);

    value.runtime.returnEndpoint.host = "192.168.1.11";
    expect(() => compileAutoDistribution(parseAutoDistributionConfig(value), profileFixture()))
      .toThrow(/auto_distribute_root_endpoint_mismatch:node-b:apiAdvertiseHost=127\.0\.0\.1/);

    value.runtime.apiAdvertiseHost = "192.168.1.11";
    value.runtime.apiEndpoint.host = "192.168.1.11";
    const remoteRoot = compileAutoDistribution(parseAutoDistributionConfig(value), profileFixture());
    expect(remoteRoot.manifest.plans.decode.stages[0]!.anchor.memberId).toBe("node-b");
  });

  it("accepts a cross-machine route when the root is pinned to the node that owns the return", () => {
    const value = twoMachineFixture();
    value.nodes[0] = { ...value.nodes[0]!, stageRoles: ["head"] };
    value.nodes[1] = { ...value.nodes[1]!, stageRoles: ["tail"] };
    const compiled = compileAutoDistribution(parseAutoDistributionConfig(value), profileFixture());
    expect(compiled.manifest.plans.decode.stages.map((stage) => stage.anchor.memberId))
      .toEqual(["node-a", "node-b"]);

    // A loopback return cannot be reached from the remote stage.
    value.runtime.returnEndpoint.host = "127.0.0.1";
    expect(() => compileAutoDistribution(parseAutoDistributionConfig(value), profileFixture()))
      .toThrow(/auto_distribute_root_endpoint_mismatch:node-a:returnEndpoint\.host=127\.0\.0\.1/);
  });

  it("rejects duplicate nodes and impossible minimum stage counts at config load", () => {
    const value = configFixture();
    value.nodes[1]!.id = "node-a";
    value.distribution.minimumStages = 3;

    expect(() => parseAutoDistributionConfig(value)).toThrow();
  });

  it("projects certified layer ceilings and stage roles into production planning", () => {
    const value = configFixture();
    value.nodes[0] = { ...value.nodes[0]!, maxStageLayers: 4, stageRoles: ["head"] };
    value.nodes[1] = { ...value.nodes[1]!, maxStageLayers: 4, stageRoles: ["tail"] };
    const compiled = compileAutoDistribution(parseAutoDistributionConfig(value), profileFixture());
    expect(compiled.manifest.plans.decode.stages.map((stage) => ({
      nodeId: stage.anchor.memberId,
      layers: stage.layerEnd - stage.layerStart,
    }))).toEqual([
      { nodeId: "node-a", layers: 4 },
      { nodeId: "node-b", layers: 4 },
    ]);

    value.nodes[0] = { ...value.nodes[0]!, stageRoles: ["middle"] };
    expect(() => compileAutoDistribution(parseAutoDistributionConfig(value), profileFixture()))
      .toThrow(/no_feasible_runtime_pipeline/);
  });

  it("rejects duplicate certified stage roles at config load", () => {
    const value = configFixture();
    value.nodes[0] = { ...value.nodes[0]!, stageRoles: ["head", "head"] };
    expect(() => parseAutoDistributionConfig(value)).toThrow("stageRoles must be unique");
  });

  it("finds a two-stage route when the preferred full model cannot precede a head-only node", () => {
    const value = configFixture();
    value.nodes[1] = { ...value.nodes[1]!, stageRoles: ["head"], maxStageLayers: 2 };
    const compiled = compileAutoDistribution(parseAutoDistributionConfig(value), profileFixture());
    expect(compiled.manifest.plans.decode.stages.map(stage => stage.anchor.memberId))
      .toEqual(["node-b", "node-a"]);
    expect(compiled.boundaries).toEqual([0, 2, 8]);
  });

  it("accepts only complete certified bindings on runtime path evidence", () => {
    const value = configFixture();
    const digest = (seed: string) => `sha256:${seed.repeat(64)}`;
    const evidence = {
      source: "runtime-probe" as const,
      measuredAt: 1_000,
      validUntil: 2_000,
      successfulSamples: 7,
      failedSamples: 0,
      transportMode: "direct" as const,
      fromEngineProfileId: digest("a"),
      toEngineProfileId: digest("b"),
      fromHardwareFingerprintSha256: digest("c"),
      toHardwareFingerprintSha256: digest("d"),
    };
    value.links = [{
      from: "node-a", to: "node-b", oneWayLatencyMs: 5, jitterP95Ms: 1,
      bandwidthMbps: 1_000, lossRate: 0, availability: 1, evidence,
    }];
    expect(parseAutoDistributionConfig(value).links[0]?.evidence)
      .toMatchObject(evidence);

    const partial = structuredClone(value) as unknown as {
      links: Array<{ evidence: Record<string, unknown> }>;
    };
    delete partial.links[0]!.evidence.toHardwareFingerprintSha256;
    expect(() => parseAutoDistributionConfig(partial))
      .toThrow("certified link evidence binding must be complete");
  });

  it("preserves the cost-model reason when recent route evidence is insufficient", () => {
    const value = configFixture();
    value.nodes[0]!.availability = 0.95;
    value.nodes[1]!.availability = 0.95;
    value.links = [
      {
        from: "node-a",
        to: "node-b",
        oneWayLatencyMs: 10,
        jitterP95Ms: 1,
        bandwidthMbps: 1_000,
        lossRate: 0,
        availability: 0.9,
      },
      {
        from: "node-b",
        to: "node-a",
        oneWayLatencyMs: 10,
        jitterP95Ms: 1,
        bandwidthMbps: 1_000,
        lossRate: 0,
        availability: 0.9,
      },
    ];

    expect(() => compileAutoDistribution(
      parseAutoDistributionConfig(value),
      profileFixture(),
    )).toThrow(
      "no_feasible_automatic_2_stage_pipeline:route_availability_below_minimum",
    );
  });

  it("leaves performance pending for a coordinator-issued live challenge", () => {
    const input = configFixture();
    input.coordinator = {
      url: "http://127.0.0.1:8080",
      region: "test-lan",
      maxConcurrency: 1,
    };
    const config = parseAutoDistributionConfig(input);
    const compilation = compileAutoDistribution(config, profileFixture());
    const worker = buildCellWorkerConfig(
      config,
      compilation,
      "http://127.0.0.1:8088",
      "pipeline-activation-123",
    );

    expect(worker.deployment.tokensPerSecond).toBeUndefined();
    expect(worker.deployment.ttftMs).toBeUndefined();
    expect(worker.deployment).toMatchObject({
      activationId: "pipeline-activation-123",
    });
    expect("canaryEvidence" in worker.deployment).toBe(false);
  });

  it("advertises only the usable memory of the selected nodes", () => {
    const input = configFixture();
    input.distribution.minimumStages = 1;
    input.coordinator = { url: "http://127.0.0.1:8080", region: "test-lan", maxConcurrency: 1 };
    const config = parseAutoDistributionConfig(input);
    const planned = compileAutoDistribution(config, profileFixture());
    const cell = () => buildCellWorkerConfig(config, planned, "http://127.0.0.1:8088", "activation");
    expect(cell().offeredVramMb).toBe(config.nodes[0]!.memoryMiB - config.nodes[0]!.reserveMiB);
    config.nodes[0]!.reserveMiB = config.nodes[0]!.memoryMiB - 1;
    expect(cell).toThrow("coordinator_cell_memory_exhausted");
  });
});

/** node-a runs locally on 192.168.1.10; node-b is a remote launch agent on 192.168.1.11. */
function twoMachineFixture(): AutoDistributionConfig {
  const value = configFixture();
  value.nodes[0] = { ...value.nodes[0]!, endpoint: { host: "192.168.1.10", port: 21_001 } };
  value.nodes[1] = {
    ...value.nodes[1]!,
    endpoint: { host: "192.168.1.11", port: 21_002 },
    agent: { kind: "http", endpoint: "http://192.168.1.11:9750", authTokenEnv: "REMOTE_TOKEN", requestTimeoutMs: 30_000 },
  };
  value.runtime.returnEndpoint = { host: "192.168.1.10", port: 30_000 };
  value.runtime.returnBindHost = "0.0.0.0";
  return value;
}

function configFixture(): AutoDistributionConfig {
  return {
    schema: AUTO_DISTRIBUTE_SCHEMA,
    model: {
      source: "local-compatible-model",
      revision: null,
      publicName: "automatic-test-model",
    },
    nodes: [
      {
        id: "node-a",
        region: "test-lan",
        endpoint: { host: "127.0.0.1", port: 21_001 },
        memoryMiB: 2_048,
        reserveMiB: 256,
        decodeScale: 1,
        prefillScale: 1,
        codecScale: 1,
        powerWatts: 65,
        availability: 0.999,
        agent: { kind: "local" },
      },
      {
        id: "node-b",
        region: "test-lan",
        endpoint: { host: "127.0.0.1", port: 21_002 },
        memoryMiB: 2_048,
        reserveMiB: 256,
        decodeScale: 1.1,
        prefillScale: 1.1,
        codecScale: 1,
        powerWatts: 65,
        availability: 0.999,
        agent: { kind: "local" },
      },
    ],
    links: [],
    distribution: {
      minimumStages: 2,
      maximumStages: 2,
      allowLossyActivation: false,
    },
    workload: {
      promptTokens: 32,
      outputTokens: 16,
      contextTokens: 128,
      concurrentSequences: 1,
      minRouteAvailability: 0.9,
      batchWindowMs: 1,
      p95: false,
    },
    runtime: {
      pythonExecutable: "runtime/distribution-venv/Scripts/python.exe",
      pythonPath: "python",
      hfHome: "runtime/hf-cache",
      apiEndpoint: { host: "127.0.0.1", port: 8_088 },
      apiAdvertiseHost: "127.0.0.1",
      returnEndpoint: { host: "127.0.0.1", port: 30_000 },
      returnBindHost: "127.0.0.1",
      threadsPerStage: 1,
      connectTimeoutSeconds: 60,
      readinessTimeoutMs: 120_000,
      maxOutputTokens: 128,
    },
    canary: {
      prompt: "Reply only OK",
      maxTokens: 8,
      timeoutMs: 120_000,
    },
  };
}

function profileFixture(): CompiledModelProfile {
  return {
    schema: "gdlp-model-profile/1",
    source: {
      model: "local-compatible-model",
      revision: null,
      snapshotCommit: null,
      snapshotIdentityUint64Hex: SNAPSHOT_HEX,
      artifactIdentity: ARTIFACT_IDENTITY,
      canonicalSource: `content-addressed://${ARTIFACT_IDENTITY}`,
      canonicalRevision: ARTIFACT_IDENTITY,
      format: "safetensors",
    },
    inspection: {
      architecture: "LlamaForCausalLM",
      calibrationRequired: true,
    },
    compatibility: {
      selectiveSafetensors: true,
      requiresAdapter: false,
      adapterId: "transformers-llama-v1",
      reasons: [],
    },
    model: modelProfile(),
  };
}

function modelProfile(): DistributedModelProfile {
  return {
    id: "local-compatible-model",
    layers: Array.from({ length: 8 }, (_, index) => ({
      index,
      weightBytes: 32 * MIB,
      activationElements: 512,
      kvBytesPerToken: 128,
      decodeMsAtUnit: 1,
      prefillMsPerTokenAtUnit: 0.1,
    })),
    embeddingBytes: 16 * MIB,
    lmHeadBytes: 16 * MIB,
    tiedEmbeddingAndHead: false,
    runtimeOverheadBytesPerStage: 256 * MIB,
    embeddingDecodeMsAtUnit: 0,
    lmHeadDecodeMsAtUnit: 0,
    embeddingPrefillMsPerTokenAtUnit: 0,
    lmHeadPrefillMsPerTokenAtUnit: 0,
  };
}
