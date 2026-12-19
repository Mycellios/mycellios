import { createServer, type RequestListener, type ServerResponse } from "node:http";
import { once } from "node:events";
import { afterEach, expect, it } from "vitest";
import { LocalMagnitude } from "../src/adapters/magnitude-local.js";
import { sha256Text } from "../src/core/json.js";
import { localBaseline, magnitudeReference, measureLocal } from "../src/benchlab/magnitude-benchmark.js";
import { workerConfigSchema } from "../src/contracts/schemas.js";

const close: (() => void)[] = [];
afterEach(() => { for (const stop of close.splice(0)) stop(); });

async function listen(handler: RequestListener) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  close.push(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing port");
  return address.port;
}

const health = JSON.stringify({ service: "magnitude-acn" });
const model = "sample/local:Q4";
const job = { jobId: "private-id", request: {
  model, messages: [{ role: "user" as const, content: "Hola" }], session_id: "private-session",
} };
const signal = new AbortController().signal;
const data = (value: object) => "data: " + JSON.stringify({ model, ...value }) + "\r\n\r\n";
const piece = (content: string) => data({ choices: [{ index: 0, delta: { content } }] });
const finish = data({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
const usage = data({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } });
const end = "data: [DONE]\n\n";

async function service(generate: (res: ServerResponse, body: unknown) => void) {
  const port = await listen(async (req, res) => {
    if (req.url === "/health") return res.end(health);
    if (req.url === "/inference/v1/models") return res.end(JSON.stringify({ data: [{ id: model }] }));
    if (req.method !== "POST" || req.url !== "/inference/v1/chat/completions") return res.writeHead(404).end();
    let body = "";
    for await (const part of req) body += part;
    res.setHeader("content-type", "text/event-stream; charset=utf-8");
    generate(res, JSON.parse(body));
  });
  return new LocalMagnitude(port);
}

async function collect(adapter: LocalMagnitude, request = job, abort = signal) {
  const chunks = [];
  for await (const chunk of adapter.generate(request, abort)) chunks.push(chunk);
  return chunks;
}

it("checks exact local availability, sends only chat fields and streams visible text and real usage", async () => {
  const sent: unknown[] = [];
  const adapter = await service((res, body) => {
    sent.push(body);
    res.write(data({ choices: [{ index: 0, delta: { reasoning_content: "private" } }] }));
    const first = Buffer.from(piece("sí"));
    const split = first.indexOf("í") + 1;
    res.write(first.subarray(0, split));
    res.write(first.subarray(split, -1));
    res.end("\n" + piece("!") + finish + usage + end);
  });
  expect(await adapter.models()).toEqual([model]);
  await expect(collect(adapter, { ...job, request: { ...job.request, model: "sample" } }))
    .rejects.toMatchObject({ code: "magnitude_model_unavailable" });
  expect(await collect(adapter)).toEqual([
    { index: 0, text: "sí" }, { index: 1, text: "!" },
    { index: 2, text: "", metrics: { inputTokens: 5, outputTokens: 2 } },
  ]);
  expect(sent).toEqual([{
    model, messages: job.request.messages, stream: true, max_tokens: 256, temperature: 0, top_p: 1,
    stream_options: { include_usage: true },
  }]);
});

it("creates a fixed reference from visible text and observed usage only", async () => {
  const adapter = await service(res => res.end(piece("hello") + finish + usage + end));
  expect(await magnitudeReference(adapter, model, signal)).toEqual({ answerDigest: sha256Text("hello"), outputTokens: 2 });
  const incomplete = await service(res => res.end(piece("hello") + finish + end));
  await expect(magnitudeReference(incomplete, model, signal)).rejects.toThrow("incomplete_measurement");
});

it("has no standalone worker configuration, rejects leases and accepts only a TCP port", async () => {
  expect(workerConfigSchema.shape.adapter.safeParse({ kind: "magnitude", model }).success).toBe(false);
  for (const port of [0, -1, 1.5, NaN, 65536]) expect(() => new LocalMagnitude(port)).toThrow();
  const gen = new LocalMagnitude().generate({ ...job, lease: { id: "lease", deadline: 1 } }, signal);
  await expect(gen[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: "magnitude_local_only" });
});

it("never follows redirects, echoes diagnostics or retries inference", async () => {
  let requests = 0;
  const adapter = await service(res => {
    requests++;
    res.writeHead(307, { location: "/inference/v1/chat/completions" }).end("private");
  });
  await expect(collect(adapter)).rejects.toMatchObject({ message: "magnitude_http_error" });
  expect(requests).toBe(1);
});

it.each([
  [piece("a").replace(model, "other"), "model_mismatch"],
  [piece("a") + finish, "truncated_stream"],
  [piece("a") + end, "truncated_stream"],
  [finish + usage + end, "empty_output"],
  [piece("a") + finish + piece("b") + end, "invalid_stream"],
  [piece("a") + finish + usage + usage + end, "invalid_stream"],
  [data({ error: { message: "private" }, choices: [] }) + end, "invalid_stream"],
  ["data: {private\n\n", "invalid_stream"],
  [piece("a") + finish + usage.replace('"completion_tokens":2', '"completion_tokens":-2') + end, "invalid_stream"],
])("rejects malformed streams %#", async (body, code) => {
  const adapter = await service(res => res.end(body));
  await expect(collect(adapter)).rejects.toMatchObject({ message: "magnitude_" + code });
});

it("checks the service before sending text to a local port", async () => {
  const paths: string[] = [];
  const port = await listen((req, res) => {
    paths.push(req.url!);
    res.end(JSON.stringify({ status: "ready" }));
  });
  await expect(collect(new LocalMagnitude(port))).rejects.toMatchObject({ code: "magnitude_unexpected_service" });
  expect(paths).toEqual(["/health"]);
});

it("bounds the catalog and the event buffer", async () => {
  const large = "x".repeat(1024 * 1024 + 1);
  const adapter = new LocalMagnitude(await listen((req, res) => res.end(req.url === "/health" ? health : large)));
  await expect(adapter.models()).rejects.toMatchObject({ code: "magnitude_response_too_large" });
  await expect(collect(await service(res => res.end(large)))).rejects.toMatchObject({ code: "stream_buffer_limit" });
});

it("cancels a live stream after the first chunk", async () => {
  const controller = new AbortController();
  const adapter = await service(res => res.write(piece("partial")));
  const stream = adapter.generate(job, controller.signal)[Symbol.asyncIterator]();
  expect((await stream.next()).value).toMatchObject({ text: "partial" });
  controller.abort();
  await expect(stream.next()).rejects.toMatchObject({ code: "magnitude_aborted" });
});

it("never estimates token counts from chunks when usage is absent", async () => {
  const adapter = await service(res => res.end(piece("text") + finish + end));
  expect(await collect(adapter)).toEqual([{ index: 0, text: "text" }]);
  await expect(measureLocal(adapter, model, 64, signal)).rejects.toThrow("incomplete_measurement");
});

it("uses the same four prompts on both engines and excludes the first run from the median", async () => {
  const prompts: unknown[] = [];
  const magnitude = await service((res, body) => {
    prompts.push(body);
    res.end(piece("text") + finish + usage + end);
  });
  const baseline = await localBaseline(await listen(async (req, res) => {
    if (req.url === "/health") return res.end(JSON.stringify({
      model: "native", status: "ready", artifact_identity: "digest", pipeline_snapshot_identity: "42",
      stages: 1, boundaries: [0, 28],
    }));
    let body = "";
    for await (const part of req) body += part;
    prompts.push(JSON.parse(body));
    res.end(piece("text") + finish + usage + end);
  }), signal);
  for (const [adapter, id] of [[magnitude, model], [baseline.adapter, baseline.model]] as const) {
    const result = await measureLocal(adapter, id, 64, signal);
    expect(result.firstRequest.outputTokens).toBe(2);
    expect(result.samples).toHaveLength(3);
    const rates = result.samples.map(s => s.endToEndTokensPerSecond);
    expect(result.medianEndToEndTokensPerSecond).toBe(rates.sort((a, b) => a - b)[1]);
    expect(JSON.stringify(result)).not.toContain("Trial");
  }
  const messages = prompts.map(p => (p as { messages: unknown }).messages);
  expect(messages.slice(0, 4)).toEqual(messages.slice(4));
});
