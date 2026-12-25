import { manifest } from "../src/contracts/standalone-gguf.js";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { createHmac, createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { once } from "node:events";
import { createCoordinator } from "../src/coordinator/server.js";
import WebSocket from "ws";
import { expect, it, vi } from "vitest";
import { launch, launchArgs, verifyManifest } from "../src/adapters/standalone-gguf.js";
import { MusePriority } from "../src/node/muse-priority.js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createNodeSession, serveNode, ResidentModels, startNode } from "../src/node/standalone-gguf.js";
import { GgufAdmission } from "../src/scheduler/gguf-admission.js";

it("pins the split, files, CPU isolation and shared GPU pool", async () => {
  const binary = { path: process.execPath, sha256: "0".repeat(64) };
  const config = {
    muse: { binary, weights: binary, draft: binary, dflash2: ["--dflash2", "{draft}"], prefix: "" as const, port: 2001 },
    "qwen4-35b-a3b": { binary, port: 2002, shards: [1, 2].map(i => ({ ...binary, path: "/test-0000" + i + "-of-00002.gguf" })) },
  };
  expect(launchArgs(config, "muse")).toEqual(expect.arrayContaining(["--kv-unified", "573440", "12", "q8_0", "--dflash2"]));
  const solo = manifest.parse({ muse: config.muse });
  expect(launchArgs(solo, "muse")).toEqual(launchArgs(config, "muse"));
  expect(() => launchArgs(solo, "qwen4-35b-a3b")).toThrow("model_disabled");
  await expect(verifyManifest(solo)).rejects.toThrow("artifact_mismatch");
  const visual = { ...config, muse: { ...config.muse, projector: binary } };
  expect(launchArgs(visual, "muse")).toEqual(expect.arrayContaining(["--mmproj", binary.path, "--mmproj-offload", "524288"]));
  await expect(new GgufAdmission(true).run("a", "muse", new AbortController().signal, async () => 524289, async () => true)).rejects.toThrow("context");
  expect(launchArgs(config, "qwen4-35b-a3b")).toEqual(expect.arrayContaining(["none", "262144", "1", "q4_0"]));
  await expect(verifyManifest(config)).rejects.toThrow("artifact_mismatch");
  config["qwen4-35b-a3b"].shards.reverse();
  await expect(verifyManifest(config)).rejects.toThrow("invalid_split");
});

it("shares context dynamically, limits long requests and releases cancelled owners", async () => {
  const gate = new GgufAdmission();
  const wait = Promise.withResolvers<void>();
  const signal = new AbortController().signal;
  const start = vi.fn(async () => wait.promise);
  const run = (owner: string, n: number, s = signal) => gate.run(owner, "muse", s, async () => n, start);
  const first = run("a", 524288 + 32768 + 1024);
  const large = run("b", 66000);
  const short = run("c", 15359);
  const remainder = run("last", 1);
  const overflow = run("extra", 1);
  const queued = new AbortController();
  const same = run("a", 1, queued.signal);
  const third = run("a", 1);
  await expect(run("d", 573441)).rejects.toThrow("context");
  await gate.run("cpu", "qwen4-35b-a3b", signal, async () => 262144, async () => true);
  expect(start).toHaveBeenCalledTimes(3);
  queued.abort();
  await expect(same).rejects.toThrow();
  wait.resolve();
  await Promise.all([first, large, short, remainder, overflow, third]);
  expect(start).toHaveBeenCalledTimes(6);
});

it("registers only the pinned node, streams tools, cancels and withdraws on disconnect", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const sha = "a".repeat(64);
  const secret = randomBytes(32).toString("hex");
  const headers = { authorization: "Bearer " + secret, "content-type": "application/json" };
  const runtime = await createCoordinator({ host: "127.0.0.1", port: 0, databasePath: ":memory:", requestTimeoutMs: 5000,
    allowDevelopmentAdapters: false }, { ggufTrust: { publicKey: publicKey.export({ format: "pem", type: "spki" }).toString(),
    manifestSha256: sha, accountSecret: "b".repeat(64), clientDigests: [createHash("sha256").update(secret).digest("hex")], museAlias: "test-alias" } });
  const { app } = runtime;
  const base = await app.listen({ host: "127.0.0.1", port: 0 }) + "/gguf";
  const cancelled = vi.fn();
  const chunk = 'data: {"choices":[{"delta":{"tool_calls":[{"index":0}]}}]}\n\n';
  const backend = {
    ready: async () => true,
    json: vi.fn(async (path: string) => path === "/apply-template" ? { prompt: "prompt" } : { tokens: [1, 2] }),
    request: vi.fn(async (_path: string, signal: AbortSignal, input: any) => {
      if (!input.stream) return Response.json({ model: input.model });
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(Buffer.from(chunk));
        signal.addEventListener("abort", () => { cancelled(); controller.error(signal.reason); });
      } }));
    }),
  };
  const seller = generateKeyPairSync("ed25519");
  const priority = new MusePriority(seller.publicKey);
  let hold = false;
  const connect = (hash: string, key = privateKey, solo = false, resident?: ResidentModels, session?: ReturnType<typeof createNodeSession>) => {
    const ws = new WebSocket(base.replace("http:", "ws:") + "/connect", { autoPong: false });
    ws.on("ping", data => { if (!hold || !data.length) ws.pong(data); });
    serveNode(ws, key, hash, solo ? { muse: backend } : { muse: backend, "qwen4-35b-a3b": backend }, false, priority, resident, session);
    return ws;
  };
  const catalog = async () => (await (await fetch(base + "/v1/models", { headers })).json()).data;
  try {
    expect((await fetch(base + "/v1/models")).status).toBe(401);
    const subject = "c".repeat(64);
    const mac = createHmac("sha256", "b".repeat(64)).update("bearer:" + subject).digest("hex");
    const signed = (id:string) => fetch(base + "/v1/models", { headers: { authorization: "Bearer " + id + "." + mac } });
    expect((await signed(subject)).status).toBe(200);
    expect((await signed("d".repeat(64))).status).toBe(401);
    await once(connect("b".repeat(64)), "close");
    await once(connect(sha, generateKeyPairSync("ed25519").privateKey), "close");
    expect(await catalog()).toEqual([]);
    const node = connect(sha);
    await vi.waitFor(async () => expect(await catalog()).toHaveLength(2));
    expect(await catalog()).toEqual(expect.arrayContaining([expect.objectContaining({id:"muse",conversation_cache:true})]));
    const url = base + "/inference/v1/chat/completions";
    const body = { model: "test-alias", messages: [{ role: "user", content: "hello" }], tools: [{ type: "function" }] };
    const post = (extra: object) => fetch(url, { method: "POST", headers, body: JSON.stringify({ ...body, ...extra }) });
    expect((await post({ id_slot: 1 })).status).toBe(400);
    expect(await (await post({ model: "qwen4-35b-a3b" })).json()).toEqual({ model: "qwen4-35b-a3b" });
    const content = "😃sí".repeat(35000);
    const ping = vi.fn();
    node.on("ping", ping);
    hold = true;
    const large = post({ messages: [{role:"user",content}] });
    await vi.waitFor(() => expect(ping.mock.calls.some(([data]) => data.length === 12)).toBe(true));
    const firstAck = ping.mock.calls.find(([data]) => data.length === 12)![0];
    node.pong(Buffer.alloc(12));
    const short = post({ model: "qwen4-35b-a3b" });
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(ping.mock.calls.filter(([data]) => data.length === 12)).toHaveLength(1);
    expect(backend.request).toHaveBeenCalledTimes(1);
    hold = false;
    node.pong(firstAck);
    expect(await (await large).json()).toEqual({ model: "muse" });
    expect(await (await short).json()).toEqual({ model: "qwen4-35b-a3b" });
    expect(ping.mock.calls.filter(([data]) => data.length === 12).length).toBeGreaterThan(6);
    expect(backend.request.mock.calls.some(([, , input]) => input.messages[0].content === content)).toBe(true);
    // A slow template call in the bulk lane must not serialize compact text.
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    backend.json.mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      return { prompt: "document" };
    });
    const document = post({ messages: [{ role: "user", content }] });
    await entered.promise;
    try {
      expect(await (await post({})).json()).toEqual({ model: "muse" });
    } finally { release.resolve(); }
    expect((await document).status).toBe(200);
    const response = await post({ stream: true });
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(chunk);
    expect(backend.request.mock.lastCall?.[2]).toMatchObject({ tools: body.tools, cache_prompt: false, model: "muse" });
    await reader.cancel();
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalled());
    expect((await post({ cache_prompt: true })).status).toBe(400);
    const first = "a".repeat(64), second = "b".repeat(64);
    const ask = async (authorization: string, hint: string, reuse: boolean) => {
      const res = await fetch(url, { method: "POST", headers: { ...headers, authorization },
        body: JSON.stringify({ ...body, prompt_cache_key: hint }) });
      expect(res.status).toBe(200);
      await res.json();
      const payload = backend.request.mock.lastCall?.[2];
      expect(payload).toMatchObject({ cache_prompt: reuse });
      expect(JSON.stringify(payload)).not.toContain(hint);
      return (payload as { id_slot?: number }).id_slot;
    };
    const slot = await ask(headers.authorization, first, false);
    expect(await ask(headers.authorization, first, true)).toBe(slot);
    expect(await ask(headers.authorization, second, false)).not.toBe(slot);
    expect(await ask("Bearer " + subject + "." + mac, first, false)).not.toBe(slot);
    expect(await ask(headers.authorization, first, true)).toBe(slot);
    expect((await post({ prompt_cache_key: "bad-hint" })).status).toBe(400);
    expect((await post({ model: "qwen4-35b-a3b", prompt_cache_key: first })).status).toBe(400);
    backend.json.mockImplementation(async path => path === "/apply-template" ? { prompt: "long" } : { tokens: Array(70000).fill(1) });
    expect(await ask(headers.authorization, first, true)).toBe(slot);
    for (let i = 0; i < 2; i++) {
      await (await post({})).json();
      expect(backend.request.mock.lastCall?.[2]).toMatchObject({ cache_prompt: false });
    }
    const signedSale = (age = 0) => {
      const stamp = String(Date.now() - age), nonce = randomUUID();
      const bytes = Buffer.from(JSON.stringify(["muse-seller-v1", stamp, nonce, 128, null, [["user", "hello"]]]));
      const marker = [stamp, nonce, sign(null, bytes, seller.privateKey).toString("base64url")].join(".");
      return { stream: true, stream_options: { include_usage: true }, tools: undefined, max_tokens: 128,
        messages: [{ role: "user", content: "hello", mycellios_muse_priority: marker }] };
    };
    const extendedSale = () => {
      const stamp = String(Date.now()), nonce = randomUUID();
      const tools = [{ type: "function", function: { name: "lookup" } }];
      const bytes = Buffer.from(JSON.stringify(["muse-seller-v2", stamp, nonce, 128, null, body.messages, tools, "auto"]));
      const marker = ["v2", stamp, nonce, sign(null, bytes, seller.privateKey).toString("base64url")].join(".");
      return { stream: true, stream_options: { include_usage: true }, tools, tool_choice: "auto", max_tokens: 128,
        messages: [{ ...body.messages[0], mycellios_muse_priority: marker }] };
    };
    expect((await post({ ...extendedSale(), tool_choice: "required" })).status).toBe(400);
    const count = backend.request.mock.calls.length;
    backend.json.mockImplementation(async path => path === "/apply-template" ? { prompt: "long" } : { tokens: Array(130945).fill(1) });
    expect((await post(extendedSale())).status).toBe(413);
    expect(backend.request).toHaveBeenCalledTimes(count);
    backend.json.mockImplementation(async path => path === "/apply-template" ? { prompt: "long" } : { tokens: Array(130944).fill(1) });
    backend.request.mockImplementationOnce(async () => new Response(chunk));
    expect((await post(extendedSale())).status).toBe(200);
    const sale = signedSale();
    const marker = sale.messages[0]!.mycellios_muse_priority;
    backend.request.mockImplementationOnce(async () => new Response(chunk));
    backend.json.mockClear();
    const delivered = await post(sale);
    expect(delivered.status).toBe(200);
    expect(await delivered.text()).toBe(chunk);
    expect(JSON.stringify(backend.json.mock.calls)).not.toContain(marker);
    expect(backend.request.mock.lastCall?.[2].messages).toEqual([{ role: "user", content: "hello" }]);
    expect((await post(sale)).status).toBe(400);
    backend.request.mockImplementationOnce(async () => new Response(chunk));
    expect((await post(signedSale(46000))).status).toBe(429);
    // A queued sale must expire even if a previous preflight has not returned.
    const measuring = Promise.withResolvers<void>(), unblock = Promise.withResolvers<void>();
    backend.json.mockImplementationOnce(async () => {
      measuring.resolve();
      await unblock.promise;
      return { prompt: "slow" };
    });
    const slow = post({});
    await measuring.promise;
    const before = backend.request.mock.calls.length;
    try {
      expect((await post(signedSale(44700))).status).toBe(429);
      expect(backend.request).toHaveBeenCalledTimes(before);
    } finally { unblock.resolve(); }
    expect((await slow).status).toBe(200);
    // An outage during two long Muse streams must pause reading both backends while
    // the link is down, then deliver every unreceived frame exactly once.
    node.terminate();
    await vi.waitFor(async () => expect(await catalog()).toEqual([]));
    const resumableSession = createNodeSession(false);
    const outageNode = connect(sha, privateKey, false, undefined, resumableSession);
    await vi.waitFor(async () => expect(await catalog()).toHaveLength(2));
    const controlled = (prefix: string) => {
      // 640 KiB per response: more than the 512 KiB replay window.
      const chunks = Array.from({ length: 40 }, (_, i) => `${prefix}${i};`.padEnd(16 * 1024, prefix));
      const stream = new TransformStream<Uint8Array, Uint8Array>();
      const sink = stream.writable.getWriter();
      backend.request.mockImplementationOnce(async () => new Response(stream.readable));
      const outage = {
        written: 0, finished: false, expected: chunks.join(""),
        start: () => sink.write(Buffer.from(prefix)),
        finish: async () => {
          for (const part of chunks) { await sink.write(Buffer.from(part)); outage.written++; }
          await sink.close();
          outage.finished = true;
        },
      };
      return outage;
    };
    const firstOutage = controlled("A");
    const secondOutage = controlled("B");
    const callsBeforeOutage = backend.request.mock.calls.length;
    const firstStream = post({ stream: true, prompt_cache_key: first });
    await firstOutage.start();
    const firstResponse = await firstStream;
    const secondStream = post({ stream: true, prompt_cache_key: second });
    await secondOutage.start();
    const secondResponse = await secondStream;
    expect(firstResponse.status).toBe(200);
    expect(secondResponse.status).toBe(200);
    const firstReader = firstResponse.body!.getReader();
    const secondReader = secondResponse.body!.getReader();
    const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
    expect(decode((await firstReader.read()).value)).toBe("A");
    expect(decode((await secondReader.read()).value)).toBe("B");
    outageNode.terminate();
    await vi.waitFor(async () => expect(await catalog()).toEqual([]));
    const finishing = Promise.all([firstOutage.finish(), secondOutage.finish()]);
    await vi.waitFor(() => {
      expect(firstOutage.written).toBeGreaterThanOrEqual(1);
      expect(secondOutage.written).toBeGreaterThanOrEqual(1);
    });
    // A round trip gives an unthrottled in-memory producer ample turns to finish.
    expect(await catalog()).toEqual([]);
    expect([firstOutage.finished, secondOutage.finished]).toEqual([false, false]);
    expect(resumableSession.jobs.size).toBe(2);
    const reconnected = connect(sha, privateKey, false, undefined, resumableSession);
    await vi.waitFor(async () => expect(await catalog()).toHaveLength(2));
    const drain = async (stream: typeof firstReader) => {
      const parts: Uint8Array[] = [];
      for (let next = await stream.read(); !next.done; next = await stream.read()) parts.push(next.value);
      return Buffer.concat(parts).toString();
    };
    const [firstText, secondText] = await Promise.all([drain(firstReader), drain(secondReader), finishing]);
    expect(firstText.length).toBe(firstOutage.expected.length);
    expect(firstText === firstOutage.expected).toBe(true);
    expect(secondText.length).toBe(secondOutage.expected.length);
    expect(secondText === secondOutage.expected).toBe(true);
    await vi.waitFor(() => expect(resumableSession.jobs.size).toBe(0));
    expect(backend.request).toHaveBeenCalledTimes(callsBeforeOutage + 2);
    reconnected.terminate();
    await once(reconnected, "close");
    await vi.waitFor(async () => expect(await catalog()).toEqual([]));
    expect((await post({})).status).toBe(503);
    hold = false;
    let enabled = true;
    const resident = new ResidentModels(() => enabled, 1);
    const enrolled = connect(sha, privateKey, true, resident);
    await vi.waitFor(async () => expect(await catalog()).toEqual([expect.objectContaining({ id: "muse" })]));
    expect((await post({ model: "qwen4-35b-a3b" })).status).toBe(503);
    expect((await post({})).status).toBe(200);
    expect((await post(sale)).status).toBe(400);
    expect(resident.snapshot()).toEqual(["muse"]);
    enabled = false;
    expect(resident.snapshot()).toEqual([]);
    const calls = backend.request.mock.calls.length;
    expect((await post({})).status).toBe(503);
    expect(backend.request).toHaveBeenCalledTimes(calls);
    expect(resident.active).toBe(0);
    enabled = true;
    enrolled.terminate();
    await once(enrolled, "close");
    expect(resident.snapshot()).toEqual([]);
  } finally {
    for (const client of app.websocketServer.clients) client.terminate();
    await runtime.close();
  }
});

it("runs a pinned resident backend only once and withdraws it on host shutdown", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "resident-"));
  const controller = new AbortController();
  const resident = new ResidentModels(() => true, 1);
  const endpoint = createServer().listen(0, "127.0.0.1");
  await once(endpoint, "listening");
  const port = (endpoint.address() as { port: number }).port;
  const path = resolve("tests/fixtures/gguf-server.mjs");
  const binary = { path, sha256: createHash("sha256").update(await readFile(path)).digest("hex") };
  const bytes = JSON.stringify({ muse: { binary, weights: binary, draft: binary, port, prefix: "", dflash2: ["--dflash2", "{draft}"] } });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const file = resolve(directory, "manifest.json");
  const pem = resolve(directory, "identity.pem");
  await writeFile(file, bytes);
  await writeFile(pem, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
  const runtime = await createCoordinator({ host: "127.0.0.1", port: 0, databasePath: ":memory:", requestTimeoutMs: 5000,
    allowDevelopmentAdapters: false }, { ggufTrust: { publicKey: publicKey.export({ format: "pem", type: "spki" }).toString(),
      manifestSha256: createHash("sha256").update(bytes).digest("hex"), accountSecret: "b".repeat(64), clientDigests: ["c".repeat(64)] } });
  const base = await runtime.app.listen({ host: "127.0.0.1", port: 0 });
  const start = () => startNode(file, pem, Number(new URL(base).port), { resident, signal: controller.signal });
  let running: Promise<void> | undefined;
  try {
    await expect(start()).rejects.toMatchObject({ code: "EADDRINUSE" });
    endpoint.close();
    await once(endpoint, "close");
    running = start();
    await vi.waitFor(() => expect(resident.snapshot()).toEqual(["muse"]), { timeout: 9000 });
    await expect(start()).rejects.toMatchObject({ code: "EADDRINUSE" });
  } finally {
    if (endpoint.listening) endpoint.close();
    controller.abort();
    await running;
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
  expect(resident.snapshot()).toEqual([]);
}, 15000);

it("starts both local processes, probes their protected ports and stops them", async () => {
  async function freePort() {
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as { port: number }).port;
    server.close();
    await once(server, "close");
    return port;
  }
  const binary = { path: resolve("tests/fixtures/gguf-server.mjs"), sha256: "0".repeat(64) };
  const config = {
    muse: { binary, weights: binary, draft: binary, dflash2: ["--dflash2", "{draft}"], prefix: "/inference" as const, port: await freePort() },
    "qwen4-35b-a3b": { binary, port: await freePort(), shards: [binary, binary] },
  };
  const children = [launch(config, "muse"), launch(config, "qwen4-35b-a3b")];
  try {
    await vi.waitFor(async () => expect(await Promise.all(children.map(b => b.ready()))).toEqual([true, true]), { timeout: 5000 });
  } finally { await Promise.all(children.map(b => b.stop())); }
  expect(await Promise.all(children.map(b => b.ready()))).toEqual([false, false]);
});

it("respects configured host concurrency across independent requests", async () => {
  const gate = new GgufAdmission(false, 1);
  const hold = Promise.withResolvers<void>();
  const start = vi.fn(async () => hold.promise);
  const signal = new AbortController().signal;
  const request = (owner: string) => gate.run(owner, "muse", signal, async () => 100, start);
  const first = request("a");
  const second = request("a");
  const other = request("b");
  const third = request("a");
  await new Promise(resolve => setImmediate(resolve));
  expect(start).toHaveBeenCalledTimes(1);
  hold.resolve();
  await Promise.all([first, second, third, other]);
  expect(start).toHaveBeenCalledTimes(4);
  expect(() => new GgufAdmission(false, 0)).toThrow("invalid_concurrency");
});

it("bounds 12 GPU and one CPU requests independently and limits pending jobs to 48", async () => {
  const gate = new GgufAdmission();
  const wait = Promise.withResolvers<void>();
  const signal = new AbortController().signal;
  const gpu = vi.fn(() => wait.promise);
  const cpu = vi.fn(() => wait.promise);
  const jobs = Array.from({ length: 46 }, () => gate.run("same", "muse", signal, async () => 100, gpu));
  jobs.push(...["x", "y"].map(owner => gate.run(owner, "qwen4-35b-a3b", signal, async () => 100, cpu)));
  await expect(gate.run("overflow", "muse", signal, async () => 1, gpu)).rejects.toThrow("busy");
  expect(gpu).toHaveBeenCalledTimes(12);
  expect(cpu).toHaveBeenCalledTimes(1);
  wait.resolve();
  await Promise.all(jobs);
  expect(gpu).toHaveBeenCalledTimes(46);
  expect(cpu).toHaveBeenCalledTimes(2);
});

it("admits short and medium Muse requests alongside a long request for the same owner", async () => {
  const gate = new GgufAdmission();
  const wait = Promise.withResolvers<void>();
  const signal = new AbortController().signal;
  const long = gate.run("a", "muse", signal, async () => 120000, () => wait.promise);
  const quick = vi.fn(async () => "ok");
  const short = gate.run("a", "muse", signal, async () => 1400, quick);
  await Promise.resolve();
  await Promise.resolve();
  expect(quick).toHaveBeenCalledOnce();
  expect(await short).toBe("ok");
  const started = vi.fn(() => wait.promise);
  const medium = gate.run("a", "muse", signal, async () => 30000, started);
  try {
    await expect(gate.run("a", "muse", signal, async () => 1400, quick)).resolves.toBe("ok");
    expect(started).toHaveBeenCalledOnce();
  } finally { wait.resolve(); }
  await Promise.all([long, medium]);
});

const conversationId = (label: string) => createHash("sha256").update(label).digest("hex");

it("fills four bulk and two short Muse slots, then reuses independent prefixes", async () => {
  const gate = new GgufAdmission(true);
  const signal = new AbortController().signal;
  const hold = Promise.withResolvers<void>();
  const starts: number[] = [];
  const run = (i: number, tokens: number, owner = "a") => gate.run(owner, "muse", signal, async () => tokens,
    async (slot, reuse) => {
      starts.push(i);
      await hold.promise;
      return { slot, reuse };
    }, conversationId(String(i)));
  const jobs = [84000, 84000, 84000, 30000, 1, 16384].map((tokens, i) => run(i, tokens));
  try {
    await vi.waitFor(() => expect(starts).toHaveLength(6));
    await expect(run(6, 1)).rejects.toThrow("busy");
    await expect(gate.run("a", "muse", signal, async () => 1, async () => true)).resolves.toBe(true);
  } finally { hold.resolve(); }
  const results = await Promise.all(jobs);
  expect(new Set(results.slice(0, 6).map(t => t.slot)).size).toBe(6);
  expect(results.every(t => !t.reuse)).toBe(true);
  for (let i = 0; i < 6; i++) expect(await run(i, 100)).toEqual({ slot: results[i]!.slot, reuse: true });
});

it("fills all twelve short Muse slots across owners with at most six each", async () => {
  const gate = new GgufAdmission(true);
  const signal = new AbortController().signal;
  const hold = Promise.withResolvers<void>();
  const slots = new Set<number>();
  const run = (owner: string, i: number) => gate.run(owner, "muse", signal, async () => 100,
    async slot => { slots.add(slot); await hold.promise; }, conversationId(String(i)));
  const jobs = Array.from({ length: 6 }, (_, i) => run("a", i));
  try {
    await expect(run("a", 6)).rejects.toThrow("busy");
    jobs.push(...Array.from({ length: 6 }, (_, i) => run("b", i)));
    await vi.waitFor(() => expect(slots.size).toBe(12));
  } finally { hold.resolve(); }
  await Promise.all(jobs);
});

it("fills multiple freed places after exclusive work and limits medium plus large across owners", async () => {
  const gate = new GgufAdmission(true);
  const signal = new AbortController().signal;
  const first = Promise.withResolvers<void>(), hold = Promise.withResolvers<void>();
  const blocker = gate.run("other", "muse", signal, async () => 524288, () => first.promise);
  const starts: number[] = [];
  const jobs = [84000, 84000, 84000, 84000, 20000].map((tokens, i) =>
    gate.run(String(i), "muse", signal, async () => tokens, async () => {
      starts.push(i);
      await hold.promise;
    }, conversationId("same")));
  try {
    await new Promise(resolve => setImmediate(resolve));
    expect(starts).toEqual([]);
    first.resolve();
    await blocker;
    await vi.waitFor(() => expect(starts).toHaveLength(4));
    expect(starts[0]).toBe(4);
  } finally { first.resolve(); hold.resolve(); }
  await Promise.all(jobs);
});

it.each([true, false])("mixes independent ordinary and identified Muse requests (ordinary first: %s)", async ordinaryFirst => {
  const gate = new GgufAdmission();
  const signal = new AbortController().signal;
  const hold = Promise.withResolvers<void>();
  const slots = new Set<number>();
  const ids = [conversationId("a"), conversationId("b"), undefined, "invalid"];
  const jobs = (ordinaryFirst ? ids.reverse() : ids).map(id =>
    gate.run("a", "muse", signal, async () => 5, async slot => {
      slots.add(slot);
      await hold.promise;
    }, id));
  try {
    await new Promise(resolve => setImmediate(resolve));
    expect(slots.size).toBe(4);
  } finally { hold.resolve(); }
  await Promise.all(jobs);
});

it("preserves Qwen's mixed owner limit and serialization", async () => {
  const gate = new GgufAdmission();
  const signal = new AbortController().signal;
  const hold = Promise.withResolvers<void>();
  const start = vi.fn(async () => hold.promise);
  const cpu = gate.run("a", "qwen4-35b-a3b", signal, async () => 5, start);
  const gpu = gate.run("a", "muse", signal, async () => 5, start);
  try {
    await expect(gate.run("a", "muse", signal, async () => 5, start)).rejects.toThrow("busy");
    expect(start).toHaveBeenCalledOnce();
  } finally { hold.resolve(); }
  await Promise.all([cpu, gpu]);
  expect(start).toHaveBeenCalledTimes(2);
});

it.each([[84000, 1400], [1400, 84000], [84000, 84000]])(
  "serializes the same Muse conversation across %i and %i tokens", async (before, after) => {
    const gate = new GgufAdmission();
    const signal = new AbortController().signal;
    const hold = Promise.withResolvers<void>();
    const first = gate.run("a", "muse", signal, async () => before, async slot => {
      await hold.promise;
      return slot;
    }, conversationId("thread"));
    const start = vi.fn(async (slot: number, reuse: boolean) => ({ slot, reuse }));
    const second = gate.run("a", "muse", signal, async () => after, start, conversationId("thread"));
    await gate.run("observer", "muse", signal, async () => 1, async () => true);
    expect(start).not.toHaveBeenCalled();
    hold.resolve();
    expect(await second).toEqual({ slot: await first, reuse: true });
  });

it("keeps large unscoped and seller requests exclusive and admits two identified owners", async () => {
  const gate = new GgufAdmission();
  const signal = new AbortController().signal;
  const hold = Promise.withResolvers<void>();
  const starts: string[] = [];
  const run = (owner: string, thread?: string, sale = false) =>
    gate.run(owner, "muse", signal, async () => 84000, async () => {
      starts.push(owner);
      await hold.promise;
    }, thread && conversationId(thread), sale);
  const jobs = [run("a", "same"), run("anonymous"), run("sale", "ignored", true), run("b", "same")];
  await gate.run("observer", "muse", signal, async () => 1, async () => true);
  expect(starts).toEqual(["a", "b"]);
  hold.resolve();
  await Promise.all(jobs);
  expect(starts).toEqual(["a", "b", "sale", "anonymous"]);
});

it("bounds conversation affinity and discards expired, failed or aborted entries", async () => {
  const gate = new GgufAdmission();
  const request = (scope: string, model: "muse" | "qwen4-35b-a3b" = "muse") =>
    gate.run("a", model, new AbortController().signal, async () => 21000, async (_, reuse) => reuse, conversationId(scope));
  const now = vi.spyOn(Date, "now").mockReturnValue(10000);
  try {
    expect(await request("a")).toBe(false);
    expect(await request("a")).toBe(true);
    expect(await request("a", "qwen4-35b-a3b")).toBe(false);
    now.mockReturnValue(610000);
    expect(await request("a")).toBe(false);
    await expect(gate.run("a", "muse", new AbortController().signal, async () => 1,
      async () => { throw Error("offline"); }, conversationId("a"))).rejects.toThrow("offline");
    expect(await request("a")).toBe(false);
    const abort = new AbortController();
    await gate.run("a", "muse", abort.signal, async () => 1, async () => abort.abort(), conversationId("a"));
    expect(await request("a")).toBe(false);
    now.mockReturnValue(610001);
    for (let i = 0; i < 12; i++) expect(await request(String(i))).toBe(false);
    expect(await request("a")).toBe(false);
  } finally { now.mockRestore(); }
});

it("bounds continuous prefill without reducing the visual pool or the physical batch", () => {
  const binary = { path: process.execPath, sha256: "0".repeat(64) };
  for (const [flag, size, expected] of [["-b", "2048", "1024"], ["--batch-size", "512", "512"]] as const) {
    const muse = { binary, weights: binary, draft: binary, projector: binary, prefix: "" as const,
      dflash2: ["--dflash2", "{draft}", flag, size, "-ub", "256"], port: 2001 };
    const args = launchArgs({ muse }, "muse");
    expect(args[args.indexOf(flag) + 1]).toBe(expected);
    expect(args).toEqual(expect.arrayContaining(["--cont-batching", "256", "524288", "12"]));
    expect(muse.dflash2).toContain(size);
  }
});

it("reserves an interactive slot under bulk load and serves a fresh owner first", async () => {
  const gate = new GgufAdmission(true);
  const signal = new AbortController().signal;
  const hold = Promise.withResolvers<void>();
  const first = Promise.withResolvers<void>();
  const order: string[] = [];
  const run = (owner: string, tokens: number, wait = hold) =>
    gate.run(owner, "muse", signal, async () => tokens, async () => {
      order.push(owner);
      await wait.promise;
    });
  const bulk = Array.from({ length: 12 }, (_, i) => run(String(i), 20000));
  const short = run("chat", 1200, first);
  await vi.waitFor(() => expect(order).toHaveLength(12));
  expect(order.at(-1)).toBe("chat");
  const again = run("chat", 1200);
  const fresh = run("other", 1200);
  first.resolve();
  await short;
  await vi.waitFor(() => expect(order[12]).toBe("other"));
  hold.resolve();
  await Promise.all([...bulk, again, fresh]);
});

it("backfills beside a blocked aged document without delaying its admission", async () => {
  vi.useFakeTimers();
  try {
    const gate = new GgufAdmission(true);
    const signal = new AbortController().signal;
    const hold = Promise.withResolvers<void>();
    const first = gate.run("a", "muse", signal, async () => 400000, () => hold.promise);
    const second = vi.fn(async () => 1);
    const doc = gate.run("b", "muse", signal, async () => 490000, second);
    await vi.advanceTimersByTimeAsync(41000);
    await expect(gate.run("c", "muse", signal, async () => 1200, async () => 2)).resolves.toBe(2);
    expect(second).not.toHaveBeenCalled();
    hold.resolve();
    await Promise.all([first, doc]);
    expect(second).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it("protects aged Muse admission even when the smaller of two documents finishes first", async () => {
  vi.useFakeTimers();
  const big = Promise.withResolvers<void>(), little = Promise.withResolvers<void>();
  try {
    const gate = new GgufAdmission(true);
    const signal = new AbortController().signal;
    const order: string[] = [];
    const run = (owner: string, tokens: number, wait?: Promise<void>) =>
      gate.run(owner, "muse", signal, async () => tokens, async () => {
        order.push(owner);
        await wait;
      }, conversationId("thread"));
    const jobs = [run("big", 320000, big.promise), run("little", 84000, little.promise), run("aged", 200000)];
    await vi.advanceTimersByTimeAsync(40000);
    // Only 4,288 tokens will remain beside big and aged.
    const short = run("short", 5000);
    await run("tiny", 1000);
    expect(order).toEqual(["big", "little", "tiny"]);
    little.resolve();
    await jobs[1];
    await short;
    expect(order).toEqual(["big", "little", "tiny", "aged", "short"]);
    big.resolve();
    await Promise.all(jobs);
  } finally {
    big.resolve();
    little.resolve();
    vi.useRealTimers();
  }
});

it("retains expensive prefixes under churn but expires them after ten minutes", async () => {
  vi.useFakeTimers();
  try {
    const gate = new GgufAdmission(true);
    const ask = (owner: string, tokens: number) => gate.run(owner, "muse", new AbortController().signal,
      async () => tokens, async (_, reuse) => reuse, conversationId("thread"));
    expect(await ask("long", 524288)).toBe(false);
    for (let i = 0; i < 12; i++) {
      vi.advanceTimersByTime(100);
      expect(await ask(String(i), 100)).toBe(false);
    }
    expect(await ask("long", 524288)).toBe(true);
    vi.advanceTimersByTime(600000);
    expect(await ask("long", 524288)).toBe(false);
  } finally { vi.useRealTimers(); }
});


it("releases the KV reserve after 40 seconds even when no other ticket changes", async () => {
  vi.useFakeTimers();
  try {
    const gate = new GgufAdmission(true);
    const signal = new AbortController().signal;
    const hold = Promise.withResolvers<void>();
    const first = gate.run("a", "muse", signal, async () => 500000, () => hold.promise);
    const medium = vi.fn(async () => 1);
    const second = gate.run("b", "muse", signal, async () => 24000, medium);
    await vi.advanceTimersByTimeAsync(39999);
    expect(medium).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(medium).toHaveBeenCalledOnce();
    hold.resolve();
    await Promise.all([first, second]);
  } finally { vi.useRealTimers(); }
});

it("shares all 12 slots with verified sales without starving personal work", async () => {
  const signal = new AbortController().signal;
  for (const aged of [false, true]) {
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    const gate = new GgufAdmission(true);
    const first = Promise.withResolvers<void>(), rest = Promise.withResolvers<void>();
    const order: string[] = [];
    const run = (label: string, sale: boolean, wait = rest) =>
      gate.run("shared", "muse", signal, async () => 1000, async () => {
        order.push(label);
        await wait.promise;
      }, undefined, sale);
    try {
      const jobs = [run("personal", false, first), ...Array.from({length: 11}, () => run("sale", true))];
      await vi.waitFor(() => expect(order).toHaveLength(12));
      const personal = run("waiting personal", false);
      const extra = run("extra personal", false);
      // Finish preflight before advancing the age of the waiting requests.
      await new Promise(resolve => setImmediate(resolve));
      if (aged) now.mockReturnValue(42000);
      const sale = run("waiting sale", true);
      await expect(run("overflow", true)).rejects.toThrow("busy");
      expect(order).toHaveLength(12);
      first.resolve();
      await jobs[0];
      await vi.waitFor(() => expect(order[12]).toBe(aged ? "waiting personal" : "waiting sale"));
      rest.resolve();
      await Promise.all([...jobs, personal, extra, sale]);
    } finally { first.resolve(); rest.resolve(); now.mockRestore(); }
  }
});

it("verifies and strips seller metadata before preflight and refuses forged or replayed requests", async () => {
  const { chat } = await import("../src/contracts/standalone-gguf.js");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const verifier = new MusePriority(publicKey);
  const make = (stamp = String(Date.now())) => {
    const uuid = randomUUID();
    const data = JSON.stringify(["muse-seller-v1", stamp, uuid, 128, null, [["user", "hello"]]]);
    const signature = sign(null, Buffer.from(data), privateKey).toString("base64url");
    return chat.parse({ model: "muse", stream: true, stream_options: { include_usage: true }, max_tokens: 128,
      messages: [{ role: "user", content: "hello", mycellios_muse_priority: [stamp, uuid, signature].join(".") }] });
  };
  const valid = make();
  const replay = structuredClone(valid);
  expect(verifier.consume({ ...make(), tools: [] })).toBeUndefined();
  expect(verifier.consume({ ...make(), max_tokens: 129 })).toBeUndefined();
  expect(verifier.consume(make(String(Date.now() - 62000)))).toBeUndefined();
  expect(new MusePriority().consume(make())).toBeUndefined();
  expect(verifier.consume(valid)).toBe(true);
  expect(valid.messages).toEqual([{ role: "user", content: "hello" }]);
  expect(verifier.consume(valid)).toBe(false);
  expect(verifier.consume(replay)).toBeUndefined();
});
