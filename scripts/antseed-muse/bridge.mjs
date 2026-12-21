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
  if (!fields(input, ["model", "messages", "max_tokens", "max_completion_tokens", "temperature",
      "stream", "stream_options", "n"]) ||
      input.model !== service || ![undefined, false, true].includes(input.stream) ||
      (input.n !== undefined && input.n !== 1) ||
      (input.stream_options !== undefined && (!input.stream ||
        !fields(input.stream_options, ["include_usage"]) ||
        typeof input.stream_options.include_usage !== "boolean")) ||
      (input.max_tokens !== undefined && input.max_completion_tokens !== undefined) ||
      !Array.isArray(input.messages) || !input.messages.length || input.messages.length > 32 ||
      !input.messages.every(m => fields(m, ["role", "content"]) &&
        ["system", "user", "assistant"].includes(m.role) && typeof m.content === "string") ||
      (input.temperature !== undefined && !(Number.isFinite(input.temperature) &&
        input.temperature >= 0 && input.temperature <= 2))) return;
  const { max_tokens: max = input.max_completion_tokens === undefined ? 1024 : input.max_completion_tokens } = input;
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
  // A short budget can be exhausted before the first visible token.
  const content = choice?.message?.content;
  const truncated = choice?.finish_reason === "length" && value.usage?.completion_tokens === max &&
    (content === null || content === "");
  const { prompt_tokens: input, completion_tokens: output } = value?.usage ?? {};
  if (value?.model !== model || value.choices?.length !== 1 ||
      !["stop", "length"].includes(choice?.finish_reason) ||
      choice.message?.role !== "assistant" || (!truncated && (typeof content !== "string" || !content)) ||
      choice.message.tool_calls || choice.message.function_call ||
      !Number.isSafeInteger(input) || input < 1 || input > 40960 ||
      !Number.isSafeInteger(output) || output < 1 || output > max) return;
  return { id: "chatcmpl-" + randomUUID(), object: "chat.completion",
    created: Math.floor(Date.now() / 1000), model: service,
    choices: [{ index: 0, finish_reason: choice.finish_reason,
      message: { role: "assistant", content: content ?? "" } }],
    usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output } };
}

// Keep one bounded purchase and emit only validated public fields.
function sendStream(res, result, includeUsage) {
  const { id, created, model, choices: [choice], usage } = result;
  const base = { id, created, model, object: "chat.completion.chunk" };
  const event = data => "data: " + JSON.stringify({ ...base, ...data }) + "\n\n";
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store",
    connection: "close" });
  res.write(event({ choices: [{ index: 0, delta: choice.message, finish_reason: null }] }));
  res.write(event({ choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason }] }));
  if (includeUsage) res.write(event({ choices: [], usage }));
  res.end("data: [DONE]\n\n");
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
    let input;
    try { input = await readJson(req.iterator({ destroyOnReturn: false }), maxBytes); }
    catch { console.warn("muse_invalid_json"); return send(400); }
    const body = requestBody(input);
    if (!body) {
      console.warn("muse_invalid_request", { stream: input?.stream === true,
        options: !!input?.stream_options, messages: Array.isArray(input?.messages),
        modelMatches: input?.model === service, overBudget: Number.isInteger(input?.max_tokens) && input.max_tokens > 2048,
        tools: !!input?.tools, format: !!input?.response_format, sampling: input?.top_p !== undefined });
      return send(400);
    }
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
      if (!result) return send(502);
      if (input.stream) return sendStream(res, result, input.stream_options?.include_usage === true);
      return send(200, result);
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
