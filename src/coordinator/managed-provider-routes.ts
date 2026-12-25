import { isDirectFree } from "../contracts/managed-provider.js";
import { isVast, vastBodyLimits, visibleModels } from "./managed-vast.js";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { SafeManagedRefusal, type ManagedGateway, type SafeRefusal } from "./managed-gateway.js";
import type { ManagedTextRequest } from "./managed-openrouter.js";
export type TextGateway=Pick<ManagedGateway,"catalog"|"quote"|"execute"|"reconcile"|"replayFor">;

function disconnect(reply: import("fastify").FastifyReply, model: string) {
  if (!isVast(model) && !isDirectFree(model)) return;
  const controller = new AbortController();
  if (reply.raw.destroyed) controller.abort();
  else reply.raw.once("close", () => controller.abort());
  return controller.signal;
}

// Opt-in clients accept a JSON error envelope after the first heartbeat commits HTTP 200.
// Leading whitespace keeps a long non-streaming wait alive without sending partial output.
async function directJson(request: FastifyRequest, reply: FastifyReply, model: string,
  run: () => Promise<Awaited<ReturnType<TextGateway["execute"]>>>, chat = false) {
  const keepAlive = isDirectFree(model) && request.headers.accept === "application/json; keepalive=1";
  let started = false;
  const timer = keepAlive ? setInterval(() => {
    if (reply.raw.destroyed || reply.raw.writableEnded) return;
    if (!started) {
      started = true;
      reply.hijack();
      for (const [name, value] of Object.entries(reply.getHeaders())) {
        if (value !== undefined) reply.raw.setHeader(name, value);
      }
      reply.raw.writeHead(200, { "content-type": "application/json",
        "cache-control": "no-store, no-transform", "x-accel-buffering": "no" });
    }
    reply.raw.write("\n");
  }, 10000) : undefined;
  timer?.unref();
  try {
    const result = await run();
    const body = chat && result.status === "completed" ? result.response : result;
    if (!started) return reply.code(result.status === "completed" ? 200 : result.status === "released" ? 409 : 202).send(body);
    if (!reply.raw.destroyed) reply.raw.end(JSON.stringify(body));
  } catch (error) {
    if (!started) throw error;
    const { status, body } = failureDetails(error);
    if (!reply.raw.destroyed) reply.raw.end(JSON.stringify({ ...body, statusCode: status }));
  } finally {
    clearInterval(timer);
  }
}

/** Mounted only by an explicitly configured, migrated, account-authenticated coordinator. */
export function mountManagedProviderRoutes(app: FastifyInstance, context: {
  gateway: TextGateway;
  vastConsent?: { accepted(id:string):Promise<boolean> } | null;
  account(request: FastifyRequest): { userId: string; apiKeyId: string | null };
}) {
  app.get("/v1/managed/models", async request => {
    const account = context.account(request);
    const data = await context.gateway.catalog();
    return { object: "list", data: await visibleModels(data, account.userId, context.vastConsent) };
  });
  app.post("/v1/managed/quote", vastBodyLimits(262_144), async (request, reply) => {
    const account = context.account(request);
    try {
      return await context.gateway.quote(account.userId, parseManagedText(request.body));
    } catch (error) { return failure(reply, error); }
  });
  app.post("/v1/managed/execute", vastBodyLimits(262_144, true), async (request, reply) => {
    const account = context.account(request);
    try {
      const body = request.body as { request?: unknown; quoteToken?: unknown } | null;
      if (!body || Object.keys(body).some(k => !["request", "quoteToken"].includes(k)) || typeof body.quoteToken !== "string")
        throw new Error("managed_request_invalid");
      const key = request.headers["idempotency-key"];
      if (typeof key !== "string") throw new Error("managed_idempotency_required");
      const input = parseManagedText(body.request);
      const token = body.quoteToken;
      return await directJson(request, reply, input.model, () => context.gateway.execute(
        account.userId, account.apiKeyId, key, input, token, undefined, undefined, disconnect(reply, input.model)));
    } catch (error) { return failure(reply, error); }
  });
  app.post("/v1/managed/reconcile", { bodyLimit: 2048 }, async (request, reply) => {
    const account = context.account(request);
    try {
      const key = (request.body as { idempotencyKey?: unknown } | null)?.idempotencyKey;
      if (typeof key !== "string" || key.length < 8 || key.length > 200) throw new Error("managed_idempotency_required");
      const result = await context.gateway.reconcile(account.userId, key);
      return reply.code(result.status === "completed" ? 200 : result.status === "released" ? 409 : 202).send(result);
    } catch (error) { return failure(reply, error); }
  });
}
/** The model id explicitly selects paid managed inference; native failures never enter this route. */
export async function handleManagedChat(request: FastifyRequest, reply: import("fastify").FastifyReply,
  gateway: TextGateway, account: { userId: string; apiKeyId: string | null }) {
  if (request.headers["x-mycellios-funding"] !== "contribution-credits")
    return reply.code(400).send({ error: { code: "managed_funding_required", message: "This Mycellios model uses Credits." } });
  let streaming = false, sent = false;
  try {
    const body = parseManagedText(request.body), key = request.headers["idempotency-key"];
    if (typeof key !== "string") throw new Error("managed_idempotency_required");
    const hint = request.headers["x-mycellios-conversation"];
    // Execution-only hint, outside the quoted body and durable replay digest.
    const conversation = body.model === "mycellios/managed/vast/muse" && typeof hint === "string"
      && /^[0-9a-f]{64}$/.test(hint) ? hint : undefined;
    const replay = await gateway.replayFor(account.userId, key, body);
    const quote = replay ? null : await gateway.quote(account.userId, body, key);
    const maximum = request.headers["x-mycellios-max-credit-microunits"];
    if (quote && maximum !== undefined && (typeof maximum !== "string" || !/^\d+$/.test(maximum)
      || !Number.isSafeInteger(Number(maximum)) || quote.maximumMicrounits > Number(maximum)))
      throw new Error("managed_user_budget_exceeded");
    if (body.stream === true) {
      streaming = true; reply.hijack();
      reply.raw.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" });
    }
    const send = (value: unknown) => {
      if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.write(`data: ${JSON.stringify(value)}\n\n`);
    };
    if (!streaming) return await directJson(request, reply, body.model, async () =>
      replay ?? gateway.execute(account.userId, account.apiKeyId, key, body, quote!.token,
        undefined, conversation, disconnect(reply, body.model)), true);
    const heartbeat = setInterval(() => {
      if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.write(": mycellios-heartbeat\n\n");
    }, 10000);
    heartbeat.unref();
    let result: Awaited<ReturnType<ManagedGateway["execute"]>>;
    try {
      result = replay ?? await gateway.execute(account.userId, account.apiKeyId, key, body, quote!.token,
        chunk => { sent = true; send(chunk); }, conversation, disconnect(reply, body.model));
    } finally { clearInterval(heartbeat); }
    if (result.status === "released") send({ error: { code: "managed_released",
      message: "The reservation was released. No Credits were charged.", requestId: result.requestId } });
    else if (result.status !== "completed") send({ error: { code: "managed_pending_reconciliation", message: "The provider result or charge is still being checked. Do not submit a new paid request.", requestId: result.requestId } });
    else {
      const choices = result.response.choices as Array<{ index: number; message: unknown; finish_reason: unknown }>;
      if (!sent) { // Durable replay delivers the same result without calling inference again.
        send({ id: result.response.id, object: "chat.completion.chunk", model: body.model,
          choices: choices.map(c => ({ index: c.index, delta: replayDelta(body.model, c.message), finish_reason: null })) });
      }
      send({ id: result.response.id, object: "chat.completion.chunk", created: result.response.created, model: body.model,
        choices: choices.map(c => ({ index: c.index, delta: {}, finish_reason: c.finish_reason })) });
      send({ id: result.response.id, object: "chat.completion.chunk", model: body.model,
        choices: [], usage: result.response.usage, mycellios: result.response.mycellios });
      if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.write("data: [DONE]\n\n");
    }
    reply.raw.end();
  } catch (error) {
    if (!streaming) return failure(reply, error);
    if (!reply.raw.destroyed && !reply.raw.writableEnded) {
      // After partial output, never invite the client to start over elsewhere.
      const safe = sent ? undefined : safeRefusalMessage(error);
      const code = error instanceof Error && (safe || Object.hasOwn(EXPECTED_REFUSALS, error.message)) ? error.message : "managed_request_failed";
      const message = safe ?? EXPECTED_REFUSALS[code]?.message ?? "Mycellios could not complete this request.";
      reply.raw.write(`data: ${JSON.stringify({ error: { code, message } })}\n\n`); reply.raw.end();
    }
  }
}
function replayDelta(model: string, message: unknown) {
  if ((model !== "mycellios/managed/vast/muse" && model !== "mycellios/managed/free") || !message || typeof message !== "object"
    || !("tool_calls" in message) || !Array.isArray(message.tool_calls)) return message;
  return { ...message, tool_calls: message.tool_calls.map((call, index) =>
    call && typeof call === "object" && call.index === undefined ? { ...call, index } : call) };
}

export function parseManagedText(body: unknown): ManagedTextRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("managed_request_invalid");
  const value = body as Record<string, unknown>;
  if (typeof value.model !== "string" || !Array.isArray(value.messages)) throw new Error("managed_request_invalid");
  return value as ManagedTextRequest;
}
/** Expected limits and refusals, not failures: tell the person what happened and what to do next. */
const EXPECTED_REFUSALS: Record<string, { status: 400 | 402 | 409 | 429 | 503; message: string }> = {
  managed_direct_unavailable: { status: 503, message: "The free model could not complete this request. No Credits were charged." },
  managed_vast_queue_busy: { status: 429, message: "This model is busy. No request was submitted. Try again later." },
  managed_vast_consent_required: { status: 409, message: "Review and accept external processing in China and Credit prices in Agent Settings → Models before using this model." },
  managed_free_daily_limit_reached: { status: 429,
    message: "You have used today's free Mycellios messages. They renew at 00:00 UTC, or choose another model." },
  managed_free_tier_exhausted: { status: 429,
    message: "This free model is busy right now. Try again in a few minutes or choose another model." },
  insufficient_contribution_credits: { status: 402,
    message: "You do not have enough Credits for this request. Add Credits or choose the free model." },
  // A client-chosen ceiling is a bad request, not a missing balance. The header, not the wallet, refused.
  managed_user_budget_exceeded: { status: 400,
    message: "This request would cost more Credits than the limit you set for it. Choose another model or raise the limit." },
  managed_submission_in_progress: { status: 429,
    message: "Another Mycellios request is still running on this account. Wait for it to finish, then try again." },
};
// Installed Agent clients read these exact sentences to decide whether the owner's backup model may run.
const SAFE_REFUSALS: Record<SafeRefusal, string> = {
  spending_limit: "Mycellios reached its spending limit. No request was submitted.",
  unavailable: "The model provider is temporarily unavailable. No request was submitted.",
};
function safeRefusalMessage(error: unknown) {
  return error instanceof SafeManagedRefusal ? SAFE_REFUSALS[error.kind] : undefined;
}
export function failure(reply: FastifyReply, error: unknown) {
  const { status, body } = failureDetails(error);
  return reply.code(status).send(body);
}
function failureDetails(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  // Never echo provider responses, SQL errors, credentials or request content.
  const code = /^(managed_[a-z_]+|insufficient_contribution_credits)$/.test(message) ? message : "managed_request_failed";
  const expected = EXPECTED_REFUSALS[code];
  const status = expected?.status ?? (/conflict|price_changed|expired/.test(code) ? 409 : 400);
  return { status, body: { error: { code, message: safeRefusalMessage(error) ?? expected?.message
    ?? "Mycellios could not accept this request. No new paid request was retried." } } };
}
