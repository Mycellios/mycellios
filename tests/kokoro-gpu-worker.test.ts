import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DEFAULT_NODE_WORK_POLICY } from "../src/contracts/node-work-policy.js";
import { KOKORO_WEIGHT_DIGEST } from "../src/contracts/speech.js";
import {
  kokoroGpuBuildIdentity, kokoroGpuConfigSchema, kokoroGpuWorkPolicy, verifyKokoroGpuHealth,
} from "../src/worker/kokoro-gpu-replica.js";

const CORE = "cb695aae55a47a3345b82295f6646a192ecdd8407818c4c5a9984a71d27e3229";
const GUARD = "e2a5761e8ef10de43d448ae50ddc8ec07747b83afde7beeb58cd16abf5600f67";
const SERVICE = "e18823c77a55ad1d41bc146f153f0a1b406eff4171551646ecd81c6395a4a315";
const NOW = 1_800_000_000_000;
const NODE = "node-4c3832ee0e884100ba0a6596a400192c";
const CONSUMER = "kokoro-gpu-de77dcce-26fd-4388-834a-d0c9d64d5185";

/** The node's gpu-reservation.json, including keys this worker ignores. */
const reservationFile = {
  modelId: "mycellios-kokoro-es", modelDigest: KOKORO_WEIGHT_DIGEST, nodeId: NODE, consumerId: CONSUMER,
  memoryMiB: 2048, deviceName: "NVIDIA GeForce RTX 2060", gpuCoreSourceSha256: CORE, guardSourceSha256: GUARD,
  wrapperSourceSha256: "0".repeat(64), timelineUrl: "https://www.mycellios.com/public/v1/requested-models/x/timeline",
  nativeConfigPath: "C:\\node.json", nativeStatePath: "C:\\control.json",
};
const cfg = kokoroGpuConfigSchema.parse(reservationFile);

function health(overrides: Record<string, unknown> = {}, execution: Record<string, unknown> = {}) {
  return {
    status: "ready", model: "mycellios-kokoro-es", artifact_identity: KOKORO_WEIGHT_DIGEST, runtime: "mycellios-kokoro/2",
    execution: {
      backend: "cuda", precision: "float32", tf32: false, deviceName: "NVIDIA GeForce RTX 2060", torchVersion: "2.6.0+cu124",
      modelDigest: KOKORO_WEIGHT_DIGEST, gpuCoreSourceSha256: CORE, wrapperSourceSha256: SERVICE, guardSourceSha256: GUARD,
      reservation: { id: "rsv_1", nodeId: NODE, consumerId: CONSUMER, memoryMiB: 2048, expiresAt: NOW + 60_000 },
      nativeCanary: { passed: true, voice: "ef_dora", speed: 1, language: "es", pcmRms: 900 },
      ...execution,
    },
    ...overrides,
  };
}

describe("CUDA Kokoro worker configuration", () => {
  it("accepts the existing reservation file and ignores its former wrapper hash", () => {
    expect(cfg).not.toHaveProperty("wrapperSourceSha256");
    expect(cfg.gpuCoreSourceSha256).toBe(CORE);
  });

  it("rejects another model, digest, budget or malformed hashes", () => {
    for (const change of [{ modelId: "mycellios-whisper-small" }, { modelDigest: `sha256:${"1".repeat(64)}` },
      { memoryMiB: 4096 }, { gpuCoreSourceSha256: "cb695aae" }, { guardSourceSha256: undefined }, { nodeId: "" },
      { serviceSourceSha256: "not-a-hash" }]) {
      expect(kokoroGpuConfigSchema.safeParse({ ...reservationFile, ...change }).success).toBe(false);
    }
  });
});

describe("CUDA Kokoro health evidence", () => {
  it("accepts the speech service's qualified evidence", () => {
    expect(verifyKokoroGpuHealth(health(), cfg, NOW).deviceName).toBe("NVIDIA GeForce RTX 2060");
  });

  it("does not compare the hosting service hash unless the operator pins it", () => {
    expect(() => verifyKokoroGpuHealth(health({}, { wrapperSourceSha256: "a".repeat(64) }), cfg, NOW)).not.toThrow();
    const pinned = { ...cfg, serviceSourceSha256: SERVICE };
    expect(() => verifyKokoroGpuHealth(health(), pinned, NOW)).not.toThrow();
    expect(() => verifyKokoroGpuHealth(health({}, { wrapperSourceSha256: "a".repeat(64) }), pinned, NOW))
      .toThrow("kokoro_gpu_runtime_not_qualified");
    expect(() => verifyKokoroGpuHealth(health({}, { wrapperSourceSha256: undefined }), cfg, NOW))
      .toThrow("kokoro_gpu_runtime_not_qualified");
  });

  it.each([
    ["not ready", { status: "loading" }, {}],
    ["another artifact", { artifact_identity: `sha256:${"2".repeat(64)}` }, {}],
    ["another runtime", { runtime: "mycellios-kokoro/1" }, {}],
    ["no execution evidence", { execution: undefined }, {}],
    ["CPU backend", {}, { backend: "cpu" }],
    ["half precision", {}, { precision: "float16" }],
    ["TF32 enabled", {}, { tf32: true }],
    ["TF32 unreported", {}, { tf32: undefined }],
    ["another device", {}, { deviceName: "NVIDIA GeForce RTX 3060" }],
    ["another execution digest", {}, { modelDigest: `sha256:${"3".repeat(64)}` }],
    ["another core", {}, { gpuCoreSourceSha256: "4".repeat(64) }],
    ["another guard", {}, { guardSourceSha256: "5".repeat(64) }],
    ["failed canary", {}, { nativeCanary: { passed: false, voice: "ef_dora" } }],
    ["canary with another voice", {}, { nativeCanary: { passed: true, voice: "af_heart" } }],
    ["no canary", {}, { nativeCanary: null }],
    ["no reservation", {}, { reservation: undefined }],
  ])("rejects %s", (_name, overrides, execution) => {
    expect(() => verifyKokoroGpuHealth(health(overrides, execution), cfg, NOW)).toThrow("kokoro_gpu_runtime_not_qualified");
  });

  it.each([
    ["another node", { nodeId: "node-other" }],
    ["another consumer", { consumerId: "kokoro-gpu-other" }],
    ["another budget", { memoryMiB: 1024 }],
    ["an expiry inside the 20 s margin", { expiresAt: NOW + 20_000 }],
    ["an expired reservation", { expiresAt: NOW - 1 }],
  ])("rejects a reservation for %s", (_name, change) => {
    const reservation = { id: "rsv_1", nodeId: NODE, consumerId: CONSUMER, memoryMiB: 2048, expiresAt: NOW + 60_000, ...change };
    expect(() => verifyKokoroGpuHealth(health({}, { reservation }), cfg, NOW)).toThrow("kokoro_gpu_reservation_not_qualified");
  });
});

describe("CUDA Kokoro build identity", () => {
  const base = { schema: "mycellios-native-build-provenance/1" as const, version: "0.2.124",
    sourceId: `sha256:${"6".repeat(64)}` as const };
  const worker = "7".repeat(64);

  it("is the documented hash of base, worker entry, core, guard and model digest", () => {
    const expected = createHash("sha256").update(JSON.stringify({ base, worker, core: CORE, guard: GUARD,
      model: KOKORO_WEIGHT_DIGEST })).digest("hex");
    expect(kokoroGpuBuildIdentity({ base, workerEntrySha256: worker, cfg })).toEqual({
      schema: "mycellios-native-build-provenance/1", version: "0.2.124", sourceId: `sha256:${expected}` });
  });

  it("does not change when the hosting service or its pin changes", () => {
    const first = kokoroGpuBuildIdentity({ base, workerEntrySha256: worker, cfg });
    const pinnedCfg = { ...cfg, serviceSourceSha256: SERVICE };
    const pinned = kokoroGpuBuildIdentity({ base, workerEntrySha256: worker, cfg: pinnedCfg });
    expect(pinned.sourceId).toBe(first.sourceId);
  });

  it("changes with every qualified input", () => {
    const first = kokoroGpuBuildIdentity({ base, workerEntrySha256: worker, cfg }).sourceId;
    const variants = [
      kokoroGpuBuildIdentity({ base: { ...base, sourceId: `sha256:${"8".repeat(64)}` }, workerEntrySha256: worker, cfg }),
      kokoroGpuBuildIdentity({ base, workerEntrySha256: "9".repeat(64), cfg }),
      kokoroGpuBuildIdentity({ base, workerEntrySha256: worker, cfg: { ...cfg, gpuCoreSourceSha256: "a".repeat(64) } }),
      kokoroGpuBuildIdentity({ base, workerEntrySha256: worker, cfg: { ...cfg, guardSourceSha256: "b".repeat(64) } }),
      kokoroGpuBuildIdentity({ base, workerEntrySha256: worker, cfg: { ...cfg, modelDigest: `sha256:${"c".repeat(64)}` as typeof cfg.modelDigest } }),
    ].map(value => value.sourceId);
    expect(new Set([first, ...variants]).size).toBe(6);
  });

  it("refuses a malformed worker entry hash", () => {
    expect(() => kokoroGpuBuildIdentity({ base, workerEntrySha256: "abc", cfg })).toThrow("kokoro_gpu_worker_entry_hash_invalid");
  });
});

describe("CUDA Kokoro owner work policy", () => {
  const files = (node: unknown, state: unknown) => (path: string) => {
    if (path === cfg.nativeConfigPath) return node;
    if (path === cfg.nativeStatePath) return state;
    throw new Error("unexpected path");
  };
  const node = { nodeId: NODE, policy: DEFAULT_NODE_WORK_POLICY };
  const live = { contributionEnabled: true, draining: false };
  const at = new Date(NOW);

  it("admits the model on a contributing node", () => {
    expect(kokoroGpuWorkPolicy(cfg, files(node, live))("mycellios-kokoro-es", at)).toBeNull();
  });

  it("pauses for another node, paused contribution or draining", () => {
    for (const [n, s] of [[{ ...node, nodeId: "node-other" }, live], [node, { ...live, contributionEnabled: false }],
      [node, { ...live, draining: true }], [node, { contributionEnabled: true }]] as const) {
      expect(kokoroGpuWorkPolicy(cfg, files(n, s))("mycellios-kokoro-es", at)).toBe("physical_owner_paused");
    }
  });

  it("applies the owner's model allowlist and schedule", () => {
    const allowlist = { ...node, policy: { ...DEFAULT_NODE_WORK_POLICY, modelAllowlist: ["mycellios-whisper-small"] } };
    expect(kokoroGpuWorkPolicy(cfg, files(allowlist, live))("mycellios-kokoro-es", at)).toBe("node_model_not_allowed");
    const closed = { ...node, policy: { schedule: [], modelAllowlist: [] } };
    expect(kokoroGpuWorkPolicy(cfg, files(closed, live))("mycellios-kokoro-es", at)).toBe("node_schedule_closed");
  });

  it("fails closed when the node files cannot be read", () => {
    const unreadable = () => { throw new Error("ENOENT"); };
    expect(kokoroGpuWorkPolicy(cfg, unreadable)("mycellios-kokoro-es", at)).toBe("physical_owner_policy_unavailable");
    expect(kokoroGpuWorkPolicy(cfg, files({ nodeId: NODE, policy: { schedule: "bad" } }, live))("mycellios-kokoro-es", at))
      .toBe("physical_owner_policy_unavailable");
  });
});
