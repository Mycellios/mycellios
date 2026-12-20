import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const service = "muse-glimmer-1.5";
const model = "mycellios/managed/vast/muse";
const maxBytes = 32 * 1024;
const fields = (value, names) => value && typeof value === "object" &&
  !Array.isArray(value) && Object.keys(value).every(key => names.includes(key));

function requestBody(input) {
  if (!fields(input, ["model", "messages", "max_tokens", "temperature", "stream"]) ||
      input.model !== service || ![undefined, false].includes(input.stream) ||
      !Array.isArray(input.messages) || !input.messages.length || input.messages.length > 32 ||
      !input.messages.every(m => fields(m, ["role", "content"]) &&
        ["system", "user", "assistant"].includes(m.role) && typeof m.content === "string") ||
      (input.temperature !== undefined && !(Number.isFinite(input.temperature) &&
        input.temperature >= 0 && input.temperature <= 2))) return;
  const max = input.max_tokens === undefined ? 1024 : input.max_tokens;
  if (!Number.isInteger(max) || max < 1 || max > 2048) return;
  return { model, messages: input.messages.map(({ role, content }) => ({ role, content })),
    max_tokens: max, temperature: input.temperature, stream: false };
}

async function readJson(stream, limit) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > limit) throw new Error("size");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function completion(value, max) {
  const choice = value?.choices?.[0];
  const { prompt_tokens: input, completion_tokens: output } = value?.usage ?? {};
  if (value?.model !== model || value.choices?.length !== 1 ||
      !["stop", "length"].includes(choice?.finish_reason) ||
      choice.message?.role !== "assistant" || typeof choice.message.content !== "string" ||
      !choice.message.content || choice.message.tool_calls || choice.message.function_call ||
      !Number.isSafeInteger(input) || input < 1 || input > 40960 ||
      !Number.isSafeInteger(output) || output < 1 || output > max) return;
  return { id: "chatcmpl-" + randomUUID(), object: "chat.completion",
    created: Math.floor(Date.now() / 1000), model: service,
    choices: [{ index: 0, finish_reason: choice.finish_reason,
      message: { role: "assistant", content: choice.message.content } }],
    usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output } };
}

export function bridge(sellerKey, accountKey, transport = fetch) {
  if (!/^[a-f0-9]{64}$/.test(sellerKey) || !/^[!-~]{24,512}$/.test(accountKey) ||
      sellerKey === accountKey) throw new Error("invalid bridge credentials");
  const expected = Buffer.from("Bearer " + sellerKey);
  let busy = false;
  const starts = [];
  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000,
    connectionsCheckingInterval: 1000, maxHeaderSize: 8192 }, async (req, res) => {
    const send = (status, data = { error: { code: "request_refused" } }) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store",
        connection: "close" }).end(JSON.stringify(data));
    };
    const auth = Buffer.from(req.headers.authorization ?? "");
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return send(401);
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return send(404);
    if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "") ||
        req.headers["content-encoding"]) return send(415);
    if (Number(req.headers["content-length"]) > maxBytes) return send(413);
    let body;
    try { body = requestBody(await readJson(req.iterator({ destroyOnReturn: false }), maxBytes)); }
    catch { return send(400); }
    if (!body) return send(400);
    const now = Date.now();
    while (starts.length && starts[0] <= now - 60000) starts.shift();
    if (busy || starts.length >= 6) return send(429);
    busy = true;
    starts.push(now);
    try {
      const response = await transport("https://www.mycellios.com/v1/chat/completions", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(120000),
        headers: { authorization: "Bearer " + accountKey, "content-type": "application/json",
          "idempotency-key": randomUUID(), "x-mycellios-funding": "contribution-credits",
          "x-mycellios-max-credit-microunits": "3000" },
        body: JSON.stringify(body),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        return send(response.status === 429 ? 429 : 502);
      }
      const result = completion(await readJson(response.body, 256 * 1024), body.max_tokens);
      return result ? send(200, result) : send(502);
    } catch { return send(502); }
    finally { busy = false; }
  });
  server.maxConnections = 16;
  server.setTimeout(130000);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const secret = name => readFileSync("/run/secrets/" + name, "utf8").trim();
  bridge(secret("seller"), secret("account")).listen(8080, "muse-ingress");
}
