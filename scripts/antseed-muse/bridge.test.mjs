import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { bridge } from "./bridge.mjs";
import config from "./provider.json" with { type: "json" };

const seller = "a".repeat(64), account = "b".repeat(64);
const model = "mycellios/managed/vast/muse";
const request = { model: "muse-glimmer-1.5", messages: [{ role: "user", content: "Hello" }], max_tokens: 8 };
const result = { model, mycellios: { private: true }, id: "internal",
  choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Hi", private: true } }],
  usage: { prompt_tokens: 12, completion_tokens: 2, private: true } };

async function setup(t, transport) {
  const server = bridge(seller, account, transport).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return (body = request, path = "/v1/chat/completions", key = seller) =>
    fetch("http://127.0.0.1:" + server.address().port + path, {
      method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json",
        "x-mycellios-max-credit-microunits": "999999", "idempotency-key": "client" },
      body: JSON.stringify(body),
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
