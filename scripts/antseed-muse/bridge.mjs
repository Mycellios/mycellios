import { createPrivateKey, randomUUID, sign, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const service = "muse-glimmer-1.5";
const model = "mycellios/managed/vast/muse";
const maxText = 32 * 1024;
const maxBytes = 4 * 1024 * 1024 - 8192;
const socketTimeoutMs = 180000;
const purchaseTimeoutMs = 120000;
// Leave ten seconds to deliver the response after a full purchase timeout.
const prePurchaseTimeoutMs = socketTimeoutMs - purchaseTimeoutMs - 10000;
const fields = (value, names) => value && typeof value === "object" &&
  !Array.isArray(value) && Object.keys(value).every(key => names.includes(key));

// Inline bytes only. Never let the inference host resolve an attachment URL.
function validImage(url) {
  const kind = url.startsWith("data:image/png;base64,") ? "png"
    : url.startsWith("data:image/jpeg;base64,") ? "jpeg" : undefined;
  if (!kind || url.length > 4 * 1024 * 1024) return false;
  const raw = url.slice(url.indexOf(",") + 1);
  const bytes = Buffer.from(raw, "base64");
  if (bytes.length < 24 || bytes.toString("base64") !== raw) return false;
  const fits = (w, h) => w > 0 && h > 0 && w <= 4096 && h <= 4096 && w * h <= 9_000_000;
  if (kind === "png") return bytes.subarray(0, 16).toString("hex") === "89504e470d0a1a0a0000000d49484452"
    && fits(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  if (bytes.readUInt16BE(0) !== 0xffd8) return false;
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return false;
    const marker = bytes[at + 1];
    const size = bytes.readUInt16BE(at + 2);
    if (size < 2 || at + size + 2 > bytes.length || marker === 0xda || marker === 0xd9) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) return size >= 8 && fits(bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5));
    at += size + 2;
  }
  return false;
}

function documentText(file) {
  if (!fields(file, ["file_data", "filename"]) ||
      typeof file.file_data !== "string" || file.file_data.length > 45000 ||
      (file.filename !== undefined && (typeof file.filename !== "string" ||
        !/^[^/\\\x00-\x1f]{1,128}$/u.test(file.filename)))) return;
  const match = /^data:(?:text\/(?:plain|markdown|csv|tab-separated-values)|application\/json);base64,([a-zA-Z0-9+/=]+)$/.exec(file.file_data);
  if (!match) return;
  const bytes = Buffer.from(match[1], "base64");
  if (!bytes.length || bytes.includes(0) || bytes.toString("base64") !== match[1]) return;
  try {
    return "\n" + JSON.stringify({ document: file.filename ?? "attachment",
      text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) }) + "\n";
  } catch { return; }
}

function mediaPart(part) {
  let url;
  if (part?.type === "file" && fields(part, ["type", "file"]) &&
      fields(part.file, ["filename", "file_data"]) &&
      (part.file.filename === undefined || (typeof part.file.filename === "string" &&
        /^[^/\\\x00-\x1f]{1,128}$/u.test(part.file.filename)))) {
    url = part.file.file_data;
  } else if (part?.type === "video_url" && fields(part, ["type", "video_url"]) &&
      fields(part.video_url, ["url"])) {
    url = part.video_url.url;
    if (typeof url !== "string" || !url.startsWith("data:video/")) return;
  } else if (part?.type === "input_audio" && fields(part, ["type", "input_audio"]) &&
      fields(part.input_audio, ["format", "data"]) && ["wav", "mp3"].includes(part.input_audio.format) &&
      typeof part.input_audio.data === "string") {
    url = "data:audio/" + part.input_audio.format + ";base64," + part.input_audio.data;
  }
  if (typeof url !== "string") return;
  const match = /^data:(application\/pdf|audio\/(?:wav|mpeg|mp3)|video\/(?:mp4|webm));base64,/.exec(url);
  if (!match) return;
  const raw = url.slice(match[0].length);
  const bytes = Buffer.from(raw, "base64");
  if (!bytes.length || bytes.toString("base64") !== raw) return;
  return { kind: match[1].split("/")[1].replace("mpeg", "mp3"), bytes };
}

function convert({ kind, bytes }) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ socketPath: "/run/muse/convert.sock", method: "POST", path: "/" + kind,
      signal: AbortSignal.timeout(50000), headers: { "content-length": bytes.length } }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        return resolve(null);
      }
      readJson(response, maxBytes).then(resolve, reject);
    });
    req.on("error", reject);
    req.end(bytes);
  });
}

// Only replace one inline attachment. The normal chat validator then enforces
// the combined text/image limits and rechecks every image from the decoder.
async function expandMedia(input, decode) {
  if (!Array.isArray(input?.messages) || input.messages.length > 32) return false;
  let target;
  for (const message of input.messages) {
    if (message?.role !== "user" || !Array.isArray(message.content)) continue;
    if (message.content.length > 64) return false;
    for (const part of message.content) {
      const media = mediaPart(part);
      if (!media) continue;
      if (target || !decode) return false;
      target = { media, part, message };
    }
  }
  if (!target) return true;
  const { media, part, message } = target;
  const result = await decode(media);
  if (!result || !Array.isArray(result.images) || result.images.length > 4 ||
      !result.images.every(image => typeof image === "string") || typeof result.text !== "string" ||
      (!result.images.length && !result.text)) return false;
  const parts = result.images.map(image => ({
    type: "image_url", image_url: { url: "data:image/jpeg;base64," + image },
  }));
  if (result.text) parts.push({ type: "text", text: "\n" + JSON.stringify({ transcript: result.text }) + "\n" });
  message.content.splice(message.content.indexOf(part), 1, ...parts);
  return true;
}

function normalizeMessages(messages) {
  let images = 0, files = 0, remaining = maxText;
  const normalized = [];
  for (const m of messages) {
    if (!fields(m, ["role", "content"]) || !["user", "system", "assistant"].includes(m.role)) return;
    let content = m.content;
    if (Array.isArray(content)) {
      if (!content.length || content.length > 64) return;
      const parts = [];
      let hasImage = false;
      for (const part of content) {
        if (part?.type === "text" && fields(part, ["type", "text"]) && typeof part.text === "string") {
          parts.push(part);
        } else if (m.role === "user" && part?.type === "file" && fields(part, ["type", "file"])) {
          if (++files > 4) return;
          const text = documentText(part.file);
          if (!text) return;
          parts.push({ type: "text", text });
        } else if (m.role === "user" && part?.type === "image_url" && fields(part, ["type", "image_url"])) {
          const data = part.image_url;
          if (++images > 4 || !fields(data, ["url", "detail"]) || typeof data.url !== "string" ||
              ![undefined, "auto", "high", "low"].includes(data.detail) || !validImage(data.url)) return;
          hasImage = true;
          parts.push(part);
        } else return;
      }
      content = hasImage ? parts : parts.map(p => p.text).join("");
    }
    if (typeof content === "string") remaining -= Buffer.byteLength(content);
    else if (Array.isArray(content)) {
      for (const part of content) if (part.type === "text") remaining -= Buffer.byteLength(part.text);
    } else return;
    if (remaining < 0) return;
    normalized.push({ role: m.role, content });
  }
  return normalized;
}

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
      (input.temperature !== undefined && !(Number.isFinite(input.temperature) &&
        input.temperature >= 0 && input.temperature <= 2))) return;
  const { max_tokens: max = input.max_completion_tokens === undefined ? 1024 : input.max_completion_tokens } = input;
  if (!Number.isInteger(max) || max < 1 || max > 2048) return;
  const messages = normalizeMessages(input.messages);
  if (!messages) return;
  return { model, messages,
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

export function usageAdmission(accountKey, transport = fetch, { waitMs = 40000, pollMs = 2000 } = {}) {
  return async disconnected => {
    const deadline = AbortSignal.timeout(waitMs);
    const signal = AbortSignal.any([disconnected, deadline]);
    let full = false;
    try {
      while (!signal.aborted) {
        const response = await transport("https://www.mycellios.com/v1/account/usage?limit=100", {
          method: "GET", redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]),
          headers: { authorization: "Bearer " + accountKey },
        });
        if (!response.ok) {
          await response.body?.cancel();
          return true;
        }
        const { data } = await readJson(response.body, 256 * 1024);
        if (!Array.isArray(data) || data.length > 100) return true;
        const now = Date.now();
        let pending = 0;
        for (const row of data) {
          if (typeof row?.status !== "string" || typeof row.model !== "string" ||
              typeof row.created_at !== "string" ||
              !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(row.created_at)) return true;
          const age = now - Date.parse(row.created_at);
          if (!Number.isFinite(age)) return true;
          // Other clients can hold both slots beyond this bridge’s two-minute timeout.
          if (row.status === "pending" && row.model === model && age >= 0 && age < 300000) pending++;
        }
        full = pending >= 2;
        if (!full) return true;
        await delay(pollMs, undefined, { signal });
      }
    } catch {
      // History is advisory. If the read fails, allow the usual single POST.
      if (!signal.aborted) return true;
    }
    return !disconnected.aborted && !full;
  };
}

function signPriority(body, privateKey) {
  const time = String(Date.now()), nonce = randomUUID();
  const messages = body.messages.map(m => [m.role, typeof m.content === "string" ? m.content :
    m.content.map(p => p.type === "text" ? ["text", p.text] :
      ["image_url", p.image_url.url, p.image_url.detail ?? null])]);
  const bytes = Buffer.from(JSON.stringify(["muse-seller-v1", time, nonce, body.max_tokens,
    body.temperature ?? null, messages]));
  const signature = sign(null, bytes, privateKey).toString("base64url");
  body.messages[0].mycellios_muse_priority = [time, nonce, signature].join(".");
}

export function bridge(sellerKey, accountKey, transport = fetch,
  decode = process.env.MUSE_MEDIA === "1" ? convert : null, admission, monotonicNow = () => performance.now(),
  priorityKey) {
  if (!/^[a-f0-9]{64}$/.test(sellerKey) || !/^[!-~]{24,512}$/.test(accountKey) ||
      sellerKey === accountKey) throw new Error("invalid bridge credentials");
  const expected = Buffer.from("Bearer " + sellerKey);
  if (priorityKey && (priorityKey.type !== "private" || priorityKey.asymmetricKeyType !== "ed25519"))
    throw new Error("invalid Muse priority key");
  const maxActive = priorityKey ? 12 : 1;
  const maxStarts = priorityKey ? 12 : 6;
  let active = 0, mediaBusy = false;
  const starts = [];
  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000,
    connectionsCheckingInterval: 1000, maxHeaderSize: 8192 }, async (req, res) => {
    const purchaseDeadline = monotonicNow() + prePurchaseTimeoutMs;
    const send = (status, data = { error: { code: "request_refused" } }) => {
      if (res.destroyed) return;
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store",
        connection: "close" }).end(JSON.stringify(data));
    };
    const auth = Buffer.from(req.headers.authorization ?? "");
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return send(401);
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return send(404);
    if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "") ||
        req.headers["content-encoding"]) return send(415);
    if (Number(req.headers["content-length"]) > maxBytes) return send(413);
    if (active >= maxActive) return send(429);
    // Unknown lengths must reserve the full upload budget before reading.
    let media = !req.headers["content-length"] || Number(req.headers["content-length"]) > maxText;
    if (media && mediaBusy) return send(429);
    if (media) mediaBusy = true;
    active++;
    try {
      let input;
      try { input = await readJson(req.iterator({ destroyOnReturn: false }), maxBytes); }
      catch (error) { return send(error.message === "size" ? 413 : 400); }
      if (Number(req.headers["content-length"]) > maxText &&
          !(Array.isArray(input?.messages) && input.messages.some(m => Array.isArray(m?.content)))) return send(413);
      // Even a small compressed attachment can expand to several MiB.
      if (!media && Array.isArray(input?.messages) && input.messages.some(m =>
        Array.isArray(m?.content) && m.content.some(part => part?.type !== "text"))) {
        if (mediaBusy) return send(429);
        media = mediaBusy = true;
      }
      const now = monotonicNow();
      while (starts.length && starts[0] <= now - 60000) starts.shift();
      if (starts.length >= maxStarts) return send(429);
      // Reserve synchronously before conversion or submission can yield.
      let counted = false;
      try {
        if (!await expandMedia(input, media => {
          if (!decode) return null;
          counted = true;
          starts.push(now);
          return decode(media);
        })) return send(400);
      } catch { return send(503); }
      const body = requestBody(input);
      if (!body) {
        console.warn("muse_invalid_request", { stream: input?.stream === true,
          options: !!input?.stream_options, messages: Array.isArray(input?.messages),
          modelMatches: input?.model === service, overBudget: Number.isInteger(input?.max_tokens) && input.max_tokens > 2048,
          tools: !!input?.tools, format: !!input?.response_format, sampling: input?.top_p !== undefined });
        return send(400);
      }
      if (priorityKey) signPriority(body, priorityKey);
      const encoded = JSON.stringify(body);
      if (Buffer.byteLength(encoded) > maxBytes) return send(413);
      if (admission) {
        const remainingMs = purchaseDeadline - monotonicNow();
        if (remainingMs <= 0) return send(503);
        const deadline = AbortSignal.timeout(Math.ceil(remainingMs));
        const disconnected = new AbortController();
        const onClose = () => disconnected.abort();
        res.once("close", onClose);
        try {
          if (res.destroyed) return;
          const admitted = await admission(AbortSignal.any([disconnected.signal, deadline]));
          if (res.destroyed || disconnected.signal.aborted) return;
          if (deadline.aborted || admitted === false) return send(503);
        } finally { res.off("close", onClose); }
      }
      if (res.destroyed) return;
      if (monotonicNow() >= purchaseDeadline) return send(503);
      if (!counted) {
        if (starts.length >= maxStarts) return send(429);
        starts.push(monotonicNow());
      }
      const response = await transport("https://www.mycellios.com/v1/chat/completions", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(purchaseTimeoutMs),
        headers: { authorization: "Bearer " + accountKey, "content-type": "application/json",
          "idempotency-key": randomUUID(), "x-mycellios-funding": "contribution-credits",
          "x-mycellios-max-credit-microunits": "3000" },
        body: encoded,
      });
      // AntSeed treats 400 probes as inconclusive. Signal an offline model
      // separately, without retrying a purchase or exposing upstream details.
      if (response.status === 400) {
        const refusal = await readJson(response.body, 8192).catch(() => null);
        const unavailable = ["managed_model_unavailable", "managed_request_refused"].includes(refusal?.error?.code);
        console.warn(unavailable ? "muse_model_unavailable" : "muse_upstream_refused");
        return send(unavailable ? 503 : 400);
      }
      if (response.status !== 200) {
        await response.body?.cancel();
        return send([413, 429].includes(response.status) ? response.status : 502);
      }
      const result = completion(await readJson(response.body, 256 * 1024), body.max_tokens);
      if (!result) return send(502);
      if (input.stream) return sendStream(res, result, input.stream_options?.include_usage === true);
      return send(200, result);
    } catch { return send(502); }
    finally {
      active--;
      if (media) mediaBusy = false;
    }
  });
  server.maxConnections = 16;
  server.setTimeout(socketTimeoutMs);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const secret = name => readFileSync("/run/secrets/" + name, "utf8").trim();
  const account = secret("account");
  const path = process.env.MUSE_PRIORITY_KEY_FILE;
  if (path && !/^\/run\/secrets\/[A-Za-z0-9_-]+$/.test(path)) throw new Error("invalid priority secret path");
  const priorityKey = path ? createPrivateKey(readFileSync(path)) : undefined;
  bridge(secret("seller"), account, fetch, undefined, priorityKey ? undefined : usageAdmission(account),
    undefined, priorityKey).listen(8080, "muse-ingress");
}
