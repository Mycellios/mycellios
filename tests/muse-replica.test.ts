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

it("gives long Muse prefill enough time but stays inside the request deadline", async () => {
  const { musePrefillTimeout } = await import("../src/contracts/muse.js");
  expect(musePrefillTimeout(1023, 900000, true)).toBeUndefined();
  expect(musePrefillTimeout(1024, 900000, true)).toBe(450000);
  expect(musePrefillTimeout(4096, 900000, false)).toBe(120000);
  expect(musePrefillTimeout(4096, 60000, false)).toBe(59000);
});

const prefillDelay = process.env.MYCELLIOS_TEST_LONG_PREFILL === "1" ? 305_000 : 120;
it.skipIf(process.platform !== "linux")("launches a loopback process and validates authentication, CUDA diagnostic and prefill", async () => {
  const { settings, launch } = await fixture();
  launch.mockRestore();
  const { createServer } = await import("node:net");
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const { chmod } = await import("node:fs/promises");
  await writeFile(settings.binaryPath, `#!/usr/bin/env node
const args = process.argv;
const arg = key => args[args.indexOf(key)+1];
if (arg("--device") !== "CUDA0" || arg("-ngl") !== "all" || arg("--host") !== "127.0.0.1") process.exit(1);
require("node:http").createServer(async (req, res) => {
  if (req.headers.authorization !== "Bearer " + process.env.LLAMA_API_KEY) return res.writeHead(401).end();
  const send = data => res.end(JSON.stringify(data));
  if (req.url === "/props") return send({total_slots:1,default_generation_settings:{n_ctx:Number(arg("-c"))}});
  if (req.url === "/v1/models") return send({data:[{id:arg("--alias")}]});
  if (req.url === "/apply-template") return send({prompt:"hello"});
  if (req.url === "/tokenize") return send({tokens:[1,2,3]});
  if (req.url === "/v1/chat/completions") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { seed } = JSON.parse(raw);
    res.writeHead(200,{"content-type":"text/event-stream"});
    if (seed === 2) res.flushHeaders();
    await new Promise(resolve => setTimeout(resolve, ${prefillDelay}));
    const event = {model:"muse",choices:[{index:0,delta:{content:"ok"},finish_reason:"stop"}],usage:{prompt_tokens:3,completion_tokens:1}};
    return res.end("data: "+JSON.stringify(event)+"\\n\\ndata: [DONE]\\n\\n");
  }
  res.writeHead(404).end();
}).listen(Number(arg("--port")),arg("--host"),()=>console.error("offloaded 49/49 layers to GPU"));
`);
  await chmod(settings.binaryPath, 0o700);
  const { museProfile } = await import("../src/contracts/muse.js");
  const server = local.launchMuse({ ...settings, port, profile: museProfile.parse(settings.profile) });
  close.push(() => server.stop());
  const signal = AbortSignal.timeout(prefillDelay + 9000);
  await server.wait(signal);
  const messages = [{ role: "user", content: "hello" }];
  await expect(collect(server.generate({ messages, max_tokens: 32768 }, signal))).rejects.toThrow();
  const transport = vi.spyOn(globalThis, "fetch");
  const started = Date.now();
  await Promise.all([1, 2].map(async seed => {
    const result = await collect(server.generate({ messages, max_tokens: 5, seed }, signal));
    expect(result.at(-1)?.metrics?.outputTokens).toBe(1);
  }));
  expect(Date.now() - started).toBeGreaterThanOrEqual(prefillDelay);
  expect(transport.mock.calls.some(([url]) => String(url).endsWith("/v1/chat/completions"))).toBe(false);
  await expect(collect(server.generate({ messages, max_tokens: 5 }, AbortSignal.timeout(50)))).rejects.toThrow();
}, prefillDelay + 15000);
