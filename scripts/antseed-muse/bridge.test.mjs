import { generateKeyPairSync, verify } from "node:crypto";
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { bridge, usageAdmission } from "./bridge.mjs";
import config from "./provider.json" with { type: "json" };

const seller = "a".repeat(64), account = "b".repeat(64);
const model = "mycellios/managed/vast/muse";
const request = { model: "muse-glimmer-1.5", messages: [{ role: "user", content: "Hello" }], max_tokens: 8 };
const result = { model, mycellios: { private: true }, id: "internal",
  choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Hi", private: true } }],
  usage: { prompt_tokens: 12, completion_tokens: 2, private: true } };

async function setup(t, transport, decode, admission, monotonicNow, priorityKey) {
  const server = bridge(seller, account, transport, decode, admission, monotonicNow, priorityKey).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return (body = request, path = "/v1/chat/completions", key = seller, signal) =>
    fetch("http://127.0.0.1:" + server.address().port + path, {
      method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json",
        "x-mycellios-max-credit-microunits": "999999", "idempotency-key": "client" },
      body: JSON.stringify(body), signal,
    });
}

test("fixed managed destination, independent credentials, price and sanitized receipt", async t => {
  const provider = config["mycellios-muse"];
  assert.deepEqual(Object.keys(provider.services), [request.model]);
  assert.deepEqual(provider.services[request.model].pricing, provider.defaults);
  let call;
  const post = await setup(t, async (url, options) => {
    call = { url, ...options };
    return Response.json(result);
  });
  const response = await post();
  assert.equal(response.status, 200);
  assert.equal(call.url, "https://www.mycellios.com/v1/chat/completions");
  assert.equal(call.redirect, "error");
  assert.equal(call.headers.authorization, "Bearer " + account);
  assert.equal(call.headers["x-mycellios-max-credit-microunits"], "3000");
  assert.notEqual(call.headers["idempotency-key"], "client");
  assert.deepEqual(JSON.parse(call.body), { ...request, model, stream: false });
  const data = await response.json();
  assert.equal(data.choices[0].message.content, "Hi");
  assert.equal(data.model, request.model);
  assert.equal(data.usage.total_tokens, 14);
  assert.doesNotMatch(JSON.stringify(data), /private|internal|mycellios/);
});

test("only authenticated text chat can reach inference", async t => {
  let calls = 0;
  const post = await setup(t, () => { calls++; });
  assert.equal((await post(request, undefined, account)).status, 401);
  assert.equal((await post(request, "/v1/models")).status, 404);
  for (const change of [{ model: "qwen" }, { tools: [] }, { stream: "true" }, { max_tokens: 2049 },
    { messages: [{ role: "user", content: [] }] }, { messages: [{ role: "tool", content: "x" }] },
    { messages: [{ role: "user", content: "x", name: "extra" }] }, { temperature: 4 }]) {
    assert.equal((await post({ ...request, ...change })).status, 400);
  }
  assert.equal((await post({ ...request, extra: "a".repeat(33000) })).status, 413);
  assert.equal(calls, 0);
});

test("no retries or leaks on pending charges, unexpected output or upstream errors", async t => {
  const cases = [Response.json(result, { status: 202 }), Response.json({ ...result, model: "other" }),
    Response.json({ ...result, usage: { prompt_tokens: 1, completion_tokens: 9 } }),
    Response.json({ ...result, choices: [{ finish_reason: "stop", message: { ...result.choices[0].message, tool_calls: [] } }] }),
    new Response("internal", { status: 500 }), new Response("x".repeat(262145))];
  const post = await setup(t, async () => cases.shift());
  for (let i = 0; i < 6; i++) {
    const response = await post();
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: { code: "request_refused" } });
    assert.equal(cases.length, 5 - i);
  }
  assert.equal((await post()).status, 429);
});

test("no parallel purchases", async t => {
  const start = Promise.withResolvers(), finish = Promise.withResolvers();
  const post = await setup(t, async () => { start.resolve(); await finish.promise; return Response.json(result); });
  const first = post();
  await start.promise;
  try { assert.equal((await post()).status, 429); } finally { finish.resolve(); }
  assert.equal((await first).status, 200);
});

test("one-token completion preserves length and real usage, including buffered SSE", async t => {
  let calls = 0;
  const post = await setup(t, async (_, options) => {
    calls++;
    const body = JSON.parse(options.body);
    assert.deepEqual(body, { ...request, model, max_tokens: 1, stream: false });
    return Response.json({ ...result, choices: [{ finish_reason: "length",
      message: { role: "assistant", content: null, reasoning_content: "private" } }],
      usage: { prompt_tokens: 153, completion_tokens: 1 } });
  });
  const single = { ...request, max_tokens: 1 };
  const response = await post(single);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.choices[0].message.content, "");
  assert.equal(data.choices[0].finish_reason, "length");
  assert.equal(data.usage.total_tokens, 154);
  const stream = await post({ ...request, max_tokens: undefined, max_completion_tokens: 1,
    stream: true, stream_options: { include_usage: true } });
  assert.match(stream.headers.get("content-type"), /text\/event-stream/);
  const text = await stream.text();
  assert.doesNotMatch(text, /private|internal|mycellios/);
  const parts = text.trim().split("\n\n");
  assert.equal(parts.pop(), "data: [DONE]");
  const events = parts.map(line => JSON.parse(line.slice(6)));
  assert.equal(events[0].choices[0].delta.role, "assistant");
  assert.equal(events[1].choices[0].finish_reason, "length");
  assert.deepEqual(events[2].usage, data.usage);
  assert.equal(calls, 2);
});

test("reject ambiguous limits, invalid options and missing text on normal stop", async t => {
  let calls = 0;
  const post = await setup(t, async () => {
    calls++;
    return Response.json({ ...result, choices: [{ finish_reason: "stop",
      message: { role: "assistant", content: null } }] });
  });
  for (const change of [{ max_completion_tokens: 1 }, { max_tokens: undefined, max_completion_tokens: 2049 },
    { stream: true, stream_options: { include_usage: "true" } }, { stream_options: {} }]) {
    assert.equal((await post({ ...request, ...change })).status, 400);
  }
  assert.equal(calls, 0);
  assert.equal((await post()).status, 502);
});

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const image = url => ({ type: "image_url", image_url: { url, detail: "auto" } });
const file = data => ({ type: "file", file: { filename: "test.txt", file_data: data } });
const parts = (content, role = "user") => ({ ...request, messages: [{ role, content }] });

test("inline images and UTF-8 documents stay inside the managed user message", async t => {
  let body;
  const post = await setup(t, async (_, options) => {
    body = JSON.parse(options.body);
    return Response.json(result);
  });
  const text = { type: "text", text: "Read these" };
  const data = file("data:text/plain;base64,SGk=");
  assert.equal((await post(parts([text, image(png), data]))).status, 200);
  assert.deepEqual(body.messages[0].content.slice(0, 2), [text, image(png)]);
  assert.match(body.messages[0].content[2].text, /Hi/);
  assert.equal((await post(parts([data]))).status, 200);
  assert.match(body.messages[0].content, /Hi/);
  assert.equal((await post(parts(Array(4).fill(image(png))))).status, 200);
  assert.deepEqual(config["mycellios-muse"].services[request.model].capabilities.inputs, ["text", "image", "pdf", "audio", "video"]);
});

test("reject external, malformed, oversized or misplaced attachments before purchase", async t => {
  const post = await setup(t, () => assert.fail("unexpected purchase"));
  for (const body of [parts([image("https://example.org/photo.png")]), parts([image("file:///etc/passwd")]),
    parts([image(png + "!")]), parts([image(png.replace("png", "jpeg"))]),
    parts([file("data:text/plain;base64,/w==")]), parts([file("data:application/pdf;base64,SGk=")]),
    parts([image(png)], "system"), parts(Array(5).fill(image(png))),
    parts([{ type: "text", text: "x".repeat(33000) }])]) {
    assert.ok([400, 413].includes((await post(body)).status));
  }
  assert.equal((await post(parts([image("x".repeat(4194304))]))).status, 413);
});

test("inline media is converted once before a bounded purchase", async t => {
  const kinds = [];
  const post = await setup(t, async (_, options) => {
    const body = JSON.parse(options.body);
    assert.match(body.messages[0].content, /transcript/);
    assert.doesNotMatch(options.body, /SGk=/);
    return Response.json(result);
  }, async ({ kind, bytes }) => {
    assert.equal(bytes.toString(), "Hi");
    kinds.push(kind);
    return { text: "hello", images: [] };
  });
  for (const part of [file("data:application/pdf;base64,SGk="),
    { type: "video_url", video_url: { url: "data:video/mp4;base64,SGk=" } },
    { type: "input_audio", input_audio: { data: "SGk=", format: "wav" } }]) {
    assert.equal((await post(parts([part]))).status, 200);
  }
  assert.deepEqual(kinds, ["pdf", "mp4", "wav"]);
});

test("invalid and external media never reach the model", async t => {
  const media = file("data:application/pdf;base64,SGk=");
  let conversions = 0;
  const post = await setup(t, () => assert.fail("unexpected purchase"), async () => {
    conversions++;
    return { images: ["not an image"], text: "" };
  });
  for (const body of [parts([media, media]), parts([media], "system"),
    parts([{ type: "video_url", video_url: { url: "https://example.com/a.mp4" } }]),
    parts([file("data:audio/wav;base64,not!valid")]), parts([media])]) {
    assert.equal((await post(body)).status, 400);
  }
  assert.equal(conversions, 1);
});

test("offline Muse fails AntSeed health checks without retrying or disclosing upstream errors", async t => {
  const cases = [
    [Response.json({ error: { code: "managed_model_unavailable", message: "private" } }, { status: 400 }), 503],
    [Response.json({ error: { code: "managed_request_refused", message: "private" } }, { status: 400 }), 503],
    [Response.json({ error: { code: "managed_request_invalid" } }, { status: 400 }), 400],
    [new Response("not JSON", { status: 400 }), 400],
    [new Response("x".repeat(8193), { status: 400 }), 400],
    [Response.json(result), 200],
  ];
  let calls = 0;
  const post = await setup(t, async () => cases[calls++][0]);
  for (const [i, [, status]] of cases.entries()) {
    const response = await post();
    assert.equal(response.status, status);
    assert.equal(calls, i + 1);
    if (status !== 200) assert.deepEqual(await response.json(), { error: { code: "request_refused" } });
  }
});

test("admission runs after validation and allows only one purchase when capacity clears", async t => {
  const started = Promise.withResolvers(), available = Promise.withResolvers();
  t.after(() => available.resolve(true));
  const calls = [];
  const post = await setup(t, async () => {
    calls.push("purchase");
    return Response.json(result);
  }, null, async () => {
    calls.push("admission");
    started.resolve();
    return available.promise;
  });
  assert.equal((await post({ ...request, max_tokens: 2049 })).status, 400);
  assert.deepEqual(calls, []);
  const first = post();
  const atAdmission = await Promise.race([started.promise.then(() => true), first.then(() => false)]);
  assert.equal(atAdmission, true);
  assert.deepEqual(calls, ["admission"]);
  assert.equal((await post()).status, 429);
  available.resolve(true);
  assert.equal((await first).status, 200);
  assert.deepEqual(calls, ["admission", "purchase"]);
});

test("full admission returns 503 without purchasing", async t => {
  let purchases = 0;
  const post = await setup(t, async () => {
    purchases++;
    return Response.json(result);
  }, null, async () => false);
  assert.equal((await post()).status, 503);
  assert.equal(purchases, 0);
});

const usageRow = (changes = {}) => ({
  status: "pending", model, created_at: new Date(Date.now() - 1000).toISOString(), ...changes,
});

test("media conversion and admission share a 50-second budget before purchase", async t => {
  let elapsed = 0;
  let admissionTime = 38000;
  const calls = [];
  const transport = async (_, options) => {
    calls.push(options.method);
    if (options.method === "GET") {
      elapsed += admissionTime;
      return Response.json({ data: [] });
    }
    return Response.json(result);
  };
  const post = await setup(t, transport, async () => {
    elapsed += 48000;
    return { text: "hello", images: [] };
  }, usageAdmission(account, transport), () => elapsed);
  const body = parts([file("data:application/pdf;base64,SGk=")]);

  assert.equal((await post(body)).status, 503);
  assert.deepEqual(calls, ["GET"]);

  admissionTime = 1000;
  assert.equal((await post(body)).status, 200);
  assert.deepEqual(calls, ["GET", "GET", "POST"]);
});

test("the remaining request budget aborts an in-flight admission check", async t => {
  let elapsed = 0;
  const calls = [];
  const transport = async (_, options) => {
    calls.push(options.method);
    if (options.method === "POST") return Response.json(result);
    await once(options.signal, "abort");
    options.signal.throwIfAborted();
  };
  const post = await setup(t, transport, async () => {
    elapsed += 49980;
    return { text: "hello", images: [] };
  }, usageAdmission(account, transport), () => elapsed);

  assert.equal((await post(parts([file("data:application/pdf;base64,SGk=")]))).status, 503);
  assert.deepEqual(calls, ["GET"]);
});

test("usage check polls until a recent Muse slot opens, then issues one purchase", async t => {
  const calls = [];
  const transport = async (url, options) => {
    calls.push(options.method);
    if (options.method === "POST") return Response.json(result);
    assert.equal(url, "https://www.mycellios.com/v1/account/usage?limit=100");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.authorization, "Bearer " + account);
    const other = calls.length === 1 ? usageRow() : usageRow({ status: "completed" });
    return Response.json({ data: [
      usageRow({ created_at: new Date(Date.now() - 155000).toISOString() }), other, usageRow({ model: "other" }),
      usageRow({ created_at: new Date(Date.now() - 301000).toISOString() }),
    ] });
  };
  const post = await setup(t, transport, null, usageAdmission(account, transport, { pollMs: 1 }));
  assert.equal((await post()).status, 200);
  assert.deepEqual(calls, ["GET", "GET", "POST"]);
});

test("persistently full usage reaches the deadline without a purchase", async t => {
  const calls = [];
  const transport = async (_, options) => {
    calls.push(options.method);
    return Response.json({ data: [usageRow(), usageRow()] });
  };
  const post = await setup(t, transport, null, usageAdmission(account, transport, { waitMs: 50, pollMs: 1 }));
  assert.equal((await post()).status, 503);
  assert.ok(calls.length > 1);
  assert.ok(calls.every(method => method === "GET"));
});

test("unavailable, oversized or invalid history permits one purchase and no paid retries", async t => {
  const histories = [
    () => { throw new Error("private"); },
    () => new Response(null, { status: 401 }),
    () => new Response("x".repeat(256 * 1024 + 1)),
    () => Response.json({ data: [usageRow(), usageRow(), usageRow({ created_at: "invalid" })] }),
  ];
  const calls = [];
  const transport = async (_, options) => {
    calls.push(options.method);
    if (options.method === "GET") return histories.shift()();
    return Response.json({ error: { code: "managed_request_refused" } }, { status: 400 });
  };
  const post = await setup(t, transport, null, usageAdmission(account, transport));
  for (let i = 0; i < 4; i++) assert.equal((await post()).status, 503);
  assert.deepEqual(calls, Array.from({ length: 4 }, () => ["GET", "POST"]).flat());
});

test("disconnect aborts an in-flight history check without a purchase", { timeout: 2000 }, async t => {
  const started = Promise.withResolvers(), aborted = Promise.withResolvers();
  const client = new AbortController();
  const calls = [];
  const transport = async (_, options) => {
    calls.push(options.method);
    if (options.method === "POST") return Response.json(result);
    started.resolve();
    await once(options.signal, "abort");
    aborted.resolve();
    options.signal.throwIfAborted();
  };
  const post = await setup(t, transport, null, usageAdmission(account, transport));
  const response = post(request, undefined, seller, client.signal);
  assert.equal(await Promise.race([started.promise.then(() => true), response.then(() => false)]), true);
  client.abort();
  await assert.rejects(response, { name: "AbortError" });
  await aborted.promise;
  assert.deepEqual(calls, ["GET"]);
});

const { publicKey, privateKey } = generateKeyPairSync("ed25519");

test("signed Muse admits twelve simultaneous calls, then enforces the rolling start limit", async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const nonces = new Set();
  let now = 0;
  const post = await setup(t, async (_, options) => {
    assert.equal(options.method, "POST");
    assert.equal(options.headers["x-mycellios-max-credit-microunits"], "3000");
    const body = JSON.parse(options.body);
    const [time, nonce, signature] = body.messages[0].mycellios_muse_priority.split(".");
    const bytes = Buffer.from(JSON.stringify(["muse-seller-v1", time, nonce, 8, null, [["user", "Hello"]]]));
    assert.ok(verify(null, bytes, publicKey, Buffer.from(signature, "base64url")));
    nonces.add(nonce);
    if (nonces.size === 12) entered.resolve();
    await release.promise;
    return Response.json(result);
  }, null, undefined, () => now, privateKey);
  const requests = Array.from({ length: 12 }, () => post());
  try {
    assert.equal(await Promise.race([entered.promise.then(() => "ready"), ...requests.map(p => p.then(r => r.status))]), "ready");
    assert.equal((await post()).status, 429);
  } finally { release.resolve(); }
  assert.ok((await Promise.all(requests)).every(r => r.status === 200));
  assert.equal((await post()).status, 429);
  assert.equal(nonces.size, 12);
  now = 60000;
  assert.equal((await post()).status, 200);
  assert.equal(nonces.size, 13);
});

test("signed Muse authenticates normalized image content and rejects buyer priority", async t => {
  let calls = 0;
  const post = await setup(t, async (_, options) => {
    calls++;
    const body = JSON.parse(options.body);
    const [time, nonce, signature] = body.messages[0].mycellios_muse_priority.split(".");
    const bytes = Buffer.from(JSON.stringify(["muse-seller-v1", time, nonce, 8, 0,
      [["user", [["text", "Hi"], ["image_url", png, "low"]]]]]));
    assert.ok(verify(null, bytes, publicKey, Buffer.from(signature, "base64url")));
    return Response.json(result);
  }, null, undefined, undefined, privateKey);
  assert.equal((await post({ ...request, messages: [{ ...request.messages[0], mycellios_muse_priority: "fake" }] })).status, 400);
  const image = { type: "image_url", image_url: { url: png, detail: "low" } };
  assert.equal((await post({ ...parts([{ type: "text", text: "Hi" }, image]), temperature: 0 })).status, 200);
  assert.equal(calls, 1);
});

test("signed Muse keeps a single media lane while admitting text", async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const post = await setup(t, async () => Response.json(result), async () => {
    entered.resolve();
    await release.promise;
    return { text: "test", images: [] };
  }, undefined, undefined, privateKey);
  const pdf = parts([file("data:application/pdf;base64,SGk=")]);
  const first = post(pdf);
  try {
    await entered.promise;
    assert.equal((await post()).status, 200);
    assert.equal((await post(pdf)).status, 429);
    assert.equal((await post(parts([file("data:text/plain;base64," + "YWFh".repeat(9000))]))).status, 429);
  } finally { release.resolve(); }
  assert.equal((await first).status, 200);
});
