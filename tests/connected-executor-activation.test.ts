import { describe, expect, it } from "vitest";
import {
  buildConnectedExecutorActivationSnapshot,
  requestedExecutorCapacitySnapshot,
  eligiblePlanningEngineProfile,
  resolveConnectedExecutorAgent,
} from "../src/coordinator/connected-executor-activation.js";
import { parseAutoDistributionConfig } from "../src/distribution/auto-distribute.js";
import type { StoredWorker } from "../src/storage/store.js";
import {
  createCoordinatorRuntimePerformanceEvidence,
  sealRuntimePerformanceProfile,
  type RuntimePerformanceProfile,
} from "../src/performance/runtime-profile.js";
import { sealEngineRuntimeProfile } from "../src/contracts/engine-runtime-profile.js";
import { sha256CanonicalEvidence } from "../src/core/json.js";

describe("connected executor activation", () => {
  it.each(["draining", "offline", "suspect"] as const)("excludes a %s worker even with a live socket and proof", (status) => {
    const first = worker("a", "node-a", "node-a.relay", 9850, 4096, 3500, 10);
    const second = worker("b", "node-b", "node-b.relay", 9850, 4096, 3500, 10);
    second.status = status;
    const connected = new Set([first.id, second.id]);
    const snapshot = buildConnectedExecutorActivationSnapshot(
      baseConfig(), [first, second], connected, measuredLinks("node-a", "node-b"),
    );
    expect(snapshot.capacityNodes.map(n => n.id)).toEqual(["node-a"]);
    expect(snapshot.config).toBeNull();
    expect(resolveConnectedExecutorAgent([first, second], connected,
      { on: () => undefined } as never, "node-b", { launchOrder: [] } as never)).toBeUndefined();
  });

  it("waits for a connected single executor to finish measurement", () => {
    const single = baseConfig();
    single.distribution.minimumStages = 1;
    const node = worker("a", "node-a", "node-a.relay", 9850, 4096, 3500, 10);
    delete node.capabilities.distributedExecutor!.performanceEvidence;
    const snapshot = (online: boolean) => buildConnectedExecutorActivationSnapshot(
      single, [node], new Set(online ? [node.id] : []),
    );
    expect(snapshot(true).pendingEvidence).toContain("runtime");
    expect(snapshot(false).pendingEvidence).toBeUndefined();
  });

  it("cannot plan above today's free offer even when the nominal device is larger", () => {
    const first = worker("a", "node-a", "node-a.relay", 9850, 8192, 1024, 10);
    const second = worker("b", "node-b", "node-b.relay", 9850, 4096, 3500, 10);
    const snapshot = buildConnectedExecutorActivationSnapshot(
      baseConfig(), [first, second], new Set([first.id, second.id]),
      measuredLinks("node-a", "node-b"), undefined, { "node-a": 256 },
    );
    const node = snapshot.config!.nodes.find(n => n.id === "node-a")!;
    expect(node.memoryMiB - node.reserveMiB).toBeLessThanOrEqual(768);
    expect(snapshot.reservationCapacityMiBByNode!["node-a"]).toBeLessThanOrEqual(1024);
  });

  it("excludes clients whose sealed launch options predate the required native protocol", () => {
    const old = worker("worker-old", "node-old", "192.168.1.10", 9850, 4096, 3500, 12);
    old.capabilities.agentVersion = "0.2.16";
    expect(buildConnectedExecutorActivationSnapshot(baseConfig(), [old], new Set([old.id])).capacityNodes).toEqual([]);
  });
  it("deducts live reservations from the free offer while retaining owner roles", () => {
    const config = baseConfig();
    config.nodes[0]!.id = "node-a";
    config.nodes[0]!.stageRoles = ["head"];
    config.nodes[0]!.maxStageLayers = 7;
    const snapshot = buildConnectedExecutorActivationSnapshot(config, [
      worker("worker-a", "node-a", "192.168.1.10", 9_850, 4_096, 3_500, 12),
      worker("worker-b", "node-b", "192.168.1.11", 9_851, 6_144, 5_000, 20),
    ], new Set(["worker-a", "worker-b"]), measuredLinks("node-a", "node-b"), undefined,
    { "node-a": 700 });
    expect(snapshot.capacityNodes.find(node => node.id === "node-a")?.availableVramMiB).toBe(2_800);
    expect(snapshot.config?.nodes.find(node => node.id === "node-a")).toMatchObject({
      reserveMiB: 1_296, stageRoles: ["head"], maxStageLayers: 7,
    });
    expect(snapshot.reservationCapacityMiBByNode?.["node-a"]).toBe(3_500);
  });
  it("uses only connected unique desktop executors as model capacity", () => {
    const workers = [
      worker("worker-a", "node-a", "192.168.1.10", 9_850, 4_096, 3_500, 12),
      worker("worker-b", "node-b", "192.168.1.11", 9_851, 6_144, 5_000, 20),
      worker("worker-duplicate", "node-a", "192.168.1.12", 9_852, 8_192, 8_000, 5),
      worker("worker-offline", "node-offline", "192.168.1.13", 9_853, 8_192, 8_000, 5),
    ];
    const snapshot = buildConnectedExecutorActivationSnapshot(
      baseConfig(),
      workers,
      new Set(["worker-a", "worker-b", "worker-duplicate"]),
      measuredLinks("node-a", "node-b"),
    );

    expect(snapshot.capacityNodes).toEqual([
      { id: "node-a", availableVramMiB: 3_500 },
      { id: "node-b", availableVramMiB: 5_000 },
    ]);
    expect(snapshot.config?.nodes.map((node) => ({
      id: node.id,
      endpoint: node.endpoint,
      memoryMiB: node.memoryMiB,
      agent: node.agent,
    }))).toEqual([
      {
        id: "node-a",
        endpoint: { host: "192.168.1.10", port: 9_850 },
        memoryMiB: 4_096,
        agent: { kind: "managed" },
      },
      {
        id: "node-b",
        endpoint: { host: "192.168.1.11", port: 9_851 },
        memoryMiB: 6_144,
        agent: { kind: "managed" },
      },
    ]);
    expect(snapshot.config?.runtime.apiAdvertiseHost).toBe("192.168.1.10");
    expect(snapshot.config?.runtime.stagePythonExecutable).toBe("python");
    expect(snapshot.config?.runtime.returnEndpoint.host).toBe("192.168.1.10");
    expect(snapshot.config?.links).toHaveLength(2);
    expect(snapshot.config?.links.every((link) => link.availability === 1)).toBe(true);
    expect(snapshot.config?.links[0]).toMatchObject({
      oneWayLatencyMs: 10,
      jitterP95Ms: 2,
      bandwidthMbps: 80,
    });
    expect(snapshot.config?.nodes[0]).toMatchObject({
      decodeScale: 0.5,
      prefillScale: 0.5,
      codecScale: 0.5,
    });
  });

  it("keeps all measured directions of a three-stage ring including the tail to root return", () => {
    const config = baseConfig();
    config.distribution.minimumStages = 3;
    config.distribution.maximumStages = 3;
    const nodes = ["node-a", "node-b", "node-c"];
    const workers = nodes.map((id, i) => worker("w" + i, id, id + ".relay", 9850, 4096, 3500, 10));
    const links = nodes.map((id, i) => measuredLinks(id, nodes[(i + 1) % 3]!)[0]!);
    const connected = new Set(workers.map(w => w.id));
    const snapshot = buildConnectedExecutorActivationSnapshot(config, workers, connected, links);
    expect(snapshot.config?.nodes.map(n => n.id)).toEqual(nodes);
    expect(snapshot.config?.links.map(l => [l.from, l.to])).toEqual(links.map(l => [l.fromNodeId, l.toNodeId]));
    expect(buildConnectedExecutorActivationSnapshot(config, workers, connected, links.slice(0, 2)).config).toBeNull();
  });

  it("prefers SLO-qualified direct evidence but falls back to measured relay", () => {
    const workers = [
      worker("worker-a", "node-a", "node-a.relay", 9_850, 4_096, 3_500, 10),
      worker("worker-b", "node-b", "node-b.relay", 9_851, 4_096, 3_500, 10),
    ];
    const relay = measuredLinks("node-a", "node-b");
    const direct = relay.map((observation) => ({
      ...observation,
      transportMode: "direct" as const,
      rttP50Ms: 8,
      rttP95Ms: 10,
      goodputMbpsP50: 900,
    }));
    const preferred = buildConnectedExecutorActivationSnapshot(
      baseConfig(), workers, new Set(workers.map((worker) => worker.id)),
      [...relay, ...direct],
    );
    expect(preferred.config?.links.every((link) =>
      link.evidence?.transportMode === "direct"
    )).toBe(true);

    const unreliableDirect = direct.map((observation) => ({
      ...observation,
      successfulSamples: 1,
      failedSamples: 3,
      availability: 0.25,
    }));
    const fallback = buildConnectedExecutorActivationSnapshot(
      baseConfig(), workers, new Set(workers.map((worker) => worker.id)),
      [...relay, ...unreliableDirect],
    );
    expect(fallback.config?.links.every((link) =>
      link.evidence?.transportMode === "relay"
    )).toBe(true);
  });

  it("reports capacity but withholds a launch topology until two executors connect", () => {
    const snapshot = buildConnectedExecutorActivationSnapshot(
      baseConfig(),
      [worker("worker-a", "node-a", "127.0.0.1", 9_850, 4_096, 3_500, 10)],
      new Set(["worker-a"]),
    );
    expect(snapshot.capacityNodes).toEqual([{ id: "node-a", availableVramMiB: 3_500 }]);
    expect(snapshot.config).toBeNull();
    expect(snapshot.readinessDetails).toEqual([
      "node-a: runtime performance verified.",
    ]);
  });

  it("waits for verified GPU capacity instead of distributing a permanent CPU fallback", () => {
    const gpuWorker = worker("worker-gpu", "node-gpu", "node-gpu.relay", 9_850, 4_096, 3_500, 10);
    const cpuWorker = worker("worker-cpu", "node-cpu", "node-cpu.relay", 9_850, 4_096, 3_500, 10);
    cpuWorker.capabilities.gpus[0]!.id = "cpu-memory";
    cpuWorker.capabilities.gpus[0]!.vendor = "cpu";
    cpuWorker.capabilities.gpus[0]!.model = "Intel CPU · system-memory fallback";
    cpuWorker.capabilities.gpus[0]!.physicalVramMb = 0;
    cpuWorker.capabilities.gpus[0]!.sharedMemoryMb = 4_096;

    const snapshot = buildConnectedExecutorActivationSnapshot(
      baseConfig(),
      [gpuWorker, cpuWorker],
      new Set([gpuWorker.id, cpuWorker.id]),
      measuredLinks("node-gpu", "node-cpu"),
    );

    expect(snapshot.capacityNodes).toEqual([{ id: "node-gpu", availableVramMiB: 3_500 }]);
    expect(snapshot.config).toBeNull();
  });

  it("accepts CPU capacity only when the desktop explicitly authorizes it", () => {
    const gpuWorker = worker("worker-gpu", "node-gpu", "node-gpu.relay", 9_850, 4_096, 3_500, 10);
    const cpuWorker = worker("worker-cpu", "node-cpu", "node-cpu.relay", 9_850, 4_096, 3_500, 10);
    Object.assign(cpuWorker.capabilities.gpus[0]!, {
      id: "cpu-memory",
      vendor: "cpu",
      model: "Intel CPU · system-memory",
      physicalVramMb: 0,
      sharedMemoryMb: 4_096,
    });
    Object.assign(cpuWorker.capabilities.distributedExecutor!, {
      computeMode: "cpu-only",
      cpuEligible: true,
      performanceEvidence: performanceEvidence(
        cpuWorker.id,
        "node-cpu",
        performanceProfile("cpu", "Intel CPU"),
      ),
    });

    const snapshot = buildConnectedExecutorActivationSnapshot(
      baseConfig(),
      [gpuWorker, cpuWorker],
      new Set([gpuWorker.id, cpuWorker.id]),
      measuredLinks("node-gpu", "node-cpu"),
    );

    expect(snapshot.capacityNodes.map((node) => node.id)).toEqual(["node-gpu", "node-cpu"]);
    expect(snapshot.config?.nodes.map((node) => node.id)).toEqual(["node-gpu", "node-cpu"]);

    const config = baseConfig();
    config.runtime.nativeGgufSource = {
      schema: "mycellios-native-gguf-source/1", artifactUrl: "https://models.example/unit.gguf",
      artifactSizeBytes: 4096, artifactSha256: "1".repeat(64), tensorManifestId: "2".repeat(64),
      tensorManifestUrl: "https://models.example/tensors.json", executor: "llama-cpp",
    };
    const plan = () => buildConnectedExecutorActivationSnapshot(config, [gpuWorker, cpuWorker],
      new Set([gpuWorker.id, cpuWorker.id]), measuredLinks("node-gpu", "node-cpu"));
    expect(plan().capacityNodes).toEqual([]);
    cpuWorker.capabilities.distributedExecutor!.llamaCppStageBuild = "llama.cpp-b12613-ubuntu-x64";
    gpuWorker.capabilities.distributedExecutor!.llamaCppStageBuild = "llama.cpp-b12613-ubuntu-x64";
    expect(plan().capacityNodes.map(node => node.id)).toEqual(["node-cpu"]);
    gpuWorker.capabilities.distributedExecutor!.llamaCppStageBuild = "llama.cpp-b12613-win-vulkan-x64";
    expect(plan().config?.nodes.map(node => node.id)).toEqual(["node-gpu", "node-cpu"]);
    const target = { platform: "linux", arch: "x64", backend: "cpu",
      runtimeAbi: "llama.cpp-b12613-ubuntu-x64-compact-cpu", quantizations: ["Q4_K_M"],
      context: { minTokens: 128, maxTokens: 4_096 } };
    const authority = { artifact: { executor: "llama-cpp" }, descriptor: { targets: [target] },
      certification: { targets: [target] }, probe: { quantization: "Q4_K_M" } };
    const snapshotByModel = requestedExecutorCapacitySnapshot(baseConfig(), [
      { id: "unrelated", source: "other", contextTokens: 8192 },
      { id: "cpu", source: "pinned", contextTokens: 4096 },
      { id: "oversized", source: "pinned", contextTokens: 4097 },
    ], [gpuWorker, cpuWorker], new Set([gpuWorker.id, cpuWorker.id]),
    new Map([["pinned", authority as never]]), { "node-cpu": 128 });
    expect(snapshotByModel.capacityNodesByModel?.get("unrelated")).toHaveLength(2);
    expect(snapshotByModel.capacityNodesByModel?.get("cpu")).toEqual([{ id: "node-cpu", availableVramMiB: 3372 }]);
    expect(snapshotByModel.capacityNodesByModel?.get("oversized")).toEqual([]);

    // The GGUF stage has no spill path. Host observations can cap an
    // existing CPU offer, never enlarge it or add RAM to a Vulkan offer.
    const mib = 1024 ** 2;
    const host = { schema: "mycellios-host-memory-observation/1" as const, totalBytes: 16_384 * mib,
      availableBytes: 12_288 * mib, offeredBytes: 10_240 * mib, observedAt: Date.now() / 1000 };
    cpuWorker.capabilities.hostMemory = { ...host, availableBytes: 2_560 * mib };
    gpuWorker.capabilities.hostMemory = host;
    config.nodes[0] = { ...config.nodes[0]!, id: "node-cpu", memoryMiB: 3_000, reserveMiB: 512 };
    const bounded = () => buildConnectedExecutorActivationSnapshot(config, [gpuWorker, cpuWorker],
      new Set([gpuWorker.id, cpuWorker.id]), measuredLinks("node-gpu", "node-cpu"),
      undefined, { "node-cpu": 128 });
    expect(bounded().capacityNodes).toEqual([
      { id: "node-gpu", availableVramMiB: 3_500 },
      { id: "node-cpu", availableVramMiB: 2_048 },
    ]);
    const cpu = bounded().config?.nodes.find(node => node.id === "node-cpu")!;
    expect(cpu.memoryMiB - cpu.reserveMiB).toBe(2_048);
    expect(bounded().reservationCapacityMiBByNode?.["node-cpu"]).toBe(2_176);
    cpuWorker.capabilities.hostMemory = host;
    expect(bounded().capacityNodes[1]?.availableVramMiB).toBe(3_000 - 512 - 128);
    cpuWorker.capabilities.hostMemory = { ...host, offeredBytes: 0 };
    expect(bounded().config).toBeNull();
    cpuWorker.capabilities.hostMemory = { ...host, observedAt: host.observedAt - 200 };
    expect(bounded().config).toBeNull();
  });

  it("uses a replacement when two profiled stages cannot cover a larger GGUF after a third drops out", () => {
    const config = baseConfig();
    config.distribution.maximumStages = 3;
    const all = ["first", "last", "replacement"].map((id, i) =>
      worker("worker-" + id, id, id + ".relay", 9_810 + i, 4_096, 3_500, 10));
    const target = { platform: "win32", arch: "x64", backend: "vulkan",
      runtimeAbi: "llama.cpp-b12613-win-vulkan-x64", quantizations: ["bf16"], context: { minTokens: 128, maxTokens: 4_096 } };
    const authority = {
      descriptor: { model: { modelId: "source-model", revision: "1".repeat(40) }, targets: [target] },
      certification: { certificationId: `sha256:${"b".repeat(64)}`, artifactManifestDigest: `sha256:${"c".repeat(64)}`, targets: [target] },
      artifact: { executor: "llama-cpp" }, probe: { quantization: "bf16" },
    } as never;
    const at = Date.now() - 1_000;
    for (const [i, node] of all.entries()) {
      const executor = node.capabilities.distributedExecutor!;
      executor.llamaCppStageBuild = "llama.cpp-b12613-win-vulkan-x64";
      if (i === 2) continue;
      const { schema: _schema, profileId: _id, ...profile } = certifiedEngineProfile(node, authority, at, i ? "e" : "d");
      executor.engineProfiles = [sealEngineRuntimeProfile({ ...profile, backend: "vulkan", runtimeAbi: target.runtimeAbi })];
    }
    const plan = (totalLayers: number, requiredVramMiB: number, measured = at + 5) =>
      buildConnectedExecutorActivationSnapshot(config, all, new Set(all.map(w => w.id)), [
        ...measuredLinks("first", "last", at + 5), ...measuredLinks("first", "replacement", measured),
        ...measuredLinks("last", "replacement", measured),
      ], authority, {}, { totalLayers, requiredVramMiB });
    const adaptive = (layers: number, memory: number, links: ReturnType<typeof measuredLinks> = []) =>
      buildConnectedExecutorActivationSnapshot({
        ...config, distribution: { ...config.distribution, minimumStages: 1 },
      }, all, new Set(all.map(w => w.id)), links, authority, {}, { totalLayers: layers, requiredVramMiB: memory });
    expect(adaptive(32, 3_500).config).not.toBeNull();
    expect(adaptive(33, 3_500).pendingEvidence).toContain("return path");
    expect(adaptive(32, 3_501).pendingEvidence).toContain("return path");
    expect(adaptive(64, 7_000, measuredLinks("first", "last", at + 5)).config).not.toBeNull();
    expect(plan(64, 7_000).config?.nodes).toHaveLength(2);
    all[0]!.reliability = 0.81;
    expect(plan(64, 7_000).config?.nodes).toHaveLength(3);
    all[0]!.reliability = 0.99;
    for (const result of [plan(65, 7_000), plan(64, 7_001)]) {
      expect(result.config?.nodes).toHaveLength(3);
      expect(result.config?.nodes.find(n => n.id === "first")?.maxStageLayers).toBe(32);
      expect(result.config?.links.find(l => l.from === "first" && l.to === "last")?.evidence?.fromEngineProfileId).toBeDefined();
      expect(result.config?.links.find(l => l.to === "replacement")?.evidence?.fromEngineProfileId).toBeUndefined();
    }
    const pending = plan(65, 7_000, at - 1);
    expect(pending.config).toBeNull();
    expect(pending.pendingEvidence).toContain("return path");
    expect(pending.readinessDetails?.[0]).toContain("replacement");
    expect(pending.capacityNodes).toHaveLength(3);
    const lost = buildConnectedExecutorActivationSnapshot(config, all, new Set(all.slice(0, 2).map(w => w.id)),
      measuredLinks("first", "last", at + 5), authority, {}, { totalLayers: 64, requiredVramMiB: 7_001 });
    expect(lost.pendingEvidence).toContain("stage memory");
    expect(lost.config).toBeNull();
    // Two certified survivors may have enough bytes and layers but no tail.
    for (const node of all.slice(0, 2)) {
      const executor = node.capabilities.distributedExecutor!;
      const { schema: _schema, profileId: _id, ...profile } = executor.engineProfiles![0]!;
      executor.engineProfiles = [sealEngineRuntimeProfile({ ...profile, features: { ...profile.features, roles: ["head", "middle"] } })];
    }
    expect(plan(64, 7_000).config?.nodes).toHaveLength(3);

    // On the first activation, the third node can still be warming up even
    // though the connected pair meets the minimum node count.
    for (const node of all) delete node.capabilities.distributedExecutor!.engineProfiles;
    const early = buildConnectedExecutorActivationSnapshot(config, all, new Set(all.map(w => w.id)),
      measuredLinks("first", "last", at + 5), authority, {}, { totalLayers: 64, requiredVramMiB: 7_001 });
    expect(early.config).toBeNull();
    expect(early.pendingEvidence).toContain("return path");
    expect(plan(64, 7_001).pendingEvidence).toBeUndefined();

    // A star has two complete return paths, neither can include all three
    // distinct workers. The missing direction matters once roles are pinned.
    const star = [...measuredLinks("first", "last", at + 5), ...measuredLinks("first", "replacement", at + 5)];
    const missing = measuredLinks("replacement", "last", at + 5);
    const graph = (links: typeof star, requiredVramMiB = 7_001) => buildConnectedExecutorActivationSnapshot(
      config, all, new Set(all.map(w => w.id)), links, authority, {}, { totalLayers: 64, requiredVramMiB });
    expect(graph(star, 7_000).config).not.toBeNull();
    expect(graph(star).pendingEvidence).toContain("return path");
    expect(graph(star).config).toBeNull();
    config.nodes = all.map((node, index) => ({
      ...config.nodes[0]!, id: node.capabilities.distributedExecutor!.nodeId, memoryMiB: 4_096, reserveMiB: 256,
      stageRoles: [(["head", "tail", "middle"] as const)[index]!],
    }));
    expect(graph([...star, missing[1]!]).config).toBeNull();
    const ring = graph([...star, missing[0]!]);
    expect(ring.config?.nodes).toHaveLength(3);
    expect(ring.config?.links).toHaveLength(5);
    for (const n of all) n.reliability = 0.95;
    expect(graph([...star, ...missing]).pendingEvidence).toContain("0.8574");
    config.workload.minRouteAvailability = 0.85;
    expect(graph([...star, missing[0]!]).config?.nodes).toHaveLength(3);
    // A missing direction cannot fix a policy which disallows the tail.
    config.nodes[1]!.stageRoles = ["middle"];
    expect(graph(star).pendingEvidence).toBeUndefined();
  });

  it("does not exceed the owner's maximum even if a request asks for more stages", () => {
    const config = baseConfig();
    config.distribution.minimumStages = 3;
    const snapshot = buildConnectedExecutorActivationSnapshot(config, [], new Set());
    expect(snapshot.config).toBeNull();
    expect(snapshot.readinessDetails?.[0]).toContain("exceed the configured limit");
  });

  it("withholds a launch topology until the current transport has measured both directions", () => {
    const workers = [
      worker("worker-a", "node-a", "node-a.relay", 9_850, 4_096, 3_500, 10),
      worker("worker-b", "node-b", "node-b.relay", 9_850, 4_096, 3_500, 10),
    ];
    const withoutEvidence = buildConnectedExecutorActivationSnapshot(
      baseConfig(),
      workers,
      new Set(workers.map((entry) => entry.id)),
    );
    expect(withoutEvidence.capacityNodes).toHaveLength(2);
    expect(withoutEvidence.config).toBeNull();
    expect(withoutEvidence.readinessDetails).toEqual([
      "node-a → node-b: waiting for a qualifying network link measurement.",
      "node-b → node-a: waiting for a qualifying network link measurement.",
    ]);

    const connected = new Set(workers.map((entry) => entry.id));
    const directions = measuredLinks("node-a", "node-b");
    for (const observation of directions) {
      const oneDirection = buildConnectedExecutorActivationSnapshot(
        baseConfig(), workers, connected, [observation],
      );
      expect(oneDirection.config).toBeNull();
      expect(oneDirection.readinessDetails).toEqual([
        `${observation.toNodeId} → ${observation.fromNodeId}: waiting for a qualifying network link measurement.`,
      ]);
    }
    const bothDirections = buildConnectedExecutorActivationSnapshot(
      baseConfig(), workers, connected, directions,
    );
    expect(bothDirections.config?.links).toHaveLength(2);
    expect(bothDirections.readinessDetails).toBeUndefined();
  });

  it("keeps capacity visible but rejects stale or low-confidence node profiles", () => {
    const first = worker("worker-a", "node-a", "node-a.relay", 9_850, 4_096, 3_500, 10);
    const second = worker("worker-b", "node-b", "node-b.relay", 9_850, 4_096, 3_500, 10);
    second.capabilities.distributedExecutor!.performanceEvidence =
      performanceEvidence(second.id, "node-b", sealRuntimePerformanceProfile({
        ...profileInput("cuda", "NVIDIA Test GPU"),
        measuredAt: "2020-01-01T00:00:00.000Z",
      }));
    const stale = buildConnectedExecutorActivationSnapshot(
      baseConfig(),
      [first, second],
      new Set([first.id, second.id]),
      measuredLinks("node-a", "node-b"),
    );
    expect(stale.capacityNodes).toHaveLength(2);
    expect(stale.config).toBeNull();

    second.capabilities.distributedExecutor!.performanceEvidence =
      performanceEvidence(second.id, "node-b", sealRuntimePerformanceProfile({
        ...profileInput("cuda", "NVIDIA Test GPU"),
        activationCodec: {
          ...series("GB/s", 1.8, 2, 2.1),
          confidenceHalfWidthPct: 25,
        },
      }));
    const noisy = buildConnectedExecutorActivationSnapshot(
      baseConfig(),
      [first, second],
      new Set([first.id, second.id]),
      measuredLinks("node-a", "node-b"),
    );
    expect(noisy.config).toBeNull();
  });

  it("does not optimize a node without a matching physical profile", () => {
    const first = worker("worker-a", "node-a", "node-a.relay", 9_850, 4_096, 3_500, 10);
    const second = worker("worker-b", "node-b", "node-b.relay", 9_850, 4_096, 3_500, 10);
    delete second.capabilities.distributedExecutor!.performanceEvidence;
    const missing = buildConnectedExecutorActivationSnapshot(
      baseConfig(),
      [first, second],
      new Set([first.id, second.id]),
      measuredLinks("node-a", "node-b"),
    );
    expect(missing.capacityNodes).toHaveLength(2);
    expect(missing.config).toBeNull();
    expect(missing.readinessDetails).toEqual([
      "node-a: runtime performance verified.",
      "node-b: connected; waiting for a verified runtime performance profile.",
    ]);

    second.capabilities.distributedExecutor!.performanceEvidence =
      performanceEvidence(
        second.id,
        "node-b",
        performanceProfile("cuda", "A different physical GPU"),
      );
    const mismatched = buildConnectedExecutorActivationSnapshot(
      baseConfig(),
      [first, second],
      new Set([first.id, second.id]),
      measuredLinks("node-a", "node-b"),
    );
    expect(mismatched.config).toBeNull();
  });

  it("never schedules CPU capacity from a GPU-only desktop", () => {
    const cpuWorker = worker("worker-cpu", "node-cpu", "node-cpu.relay", 9_850, 4_096, 3_500, 10);
    cpuWorker.capabilities.gpus[0]!.vendor = "cpu";
    Object.assign(cpuWorker.capabilities.distributedExecutor!, {
      computeMode: "gpu-only",
      cpuEligible: true,
    });

    const snapshot = buildConnectedExecutorActivationSnapshot(
      baseConfig(),
      [cpuWorker],
      new Set([cpuWorker.id]),
    );

    expect(snapshot.capacityNodes).toEqual([]);
    expect(snapshot.config).toBeNull();
  });

  it("does not mix legacy direct-LAN executors into a relay topology", () => {
    const relayWorker = worker("worker-relay", "node-relay", "node-relay.relay", 9_850, 4_096, 3_500, 10);
    const legacyWorker = worker("worker-legacy", "node-legacy", "192.168.1.20", 9_850, 4_096, 3_500, 10);
    legacyWorker.capabilities.distributedExecutor!.protocol = "gdlp-worker-tunnel/1";
    const snapshot = buildConnectedExecutorActivationSnapshot(
      baseConfig(),
      [relayWorker, legacyWorker],
      new Set([relayWorker.id, legacyWorker.id]),
    );
    expect(snapshot.capacityNodes).toEqual([{ id: "node-relay", availableVramMiB: 3_500 }]);
    expect(snapshot.config).toBeNull();
  });

  // Los tokens por segundo dependen del MODELO. Tomar el máximo sobre todos los
  // despliegues del worker comparaba medidas incomparables: el nodo que aún
  // conservaba la medida de un modelo pequeño parecía el más rápido y se llevaba
  // más capas del modelo grande. El sesgo premiaba justo al que midió con la
  // carga más ligera.
  it("scales decode only by throughput measured for the model being planned", () => {
    const slowOnThisModel = worker("worker-a", "node-a", "192.168.1.10", 9_850, 4_096, 3_500, 12);
    const fastOnThisModel = worker("worker-b", "node-b", "192.168.1.11", 9_851, 6_144, 5_000, 20);
    // node-a es LENTO en "base" (10 tok/s) pero conserva una medida antigua de un
    // modelo diminuto a 1.000 tok/s. Esa segunda medida no debe contar aquí.
    slowOnThisModel.capabilities.deployments = [
      deployment("dep-a-base", "base", 10),
      deployment("dep-a-tiny", "modelo-diminuto-de-otra-activacion", 1_000),
    ];
    fastOnThisModel.capabilities.deployments = [deployment("dep-b-base", "base", 20)];

    const snapshot = buildConnectedExecutorActivationSnapshot(
      baseConfig(),
      [slowOnThisModel, fastOnThisModel],
      new Set(["worker-a", "worker-b"]),
      measuredLinks("node-a", "node-b"),
    );

    // `decodeScale` es un multiplicador de COSTE normalizado al más rápido, así
    // que el rápido vale 1 y el que va a la mitad vale 2. Con el máximo sobre
    // todos los despliegues salía al revés: node-a 1 y node-b 20 (tope).
    const scaleById = new Map(
      (snapshot.config?.nodes ?? []).map((node) => [node.id, node.decodeScale]),
    );
    expect(scaleById.get("node-a")).toBeCloseTo(2, 5);
    expect(scaleById.get("node-b")).toBeCloseTo(1, 5);
  });

  // Sin ninguna medida DEL MODELO planificado, el reparto vuelve a declararse no
  // medido en vez de colarse por informado usando la medida de otro modelo.
  it("falls back to unmeasured when only other models were measured", () => {
    const workerA = worker("worker-a", "node-a", "192.168.1.10", 9_850, 4_096, 3_500, 12);
    const workerB = worker("worker-b", "node-b", "192.168.1.11", 9_851, 6_144, 5_000, 20);
    workerA.capabilities.deployments = [deployment("dep-a-otro", "otro-modelo", 10)];
    workerB.capabilities.deployments = [deployment("dep-b-otro", "otro-modelo", 20)];

    const snapshot = buildConnectedExecutorActivationSnapshot(
      baseConfig(),
      [workerA, workerB],
      new Set(["worker-a", "worker-b"]),
      measuredLinks("node-a", "node-b"),
    );

    // Cae al perfil de rendimiento, que es el mismo 0,5 del primer test.
    expect(snapshot.config?.nodes.every((node) => node.decodeScale === 0.5)).toBe(true);
  });

  it("selects only a fresh engine profile matching the current authority", () => {
    const candidate = worker("worker-a", "node-a", "node-a.relay", 9_850, 4_096, 3_500, 10);
    const descriptor = {
      model: { modelId: "source-model", revision: "1".repeat(40) },
      targets: [{ backend: "cuda", runtimeAbi: "cuda-12", quantizations: ["bf16"] }],
    };
    const certificationId = `sha256:${"b".repeat(64)}`;
    const artifactManifestDigest = `sha256:${"c".repeat(64)}`;
    const runtimeProfile = sealEngineRuntimeProfile({
      descriptorDigest: sha256CanonicalEvidence(descriptor), certificationId,
      artifactManifestDigest, sourceId: `sha256:${"d".repeat(64)}`,
      hardwareFingerprintSha256: `sha256:${"e".repeat(64)}`,
      workerId: candidate.id, sessionId: "session-a", nodeId: "node-a",
      modelId: "base", modelRevision: "1".repeat(40), backend: "cuda",
      runtimeAbi: "cuda-12", quantization: "bf16",
      measuredAt: new Date(Date.now() - 1_000).toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(), samples: 21,
      confidenceHalfWidthPct: 5,
      capacity: { contextTokens: 4_096, maxLayerCount: 7,
        kvBytesPerToken: 1_024, maxKvTokens: 8_192, usableMemoryBytes: 1_000_000 },
      costs: { decodeMsPerTokenP50: 2, decodeMsPerTokenP95: 3,
        prefillMsPerTokenP50: 1, prefillMsPerTokenP95: 2,
        verifyMsPerTokenP50: 2, verifyMsPerTokenP95: 3,
        decodeScale: 0.25, prefillScale: 0.5 },
      features: { fastKernel: true, graphMode: "available", roles: ["head", "tail"] },
      evidence: { deploymentCanaryEvidenceId: `sha256:${"f".repeat(64)}`,
        runtimePerformanceEvidenceId: `sha256:${"0".repeat(64)}` },
    });
    candidate.capabilities.distributedExecutor!.engineProfiles = [runtimeProfile];
    const authority = { descriptor, certification: {
      certificationId, artifactManifestDigest,
    } } as never;
    expect(eligiblePlanningEngineProfile(candidate, authority, "base", 4_096))
      .toMatchObject({ profileId: runtimeProfile.profileId, capacity: { maxLayerCount: 7 } });
    expect(eligiblePlanningEngineProfile(candidate, authority, "another-model", 4_096))
      .toBeNull();
  });

  it("binds certified path evidence to both current engine profiles", () => {
    const first = worker("worker-a", "node-a", "node-a.relay", 9_850, 4_096, 3_500, 10);
    const second = worker("worker-b", "node-b", "node-b.relay", 9_850, 4_096, 3_500, 10);
    const descriptor = {
      model: { modelId: "source-model", revision: "1".repeat(40) },
      targets: [{ backend: "cuda", runtimeAbi: "cuda-12", quantizations: ["bf16"] }],
    };
    const authority = { descriptor, certification: {
      certificationId: `sha256:${"b".repeat(64)}`,
      artifactManifestDigest: `sha256:${"c".repeat(64)}`,
    } } as never;
    const measuredAt = Date.now() - 1_000;
    const firstProfile = certifiedEngineProfile(first, authority, measuredAt, "d");
    const secondProfile = certifiedEngineProfile(second, authority, measuredAt, "e");
    first.capabilities.distributedExecutor!.engineProfiles = [firstProfile];
    second.capabilities.distributedExecutor!.engineProfiles = [secondProfile];

    const oldPath = buildConnectedExecutorActivationSnapshot(
      baseConfig(), [first, second], new Set([first.id, second.id]),
      measuredLinks("node-a", "node-b", measuredAt - 1), authority,
    );
    expect(oldPath.config).toBeNull();

    const freshPath = buildConnectedExecutorActivationSnapshot(
      baseConfig(), [first, second], new Set([first.id, second.id]),
      measuredLinks("node-a", "node-b", measuredAt + 1), authority,
    );
    expect(freshPath.config?.links).toHaveLength(2);
    expect(freshPath.config?.links[0]?.evidence).toMatchObject({
      validUntil: measuredAt + 60_000,
      fromEngineProfileId: firstProfile.profileId,
      toEngineProfileId: secondProfile.profileId,
      fromHardwareFingerprintSha256: firstProfile.hardwareFingerprintSha256,
      toHardwareFingerprintSha256: secondProfile.hardwareFingerprintSha256,
    });

    const futurePath = buildConnectedExecutorActivationSnapshot(
      baseConfig(), [first, second], new Set([first.id, second.id]),
      measuredLinks("node-a", "node-b", Date.now() + 60_000), authority,
    );
    expect(futurePath.config).toBeNull();
  });

  it("plans the first route from performance profiles until enough engine profiles exist", () => {
    const first = worker("worker-a", "node-a", "node-a.relay", 9_850, 4_096, 3_500, 10);
    const second = worker("worker-b", "node-b", "node-b.relay", 9_850, 4_096, 3_500, 10);
    const descriptor = {
      model: { modelId: "source-model", revision: "1".repeat(40) },
      targets: [{ backend: "cuda", runtimeAbi: "cuda-12", quantizations: ["bf16"] }],
    };
    const authority = { descriptor, certification: {
      certificationId: `sha256:${"b".repeat(64)}`,
      artifactManifestDigest: `sha256:${"c".repeat(64)}`,
    } } as never;
    const measuredAt = Date.now() - 1_000;
    const links = measuredLinks("node-a", "node-b", measuredAt - 10_000);

    // No node holds an engine profile: the route is planned anyway, from
    // runtime performance, and its links are not bound to engine profiles.
    const empty = buildConnectedExecutorActivationSnapshot(
      baseConfig(), [first, second], new Set([first.id, second.id]), links, authority,
    );
    expect(empty.config?.nodes.map((node) => node.id).sort()).toEqual(["node-a", "node-b"]);
    expect(empty.config?.links[0]?.evidence).not.toHaveProperty("fromEngineProfileId");

    // One profile is still not enough for a two-stage minimum.
    first.capabilities.distributedExecutor!.engineProfiles = [
      certifiedEngineProfile(first, authority, measuredAt, "d"),
    ];
    const partial = buildConnectedExecutorActivationSnapshot(
      baseConfig(), [first, second], new Set([first.id, second.id]), links, authority,
    );
    expect(partial.config?.nodes).toHaveLength(2);
    expect(partial.config?.links[0]?.evidence).not.toHaveProperty("fromEngineProfileId");

    // Once both nodes hold profiles, the strict rule returns: these links
    // predate the profiles, so no route is planned.
    second.capabilities.distributedExecutor!.engineProfiles = [
      certifiedEngineProfile(second, authority, measuredAt, "e"),
    ];
    const certified = buildConnectedExecutorActivationSnapshot(
      baseConfig(), [first, second], new Set([first.id, second.id]), links, authority,
    );
    expect(certified.config).toBeNull();
  });
});

function deployment(deploymentId: string, model: string, tokensPerSecond: number) {
  return {
    deploymentId,
    model,
    modelDigest: `digest-${deploymentId}`,
    mode: "replica" as const,
    adapter: "mycellios-pipeline" as const,
    peakVramMb: 2_600,
    contextLimit: 4_096,
    maxConcurrency: 1,
    freeSlots: 1,
    tokensPerSecond,
    throughputSource: "measured" as const,
    ttftMs: 800,
    dataLocality: "local" as const,
  };
}

function worker(
  id: string,
  nodeId: string,
  stageHost: string,
  stagePort: number,
  offeredVramMb: number,
  freeOfferedVramMb: number,
  coordinatorRttMs: number,
): StoredWorker {
  return {
    id,
    status: "online",
    reliability: 0.99,
    jobsCompleted: 0,
    lastSeenAt: Date.now(),
    identityKind: "device",
    identityId: nodeId,
    capabilities: {
      region: "test",
      agentVersion: "0.2.99",
      gpus: [{
        id: `${id}-gpu`,
        vendor: "nvidia",
        model: "NVIDIA Test GPU",
        physicalVramMb: offeredVramMb,
        offeredVramMb,
        freeOfferedVramMb,
        powerW: 80,
      }],
      limits: { maxConcurrency: 1, pauseWhenForeground: false },
      deployments: [],
      network: { coordinatorRttMs, uplinkMbps: 100, downlinkMbps: 100 },
      distributedExecutor: {
        protocol: "gdlp-worker-tunnel/2",
        nodeId,
        stageHost,
        stagePort,
        runtime: "python-safetensors",
        computeMode: "automatic",
        cpuEligible: false,
        acceleration: {
          schema: "mycellios-accelerator-diagnostics/1",
          appVersion: "0.2.99",
          state: "gpu-ready",
          backend: "cuda",
          deviceName: "NVIDIA Test GPU",
          gpuVendor: "nvidia",
          gpuModel: "NVIDIA Test GPU",
          phase: "ready",
          progressPct: 100,
          issueCode: null,
          issueSummary: null,
          retryable: false,
          retryAttempt: 0,
          nextRetryAt: null,
          updatedAt: new Date().toISOString(),
          recentEvents: [],
        },
        performanceEvidence: performanceEvidence(
          id,
          nodeId,
          performanceProfile("cuda", "NVIDIA Test GPU"),
        ),
      },
    },
  } as StoredWorker;
}

function baseConfig() {
  return parseAutoDistributionConfig({
    schema: "gdlp-auto-distribute/1",
    model: { source: "Qwen/Qwen3-0.6B", revision: null, publicName: "base" },
    nodes: [
      { id: "slot-a", region: "test", endpoint: { host: "127.0.0.1", port: 22_101 }, memoryMiB: 6_144, reserveMiB: 512, agent: { kind: "local" } },
      { id: "slot-b", region: "test", endpoint: { host: "127.0.0.1", port: 22_102 }, memoryMiB: 6_144, reserveMiB: 512, agent: { kind: "local" } },
    ],
    distribution: { minimumStages: 2, maximumStages: 2, allowLossyActivation: false },
    workload: { promptTokens: 128, outputTokens: 128, contextTokens: 4_096, concurrentSequences: 1, minRouteAvailability: 0.9, batchWindowMs: 2, p95: true },
    runtime: {
      pythonExecutable: "python",
      pythonPath: "python",
      hfHome: "runtime/hf-cache",
      apiEndpoint: { host: "0.0.0.0", port: 9_860 },
      apiAdvertiseHost: "127.0.0.1",
      returnEndpoint: { host: "127.0.0.1", port: 9_861 },
      returnBindHost: "0.0.0.0",
      threadsPerStage: 1,
      connectTimeoutSeconds: 300,
      readinessTimeoutMs: 600_000,
      maxOutputTokens: 2_048,
    },
    canary: { prompt: "OK", maxTokens: 1, timeoutMs: 30_000 },
    coordinator: { url: "http://127.0.0.1:8787", region: "test", maxConcurrency: 1 },
  });
}

function performanceProfile(
  backend: "cuda" | "cpu",
  deviceName: string,
) {
  return sealRuntimePerformanceProfile(profileInput(backend, deviceName));
}

function performanceEvidence(
  workerId: string,
  nodeId: string,
  profile: RuntimePerformanceProfile,
) {
  const measuredAt = Date.parse(profile.measuredAt);
  return createCoordinatorRuntimePerformanceEvidence({
    challengeId: `challenge-${workerId}`,
    nonce: Buffer.alloc(32, workerId.length).toString("base64url"),
    workerId,
    sessionId: `session-${workerId}`,
    nodeId,
    issuedAt: new Date(measuredAt - 1_000).toISOString(),
    expiresAt: new Date(measuredAt + 60_000).toISOString(),
    observedAt: new Date(measuredAt + 1_000).toISOString(),
    profile,
  });
}

function profileInput(
  backend: "cuda" | "cpu",
  deviceName: string,
) {
  return {
    measuredAt: new Date().toISOString(),
    backend,
    deviceName,
    precision: backend === "cpu" ? "float32" as const : "float16" as const,
    source: "physical-microbenchmark" as const,
    activationCodecId: "fp16" as const,
    decodeMemory: series("GB/s", 350, 400, 430),
    prefillCompute: series("TFLOP/s", 18, 20, 21),
    activationCodec: series("GB/s", 1.8, 2, 2.1),
  };
}

function series(
  unit: "GB/s" | "TFLOP/s",
  p5: number,
  p50: number,
  p95: number,
) {
  return {
    unit,
    warmupSamples: 2,
    samples: 7,
    p5,
    p50,
    p95,
    confidenceHalfWidthPct: 5,
  };
}

function measuredLinks(fromNodeId: string, toNodeId: string, measuredAt = Date.now()) {
  return [
    {
      fromNodeId,
      toNodeId,
      measuredAt,
      validUntil: measuredAt + 300_000,
      rttP50Ms: 20,
      rttP95Ms: 24,
      jitterP95Ms: 4,
      goodputMbpsP50: 80,
      successfulSamples: 5,
      failedSamples: 0,
      availability: 1,
      confidence: 1,
    },
    {
      fromNodeId: toNodeId,
      toNodeId: fromNodeId,
      measuredAt,
      validUntil: measuredAt + 300_000,
      rttP50Ms: 22,
      rttP95Ms: 28,
      jitterP95Ms: 6,
      goodputMbpsP50: 75,
      successfulSamples: 5,
      failedSamples: 0,
      availability: 1,
      confidence: 1,
    },
  ];
}

function certifiedEngineProfile(
  candidate: StoredWorker,
  authority: { descriptor: { model: { revision: string } }; certification: {
    certificationId: string; artifactManifestDigest: string;
  } },
  measuredAt: number,
  fingerprintSeed: string,
) {
  return sealEngineRuntimeProfile({
    descriptorDigest: sha256CanonicalEvidence(authority.descriptor),
    certificationId: authority.certification.certificationId as `sha256:${string}`,
    artifactManifestDigest: authority.certification.artifactManifestDigest as `sha256:${string}`,
    sourceId: `sha256:${"d".repeat(64)}`,
    hardwareFingerprintSha256: `sha256:${fingerprintSeed.repeat(64)}`,
    workerId: candidate.id,
    sessionId: `session-${candidate.id}`,
    nodeId: candidate.capabilities.distributedExecutor!.nodeId,
    modelId: "base",
    modelRevision: authority.descriptor.model.revision,
    backend: "cuda",
    runtimeAbi: "cuda-12",
    quantization: "bf16",
    measuredAt: new Date(measuredAt).toISOString(),
    expiresAt: new Date(measuredAt + 60_000).toISOString(),
    samples: 21,
    confidenceHalfWidthPct: 5,
    capacity: { contextTokens: 4_096, maxLayerCount: 32, kvBytesPerToken: 1_024,
      maxKvTokens: 8_192, usableMemoryBytes: 1_000_000 },
    costs: { decodeMsPerTokenP50: 2, decodeMsPerTokenP95: 3,
      prefillMsPerTokenP50: 1, prefillMsPerTokenP95: 2,
      verifyMsPerTokenP50: 2, verifyMsPerTokenP95: 3,
      decodeScale: 0.25, prefillScale: 0.5 },
    features: { fastKernel: true, graphMode: "available", roles: ["head", "middle", "tail"] },
    evidence: { deploymentCanaryEvidenceId: `sha256:${"f".repeat(64)}`,
      runtimePerformanceEvidenceId: `sha256:${"0".repeat(64)}` },
  });
}

it("excludes an exclusive replica even before its local model is loaded", () => {
  const device = worker("a", "node-a", "node-a.relay", 9850, 24576, 22000, 10);
  device.capabilities.distributedExecutor!.exclusiveReplica = true;
  const connected = new Set([device.id]);
  expect(buildConnectedExecutorActivationSnapshot(baseConfig(), [device], connected).capacityNodes).toEqual([]);
  expect(resolveConnectedExecutorAgent([device], connected, {} as never, "node-a", {} as never)).toBeUndefined();
});
