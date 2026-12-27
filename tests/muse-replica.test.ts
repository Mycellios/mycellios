import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as local from "../src/adapters/muse-local.js";
import { MUSE_MODEL } from "../src/contracts/muse.js";
import { sha256Text } from "../src/core/json.js";
import { MuseReplica } from "../src/node/muse-replica.js";

async function collect<T>(stream: AsyncIterable<T>) {
  const chunks: T[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

const close: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of close.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "muse-replica-"));
  close.push(() => rm(dir, { recursive: true, force: true }));
  const binaryPath = join(dir, "llama-server");
  const ggufPath = join(dir, "weights.gguf");
  await writeFile(binaryPath, "binary");
  await writeFile(ggufPath, "weights");
  const profile = {
    model: MUSE_MODEL, modelDigest: sha256Text("weights"), binarySha256: sha256Text("binary").slice(7),
    backend: "cuda", version: "1.0.0", deviceName: "GPU fixture", layers: 48,
    precision: "q4_k", contextLimit: 32768, memoryMiB: 19000,
  };
  const settings = { profile, binaryPath, ggufPath, port: 15722 };
  const state = { enabled: true };
  const options = { nodeId: "device-1", buildSourceId: sha256Text("build"), enabled: () => state.enabled };
  const backend = {
    closed: new Promise<void>(() => {}), wait: async () => {}, ready: async () => true,
    stop: vi.fn(async () => {}),
    async *generate() {
      yield { index: 0, text: "Hello" };
      yield { index: 1, text: "", metrics: { inputTokens: 5, outputTokens: 1 } };
    },
  };
  const launch = vi.spyOn(local, "launchMuse").mockReturnValue(backend);
  const replica = new MuseReplica(settings, options);
  close.push(() => replica.stop());
  return { replica, launch, backend, state, settings, options };
}

it("requires pinned weights, pinned binary and the local CUDA replica profile", async () => {
  const { replica, settings, options, launch } = await fixture();
  expect(() => new MuseReplica({ ...settings, profile: { ...settings.profile, backend: "cpu" } }, options)).toThrow();
  expect(() => new MuseReplica({ ...settings, url: "https://example.invalid" }, options)).toThrow();
  await writeFile(settings.ggufPath, "different");
  await replica.refresh();
  expect(launch).not.toHaveBeenCalled();
  expect(replica.deployments()).toEqual([]);
  await writeFile(settings.ggufPath, "weights");
  await writeFile(settings.binaryPath, "different");
  await new MuseReplica(settings, options).refresh();
  expect(launch).not.toHaveBeenCalled();
});

it("withdraws on owner pause and requires a lease for ordinary calls", async () => {
  const { replica, settings, state, backend } = await fixture();
  await replica.refresh();
  expect(replica.deployments()[0]).toMatchObject({ adapter: "muse", verificationState: "pending", freeSlots: 1 });
  const request = { model: MUSE_MODEL, messages: [{ role: "user" as const, content: "text" }], max_tokens: 5 };
  const signal = new AbortController().signal;
  const job = { jobId: "job", request };
  await expect(collect(replica.generate(job, signal))).rejects.toThrow("muse_replica_unavailable");
  const lease = { id: "lease", deadline: Date.now() + 10000 };
  const chunks = replica.generate({ ...job, lease }, signal)[Symbol.asyncIterator]();
  expect((await chunks.next()).value.text).toBe("Hello");
  expect(replica.adapterFor(MUSE_MODEL, settings.profile.modelDigest)).toBeNull();
  expect((await chunks.next()).value.metrics).toEqual({ inputTokens: 5, outputTokens: 1 });
  await chunks.next();
  state.enabled = false;
  await replica.refresh();
  expect(replica.deployments()).toEqual([]);
  expect(backend.stop).toHaveBeenCalledOnce();
});

it("requires complete matching Muse output and bounded measured usage", async () => {
  const frame = (value: object) => "data: " + JSON.stringify({ model: "muse", ...value }) + "\n\n";
  const answer = frame({ choices: [{ index: 0, delta: { content: "Hi" }, finish_reason: "stop" }] });
  const usage = frame({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } });
  const done = "data: [DONE]\n\n";
  const parse = (text: string, max = 2) => collect(local.museChunks(new Response(text).body!, max));
  expect(await parse(answer + usage + done)).toEqual([
    { index: 0, text: "Hi" },
    { index: 1, text: "", finishReason: "stop", metrics: { inputTokens: 3, outputTokens: 2 } },
  ]);
  await expect(parse(answer + done)).rejects.toThrow();
  await expect(parse(answer + usage)).rejects.toThrow();
  await expect(parse(answer + usage + done, 1)).rejects.toThrow();
  await expect(parse(answer.replace("muse", "other") + usage + done)).rejects.toThrow();
});
