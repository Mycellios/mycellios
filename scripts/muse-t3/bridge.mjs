import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { prepare } from "./protocol.mjs";

export const model = "mycellios-muse-glimmer-1.5-30b";
const base = "https://www.mycellios.com/v1/";
const hash = value => createHash("sha256").update(value).digest("hex");
const positive = n => Number.isSafeInteger(n) && n > 0;
function reject(status, code) {
  throw Object.assign(new Error(code), { status });
}

export async function ready(key, signal, send = fetch) {
  const res = await send(base + "models", {
    headers: { authorization: "Bearer " + key }, signal, redirect: "error",
  });
  if (!res.ok) return false;
  return (await res.json()).data?.some(m => m.id === model && m.creditEligible === true &&
    m.processing === "network" && positive(m.x_replicas)) === true;
}

// Buffer until the coordinator has settled the request. Never turn an
// incomplete stream, truncated JSON or ordinary prose into a tool call.
export function completion(data, decode) {
  const choice = data?.choices?.[0];
  const receipt = data?.x_network?.execution_receipt_id;
  if (data?.model !== model || data.error || data.choices?.length !== 1 ||
      choice?.finish_reason !== "stop" || choice.message?.role !== "assistant" ||
      choice.message.tool_calls != null || !positive(data.usage?.prompt_tokens) ||
      !positive(data.usage?.completion_tokens) || typeof receipt !== "string" || !/^sha256:[a-f0-9]{64}$/.test(receipt))
    reject(422, "native_incomplete_or_unsettled");
  let message;
  try { message = decode(choice.message.content); }
  catch { reject(422, "native_invalid_tool_response"); }
  return { id: data.id, created: data.created, model, object: "chat.completion",
    choices: [{ index: 0, message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }],
    usage: data.usage, x_network: { execution_receipt_id: receipt } };
}

function stream(result) {
  const { id, created, choices: [choice], usage } = result;
  const { role, content, tool_calls } = choice.message;
  const delta = tool_calls ? { tool_calls: [{ index: 0, ...tool_calls[0] }] } : { content };
  const frame = (delta, finish_reason, extras = {}) => "data: " + JSON.stringify({
    id, created, model, object: "chat.completion.chunk",
    choices: [{ index: 0, delta, finish_reason }], ...extras,
  }) + "\n\n";
  return frame({ role }, null) + frame(delta, null) +
    frame({}, choice.finish_reason, { usage }) + "data: [DONE]\n\n";
}

export function bridge(key, local, send = fetch) {
  if (!key || !local || key === local) throw Error("missing_separate_credentials");
  return createServer(async (req, res) => {
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(600000)]);
    try {
      if (req.headers.origin || req.headers.authorization !== "Bearer " + local) reject(403,"denied");
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") reject(404,"unknown_route");
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 2097152) reject(413,"context_too_large");
        chunks.push(chunk);
      }
      const raw = Buffer.concat(chunks);
      let request, protocol;
      try {
        request = JSON.parse(raw);
        protocol = prepare(request);
      } catch { reject(400,"invalid_native_request"); }
      const max = request.max_completion_tokens ?? request.max_tokens ?? 4096;
      if (request.model !== model || !positive(max) || request.n !== undefined && request.n !== 1 ||
          request.response_format || request.stop || request.functions) reject(400,"unsupported_native_request");
      const session = req.headers["x-opencode-session-id"] ?? req.headers["x-opencode-session"];
      const turn = req.headers["idempotency-key"] ?? session;
      if (!turn) reject(400,"native_request_identity_required");
      const body = JSON.stringify({ model, messages: protocol.messages, stream: false,
        max_tokens: Math.min(4096,max), temperature: request.temperature ?? 0, top_p: request.top_p,
        ...(session && { session_id: "ses_" + hash("muse-t3:" + session) }) });
      if (Buffer.byteLength(body) > 2097152) reject(413,"context_too_large");
      if (!await ready(key, signal, send)) reject(503,"native_node_unavailable");
      const upstream = await send(base + "chat/completions", {
        method: "POST", signal, redirect: "error", body,
        headers: { "content-type":"application/json", authorization:"Bearer " + key,
          "x-mycellios-funding":"contribution-credits",
          "idempotency-key":hash(JSON.stringify([session, turn, hash(raw)])) },
      });
      if (!upstream.ok) reject(upstream.status >= 400 ? upstream.status : 502,"native_request_rejected");
      const result = completion(await upstream.json(), protocol.decode);
      res.writeHead(200, { "content-type":request.stream ? "text/event-stream" : "application/json" });
      res.end(request.stream ? stream(result) : JSON.stringify(result));
    } catch (error) {
      if (res.destroyed) return;
      const known = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599;
      const code = known ? error.message : "native_transport_unconfirmed";
      res.writeHead(known ? error.status : 502, { "content-type":"application/json" });
      res.end(JSON.stringify({error:{code,message:code}}));
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = name => readFileSync(name,"utf8").trim();
  const key = read("api-key");
  if (!await ready(key, AbortSignal.timeout(10000))) throw Error("native_node_unavailable");
  bridge(key,read("local-key")).listen(41770,"127.0.0.1");
}
