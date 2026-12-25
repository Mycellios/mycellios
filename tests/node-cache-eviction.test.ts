import { link, mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LaunchAgent, LaunchProcessHandle } from "../src/distribution/launch-supervisor.js";
import type { PythonLaunchProcess, PythonPipelineLaunchDescription } from "../src/distribution/python-launcher.js";
import {
  cacheEntryKeyForPath,
  cacheKeysForProcess,
  NodeCacheEvictor,
  NodeCacheUsageTracker,
  scanEvictableCacheEntries,
  selectCacheEvictions,
  type CacheEntry,
} from "../src/node/cache-eviction.js";
import { removeStageCachePackage } from "../src/node/stage-cache-cleanup.js";
import { trackStageActivity } from "../src/node/memory-embedding-replica.js";

const cleanup: string[] = [];
afterEach(async () => Promise.all(cleanup.splice(0).map((path) => rm(path, { recursive: true, force: true }))));

const MIB = 1024 * 1024;
const NOW = Date.parse("2026-11-28T12:00:00.000Z");
const DAY = 24 * 60 * 60_000;
const PACKAGE_A = "a".repeat(64);
const PACKAGE_B = "b".repeat(64);

function entry(key: string, bytes: number, lastUsedMs: number, kind: CacheEntry["kind"] = "native-stage"): CacheEntry {
  return { key, kind, path: `/cache/${key}`, bytes, lastUsedMs, newestWriteMs: lastUsedMs };
}

const selection = {
  highWaterBytes: 85, lowWaterBytes: 70, protectedKeys: new Set<string>(), now: NOW, recentWriteGraceMs: 30 * 60_000,
};

describe("cache eviction selection", () => {
  it("does nothing below the high-water mark", () => {
    expect(selectCacheEvictions([entry("native-stages/a", 50, NOW - DAY)], { ...selection, usedBytes: 84 })).toEqual([]);
  });

  it("evicts legacy content first, then least recently used, down to the low-water mark", () => {
    const chosen = selectCacheEvictions([
      entry("native-stages/new", 10, NOW - DAY),
      entry("hub/models--Org--Old", 10, NOW - 5 * DAY, "hub-model"),
      entry("native-embeddings", 5, NOW - 60_000, "legacy"),
      entry("stage-cas/packages/x", 10, NOW - 3 * DAY, "cas-package"),
      entry("native-gguf-stages/z", 10, NOW - 2 * DAY, "gguf-stage"),
    ], { ...selection, usedBytes: 95 });
    // 95 - 5 (legacy) - 10 (oldest) - 10 (next) = 70: the low-water mark.
    expect(chosen.map(({ key }) => key)).toEqual(["native-embeddings", "hub/models--Org--Old", "stage-cas/packages/x"]);
  });

  it("never selects protected, category-protected or recently written entries", () => {
    const chosen = selectCacheEvictions([
      entry("native-stages/running", 40, NOW - 9 * DAY),
      entry("native-gguf-stages/any", 40, NOW - 8 * DAY, "gguf-stage"),
      entry("hub/models--Org--Downloading", 40, NOW - 60_000, "hub-model"),
      entry("native-stages/idle", 5, NOW - DAY),
    ], { ...selection, usedBytes: 100, protectedKeys: new Set(["native-stages/running", "native-gguf-stages/*"]) });
    expect(chosen.map(({ key }) => key)).toEqual(["native-stages/idle"]);
  });

  it("maps process arguments, package identities and Hugging Face sources to entries", () => {
    const root = join(tmpdir(), "cache-root");
    expect(cacheEntryKeyForPath(root, join(root, "native-stages", "k1", "model.safetensors"))).toBe("native-stages/k1");
    expect(cacheEntryKeyForPath(root, join(root, "stage-cas", "packages", PACKAGE_A))).toBe(`stage-cas/packages/${PACKAGE_A}`);
    expect(cacheEntryKeyForPath(root, join(root, "stage-cas", "objects", "sha256"))).toBe("stage-cas/packages/*");
    expect(cacheEntryKeyForPath(root, join(root, "llama-cpp-builds", "b1"))).toBeNull();
    expect(cacheEntryKeyForPath(root, join(root, "pinned-native-stages", PACKAGE_A))).toBeNull();
    expect(cacheEntryKeyForPath(root, join(tmpdir(), "elsewhere"))).toBeNull();
    const keys = cacheKeysForProcess(root, stageProcess([
      "--model", "Qwen/Qwen3-0.6B",
      `--stage-dir=${join(root, "native-gguf-stages", "g1")}`,
      "--stage-package-identity", `sha256:${PACKAGE_B}`,
    ]));
    expect([...keys].sort()).toEqual(["hub/models--Qwen--Qwen3-0.6B", `llama-cpp-views/${PACKAGE_B}`, "native-gguf-stages/g1",
      `stage-cas/packages/${PACKAGE_B}`]);
  });
});

describe("NodeCacheEvictor", () => {
  it("evicts idle regenerable content and never touches pinned, in-use or component content", async () => {
    const root = await cache();
    await file(root, ["native-embeddings", "legacy.bin"], 6, NOW - 1_000);
    await file(root, ["native-stages", "old", "w.bin"], 4, NOW - 9 * DAY);
    await file(root, ["native-stages", "running", "w.bin"], 4, NOW - 10 * DAY);
    await file(root, ["native-stages", "fresh", "w.bin"], 4, NOW - 60_000);
    await file(root, ["hub", "models--Org--Model", "blobs", "x"], 3, NOW - 8 * DAY);
    await file(root, ["pinned-native-stages", PACKAGE_A, "w.bin"], 4, NOW - 30 * DAY);
    await file(root, ["component-updates", "objects", "c.bin"], 2, NOW - 30 * DAY);
    await file(root, ["llama-cpp-builds", "b1", "llama.dll"], 1, NOW - 30 * DAY);
    await file(root, ["memory-embedding", "model.bin"], 1, NOW - 30 * DAY);
    await file(root, ["unknown-folder", "data.bin"], 1, NOW - 30 * DAY);
    const tracker = new NodeCacheUsageTracker(root, join(root, "..", `usage-${process.pid}.json`), () => NOW);
    const exit = deferred<void>();
    const agent = tracker.wrap(launchAgent(exit.promise));
    await agent.start({ launchId: "l1", pipelineId: "p", deploymentGeneration: 1, nodeId: "n",
      process: stageProcess([join(root, "native-stages", "running")]) }, new AbortController().signal);
    const logs: string[] = [];
    const evictor = new NodeCacheEvictor({
      cacheRoot: root, maxDiskBytes: () => 32 * MIB, tracker, now: () => NOW,
      logger: { info: (message) => logs.push(message), warn: (message) => logs.push(message) },
    });
    // 30 MiB used of 32: above 85 percent; target 70 percent (22.4 MiB).
    const report = await evictor.run("test");
    expect(report.evicted.map(({ key }) => key)).toEqual(["native-embeddings", "native-stages/old"]);
    expect(report.afterBytes).toBe(20 * MIB);
    expect(await exists(root, "native-stages", "running")).toBe(true);
    expect(await exists(root, "native-stages", "fresh")).toBe(true);
    expect(await exists(root, "pinned-native-stages", PACKAGE_A)).toBe(true);
    expect(await exists(root, "component-updates")).toBe(true);
    expect(await exists(root, "llama-cpp-builds", "b1")).toBe(true);
    expect(await exists(root, "unknown-folder")).toBe(true);
    expect(await readdir(join(root, "native-stages"))).toEqual(["fresh", "running"]);
    expect(logs.at(-1)).toMatch(/^node_cache_eviction_completed:reason=test:beforeMiB=30:afterMiB=20:limitMiB=32:evicted=2:freedMiB=10/);
    expect(logs.join("\n")).not.toContain(root);
    exit.resolve();
  });

  it("evicts the second copy that llama.cpp needed of a package, unless a stage reads it", async () => {
    const root = await cache();
    const views = ["llama-cpp-views"];
    await file(root, [...views, `${PACKAGE_A}-v1.gguf`], 4, NOW - 9 * DAY);
    await file(root, [...views, `${PACKAGE_B}-v1.gguf`], 4, NOW - 8 * DAY);
    await file(root, [...views, `.mycellios-evicting-${PACKAGE_B}-v1.gguf-0`], 2, NOW - DAY);
    await file(root, [...views, `.${PACKAGE_B}-v1.gguf.0.tmp`], 1, NOW - 30 * DAY);
    const tracker = new NodeCacheUsageTracker(root, null, () => NOW);
    const agent = tracker.wrap(launchAgent(new Promise(() => undefined)));
    await agent.start({ launchId: "l1", pipelineId: "p", deploymentGeneration: 1, nodeId: "n",
      process: stageProcess(["--stage-package-identity", `sha256:${PACKAGE_A}`, "--llama-cpp-view-cache", join(root, ...views)]) },
      new AbortController().signal);
    const evictor = new NodeCacheEvictor({ cacheRoot: root, maxDiskBytes: () => 7 * MIB, tracker, now: () => NOW,
      logger: { info: () => undefined, warn: () => undefined } });
    const report = await evictor.run("test");
    expect(report.evicted.map(({ kind, bytes }) => [kind, bytes / MIB])).toEqual([["legacy", 2], ["llama-cpp-view", 4]]);
    expect(await readdir(join(root, ...views))).toEqual([`.${PACKAGE_B}-v1.gguf.0.tmp`, `${PACKAGE_A}-v1.gguf`]);
  });

  it("keeps the selected CPU target through both installed-node wrappers and releases failed stages", async () => {
    const root = await cache();
    const tracker = new NodeCacheUsageTracker(root, null, () => NOW);
    const prepareRuntime = vi.fn(async () => []);
    let fail!: (reason: Error) => void;
    const stopped = new Promise<void>((_resolve, reject) => { fail = reject; });
    const activity = trackStageActivity({ ...launchAgent(stopped), prepareRuntime }, async () => undefined);
    const wrapped = tracker.wrap(activity.agent);
    const signal = new AbortController().signal;
    const plan = description();
    const target = { build: "llama.cpp-b12613-win-vulkan-x64", backend: "cpu" as const };
    const progress = vi.fn();
    await wrapped.prepareRuntime!(plan, "n", progress, signal, target);
    expect(prepareRuntime).toHaveBeenCalledWith(plan, "n", progress, signal, target);
    const handle = await wrapped.start({ launchId: "l1", pipelineId: "p", deploymentGeneration: 1, nodeId: "n",
      process: stageProcess([join(root, "native-gguf-stages", "range-a")]) }, signal);
    expect(activity.active()).toBe(1);
    fail(new Error("stage disconnected"));
    await expect(handle.exited).rejects.toThrow("stage disconnected");
    expect(activity.active()).toBe(0);
  });

  it("defers everything but legacy content while a preparation is in flight", async () => {
    const root = await cache();
    await file(root, ["native-embeddings", "legacy.bin"], 2, NOW - DAY);
    await file(root, ["native-stages", "old", "w.bin"], 10, NOW - 9 * DAY);
    const tracker = new NodeCacheUsageTracker(root, null, () => NOW);
    const finish = deferred<readonly PythonLaunchProcess[]>();
    const agent = tracker.wrap({ ...launchAgent(new Promise(() => undefined)), prepareRuntime: () => finish.promise });
    const preparing = agent.prepareRuntime!(description(), "n");
    const evictor = new NodeCacheEvictor({ cacheRoot: root, maxDiskBytes: () => 11 * MIB, tracker, now: () => NOW,
      logger: { info: () => undefined, warn: () => undefined } });
    const report = await evictor.run("test");
    expect(report).toMatchObject({ deferred: true });
    expect(report.evicted.map(({ key }) => key)).toEqual(["native-embeddings"]);
    finish.resolve([]);
    await preparing;
    expect((await evictor.run("again")).evicted.map(({ key }) => key)).toEqual(["native-stages/old"]);
  });

  it("removes only the CAS package whose objects no other package links, through the locked cleanup", async () => {
    const root = await cache();
    const objects = join(root, "stage-cas", "objects", "sha256", "aa");
    await file(root, ["stage-cas", "objects", "sha256", "aa", "shared"], 4, NOW - 9 * DAY);
    await file(root, ["stage-cas", "objects", "sha256", "aa", "only-a"], 6, NOW - 9 * DAY);
    await file(root, ["stage-cas", "objects", "sha256", "aa", "only-b"], 2, NOW - 2 * DAY);
    for (const [id, names] of [[PACKAGE_A, ["shared", "only-a"]], [PACKAGE_B, ["shared", "only-b"]]] as const) {
      await mkdir(join(root, "stage-cas", "packages", id), { recursive: true });
      for (const name of names) await link(join(objects, name), join(root, "stage-cas", "packages", id, name));
      await utimes(join(root, "stage-cas", "packages", id), (NOW - 3 * DAY) / 1_000, (NOW - 3 * DAY) / 1_000);
    }
    const entries = await scanEvictableCacheEntries(root, { includeStageCas: true });
    expect(entries.map(({ key, bytes }) => [key, bytes / MIB])).toEqual([
      [`stage-cas/packages/${PACKAGE_A}`, 6],
      [`stage-cas/packages/${PACKAGE_B}`, 2],
    ]);
    const removed: string[] = [];
    const tracker = new NodeCacheUsageTracker(root, null, () => NOW);
    const evictor = new NodeCacheEvictor({ cacheRoot: root, maxDiskBytes: () => 13 * MIB, tracker, now: () => NOW,
      removeStagePackage: async (id) => { removed.push(id); await rm(join(root, "stage-cas", "packages", id), { recursive: true });
        await rm(join(objects, "only-a")); },
      logger: { info: () => undefined, warn: () => undefined } });
    const report = await evictor.run("test");
    expect(removed).toEqual([PACKAGE_A]);
    expect(report.afterBytes).toBe(6 * MIB);
    // Without a cleanup runner (seed-only nodes) CAS content is never selected.
    expect(await scanEvictableCacheEntries(root, { includeStageCas: false })).toEqual([]);
  });

  it("starts a run from governor observations only above the high-water mark", async () => {
    const tracker = new NodeCacheUsageTracker("/unused", null, () => NOW);
    const measure = vi.fn(async () => 0);
    const evictor = new NodeCacheEvictor({ cacheRoot: "/unused", maxDiskBytes: () => 100, tracker, measure,
      logger: { info: () => undefined, warn: () => undefined } });
    evictor.observe(84);
    expect(measure).not.toHaveBeenCalled();
    evictor.observe(85);
    await vi.waitFor(() => expect(measure).toHaveBeenCalledTimes(1));
  });
});

describe("removeStageCachePackage", () => {
  it("invokes the Python cache cleanup for one exact package and checks its answer", async () => {
    const run = vi.fn(async (_executable: string, _args: string[], _env: NodeJS.ProcessEnv) => JSON.stringify({ target: PACKAGE_A, package_removed: true }));
    await removeStageCachePackage({ pythonExecutable: "python", pythonPath: "/py", cacheRoot: "/cache", packageId: PACKAGE_A }, run);
    expect(run.mock.calls[0]![1]).toEqual(["-u", "-m", "distributed_runtime.stage_artifact_cache", "cleanup",
      "--cache-root", join("/cache", "stage-cas"), "--package-id", PACKAGE_A, "--prune-package-objects"]);
    await expect(removeStageCachePackage({ pythonExecutable: "python", pythonPath: "/py", cacheRoot: "/cache", packageId: "../x" }, run))
      .rejects.toThrow("stage_cache_package_id_invalid");
    run.mockResolvedValueOnce(JSON.stringify({ target: PACKAGE_B, package_removed: true }));
    await expect(removeStageCachePackage({ pythonExecutable: "python", pythonPath: "/py", cacheRoot: "/cache", packageId: PACKAGE_A }, run))
      .rejects.toThrow("stage_cache_cleanup_returned_wrong_target");
  });
});

async function cache(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "mycellios-cache-eviction-"));
  cleanup.push(directory);
  const root = join(directory, "cache");
  await mkdir(root);
  return root;
}

async function file(root: string, parts: string[], mib: number, mtimeMs: number): Promise<void> {
  const path = join(root, ...parts);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, Buffer.alloc(mib * MIB));
  await utimes(path, mtimeMs / 1_000, mtimeMs / 1_000);
  for (let depth = parts.length - 1; depth > 0; depth -= 1) {
    await utimes(join(root, ...parts.slice(0, depth)), mtimeMs / 1_000, mtimeMs / 1_000);
  }
}

async function exists(root: string, ...parts: string[]): Promise<boolean> {
  return await stat(join(root, ...parts)).then(() => true, () => false);
}

function stageProcess(args: string[]): PythonLaunchProcess {
  return { kind: "remote-stage", nativeGguf: null, command: { executable: "python", args } } as unknown as PythonLaunchProcess;
}

function description(): PythonPipelineLaunchDescription {
  return { launchId: "l1", runtimeModel: { source: "Org/Model" }, launchOrder: [] } as unknown as PythonPipelineLaunchDescription;
}

function launchAgent(exited: Promise<void>): LaunchAgent {
  return {
    id: "fixture",
    start: async () => ({ ready: Promise.resolve(), exited: exited.then(() => ({ code: 0, signal: null })), stop: async () => undefined }) as unknown as LaunchProcessHandle,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
