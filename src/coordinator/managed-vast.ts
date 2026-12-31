import { DIRECT_AUDIO_BYTES, DIRECT_MUSE, DIRECT_WHISPER, isDirectFree } from "../contracts/managed-provider.js";
import { createHmac } from "node:crypto";
import { request as httpRequest } from "node:http";
import { Readable } from "node:stream";
import { readFileSync } from "node:fs";
import type { FastifyInstance, FastifyRequest, RouteShorthandOptions } from "fastify";
import { z } from "zod";
import type { MeshDatabase } from "../storage/database.js";
import { chat, qwenVisionChat, digest, museCapacity, contextMargin, maxResponseTokens, contextFor, imageCount, type Model } from "../contracts/standalone-gguf.js";
import { managedCharge, tokenCost } from "../economy/managed-pricing.js";
import type { ManagedTextRequest } from "./managed-openrouter.js";
import { VastCatalogUnavailable, type ManagedTextBackend } from "./managed-text-router.js";
import { isVast, vastRoutes as routes } from "./managed-vast-queue.js";
export { isVast };
import { readManagedTextStream } from "./managed-text-stream.js";

import { sharedNotice, SharedMuse } from "./shared-gpu.js";
export const vastVersion = sharedNotice;
const names = { muse: "Muse Glimmer 1.5 30B", "qwen4-35b-a3b": "Qwen4 35B A3B" };


const vastBytes = 4 * 1024 * 1024;

// Count bytes before JSON parsing, including chunked uploads and whitespace.
// Only Vast and bounded direct WAV requests qualify for a larger transport envelope.
export function vastBodyLimits(standard: number, wrapped = false): RouteShorthandOptions {
  const oversized = new WeakMap<FastifyRequest,number>();
  return {
    bodyLimit: vastBytes + (wrapped ? 8192 : 0),
    preParsing(request, _reply, payload, done) {
      let bytes = 0;
      payload.on("data", chunk => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > Math.min(standard, DIRECT_AUDIO_BYTES)) oversized.set(request,bytes);
      });
      done(null, payload);
    },
    async preValidation(request, reply) {
      const bytes = oversized.get(request);
      if (bytes === undefined) return;
      const body = request.body as { model?: string; request?: { model?: string } } | null;
      const model = wrapped ? body?.request?.model : body?.model;
      const limit = model === DIRECT_WHISPER ? DIRECT_AUDIO_BYTES + (wrapped ? 8192 : 0) : standard;
      if (bytes <= limit) return;
      if (!model || !isVast(model)) return reply.code(413).send({ code: "FST_ERR_CTP_BODY_TOO_LARGE" });
    },
  };
}

function vastLimits(model: Model, vision: boolean) {
  const context_length = contextFor(model, vision) - contextMargin;
  return { context_length, max_input_tokens: context_length - maxResponseTokens, max_output_tokens: maxResponseTokens };
}

// Net operator tariff in 10^-18 USD, rounded down. The wallet adds its usual
// 4% exactly once and rounds only the final request to whole microcredits.
export function vastPrice(input: number, output: number) {
  return tokenCost("0.000000048076923076", "0.000000192307692307", input, output);
}

export class VastConsent {
  constructor(private db: MeshDatabase) {}
  async accepted(id: string) {
    if (!id || /^(guest|demo):/.test(id)) return false;
    return !!await this.db.raw.prepare("SELECT 1 FROM economic_vast_consent WHERE account_id=? AND notice=? AND accepted=true")
      .get(id, vastVersion);
  }
  mount(app: FastifyInstance, identify: (req: FastifyRequest) => string | null) {
    const path = "/v1/managed/vast-consent";
    app.get(path, async (req, reply) => {
      const id = identify(req);
      if (!id) return reply.code(403).send();
      return reply.header("Cache-Control", "no-store").send({ notice: vastVersion, accepted: await this.accepted(id) });
    });
    app.post(path, async (req, reply) => {
      const id = identify(req);
      if (!id || /^(guest|demo):/.test(id)) return reply.code(403).send();
      const body = z.strictObject({ notice: z.literal(vastVersion), accepted: z.boolean() }).safeParse(req.body);
      if (!body.success) return reply.code(400).send();
      await this.db.raw.prepare(`INSERT INTO economic_vast_consent(account_id,notice,accepted,updated_at)
        VALUES(?,?,(CAST(? AS INTEGER) = 1),?) ON CONFLICT(account_id) DO UPDATE SET notice=excluded.notice,
        accepted=excluded.accepted,updated_at=excluded.updated_at`).run(id, vastVersion, Number(body.data.accepted), Date.now());
      return reply.header("Cache-Control", "no-store").send(body.data);
    });
  }
}

// The private bridge sends headers only after admission and prefill. Use the
// worker deadline instead of fetch's five-minute header timeout for paid POSTs.
function privateRequest(url: string, init: {
  headers: Record<string,string>; signal: AbortSignal; redirect: "error" | "manual"; method?: "POST"; body?: string;
}): Promise<Response> {
  if (!init.method) return fetch(url, init);
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: init.method, signal: init.signal, headers: init.headers }, res => {
      const status = res.statusCode ?? 502;
      if (status !== 200) {
        res.destroy();
        resolve(new Response(null, { status: status >= 300 && status <= 599 ? status : 502 }));
        return;
      }
      resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>));
    });
    req.on("error", reject);
    req.end(init.body);
  });
}

function prepare(request: ManagedTextRequest, model: Model, vision: boolean, schema = chat) {
  const messages = request.messages.map(message => {
    if (!message || typeof message !== "object" || !("content" in message) || !Array.isArray(message.content)) return message;
    const parts = z.array(z.strictObject({ type: z.literal("text"), text: z.string() })).safeParse(message.content);
    if (!parts.success) return message; // The strict chat schema checks inline images.
    return { ...message, content: parts.data.map(part => part.text).join("") };
  });
  // Agent sends the OpenAI storage opt-out. GGUF has no stored completions API.
  const { store, ...options } = request;
  if (store !== undefined && store !== false) throw new Error("managed_request_invalid");
  const parsed = schema.safeParse({ ...options, messages, model });
  if (!parsed.success || (!vision && imageCount(parsed.data.messages))) throw new Error("managed_request_invalid");
  const body = { ...parsed.data, stream: true, stream_options: { include_usage: true } };
  const bytes = Buffer.byteLength(JSON.stringify(body));
  if (bytes > vastBytes) throw new Error("managed_request_invalid");
  return { body, bytes };
}

// A separate file lets the operator enable coverage after all older replicas have drained.
export function sponsoredVastAccount(path: string): string | undefined {
  try {
    const digest = readFileSync(path + ".sponsor", "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(digest)) return digest;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
  }
  throw new Error("managed_vast_sponsor_invalid");
}

export function vastBackend(path: undefined | string | {secret:string;port:number}, consent: Pick<VastConsent,"accepted">, transport = privateRequest,
  unpaidDeadlineMs?: number, pool?: SharedMuse): ManagedTextBackend {
  const standalone = path === undefined;
  if (standalone && (!pool || unpaidDeadlineMs !== undefined)) throw new Error("missing_shared_muse");
  const bridge = standalone ? undefined : z.strictObject({
    secret: z.string().regex(/^[a-f0-9]{64}$/), port: z.int().min(1024).max(65535),
  }).parse(typeof path === "string" ? JSON.parse(readFileSync(path, "utf8")) : path);
  const schema = pool?.vision ? qwenVisionChat : chat;
  const base = bridge ? "http://127.0.0.1:" + bridge.port + "/gguf/v1/" : "";
  const mac = (str: string) => {
    if (!bridge) throw new Error("managed_model_unavailable");
    return createHmac("sha256", bridge.secret).update(str).digest("hex");
  };
  function headers(account: string) {
    const subject = mac("account:" + account);
    return { authorization: "Bearer " + subject + "." + mac("bearer:" + subject), "content-type": "application/json" };
  }
  let available = new Set<string>();
  let conversationCache = false;
  let vision = false;
  let last = 0;
  const requireConsent = async (account?: string) => {
    if (!account || !await consent.accepted(account)) throw new Error("managed_vast_consent_required");
  };
  let pending: Promise<void> | undefined;
  async function refresh(delay: number) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    if (standalone) {
      if (!await pool?.ready().catch(() => false)) throw new VastCatalogUnavailable();
      vision = pool!.vision;
      available = new Set(routes.filter(x => x.model === pool!.model).map(x => x.id));
      last = Date.now();
      return;
    }
    let payload: unknown;
    try {
      const r = await transport(base + "models", { headers: headers("catalog"), redirect: "manual", signal: AbortSignal.timeout(2000) });
      if (!r.ok) {
        await r.body?.cancel().catch(() => {});
        if (r.status === 408 || r.status === 429 || r.status >= 500) throw new VastCatalogUnavailable();
        throw new Error("managed_model_unavailable");
      }
      payload = await r.json();
    } catch (error) {
      if (error instanceof TypeError || (error instanceof Error && (
        ["TimeoutError", "AbortError"].includes(error.name) ||
        ("code" in error && ["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH"].includes(String(error.code)))
      )))
        throw new VastCatalogUnavailable();
      throw error;
    }
    const result = z.object({ data: z.array(z.object({ id: z.string(), context_length: z.number(), vision: z.boolean().optional(), conversation_cache: z.boolean().optional() })) }).parse(payload);
    vision = result.data.some(x => x.id === "muse" && x.vision && x.context_length === contextFor("muse", true));
    conversationCache = result.data.some(x => x.id === "muse" && x.conversation_cache);
    available = new Set(routes.filter(({ model }) => result.data.some(x => x.id === model && x.context_length === contextFor(model, vision))).map(x => x.id));
    last = Date.now();
  }
  return {
    id: "vast-gguf",
    museAdmission(request, hint) {
      if (!conversationCache || request.model !== "mycellios/managed/vast/muse" ||
        typeof hint !== "string" || !digest.safeParse(hint).success) return;
      const { body, bytes } = prepare(request, "muse", vision);
      if (imageCount(body.messages)) return;
      // Use the quote's conservative input estimate until the worker tokenizes the template.
      const tokens = bytes + 4096 + body.messages.length * 64 + body.max_tokens + contextMargin;
      return { conversation: hint, short: tokens <= museCapacity.shortTokens };
    },
    async ensureFresh(request) {
      const route = routes.find(x => x.id === request?.model);
      if (last && Date.now() - last < 5000 && (!route || available.has(route.id))) return;
      let failure: VastCatalogUnavailable | undefined;
      for (const delay of [0, 250, 750]) {
        try {
          pending ??= refresh(delay).finally(() => { pending = undefined; });
          await pending;
          if (!route || available.has(route.id)) return;
          failure = undefined;
        } catch (error) {
          available.clear();
          last = 0;
          if (!(error instanceof VastCatalogUnavailable)) throw error;
          failure = error;
        }
      }
      if (failure) {
        // Reject malformed input even when the bridge cannot report capabilities.
        if (request && route) prepare(request, route.model, !standalone || pool!.vision, schema);
        throw failure;
      }
    },
    catalog() {
      // Listing refreshes in the background. Only quote() requires a fresh snapshot.
      return routes.filter(x => available.has(x.id)).map(({ id, model }) => ({
        id, name: names[model] + " · Mycellios", owned_by: "mycellios", modality: "text", processing: "external",
        pricing: { currency: "credits", serviceFeeBasisPoints: 400, unit: "token", input: "0.00000005", output: "0.0000002" },
        ...(standalone ? {
          context_length: pool!.context - contextMargin,
          max_input_tokens: pool!.context - contextMargin - 4096 - 4096,
          max_output_tokens: 4096,
        } : vastLimits(model, vision)),
        ...((standalone || model === "muse") && vision ? { input_modalities: ["text", "image"] } : {}),
      }));
    },
    quote(request, account) {
      const route = routes.find(x => x.id === request.model);
      if (!route || !available.has(route.id) || Date.now() - last >= 5000 || !account) throw new Error("managed_model_unavailable");
      const { body, bytes } = prepare(request, route.model, vision, schema);
      // Reserve for visual tokens rather than the base64 transport size.
      const images = imageCount(body.messages);
      const estimated = images ? Buffer.byteLength(JSON.stringify({
        ...body, messages: body.messages.map(m => Array.isArray(m.content)
          ? { ...m, content: m.content.filter(p => p.type === "text") } : m),
      })) + images * 1056 : bytes;
      const cacheEnabled = conversationCache;
      const limit = standalone ? pool!.context : contextFor(route.model, vision);
      const required = estimated + 4096 + body.messages.length * 64 + body.max_tokens + contextMargin;
      const measure = standalone && !images && required > limit && limit === SharedMuse.longContext;
      if (standalone && ((required > limit && !measure) || body.max_tokens > 4096)) throw new Error("managed_request_invalid");
      const maximumUsd = vastPrice(measure ? limit - body.max_tokens : Math.min(limit - contextMargin - body.max_tokens, estimated + 4096 + body.messages.length * 64), body.max_tokens);
      return {
        body, maximumUsd, maximumMicrounits: managedCharge(maximumUsd).totalMicrounits,
        expiresAt: Date.now() + 60_000,
        // Only a pinned, operator-selected pool can quote without supplier funding.
        ...(standalone && pool?.dedicated
          ? { provider: "salad-muse", billingContext: { notice: vastVersion, pool: "salad-muse" } }
          : { billingContext: { notice: vastVersion } }),
        authorize: () => requireConsent(account),
        async run(chunk, _submitted, hint, client) {
          try { await requireConsent(account); }
          catch { throw Object.assign(new Error("managed_vast_consent_required"), { notSubmitted: true }); }
          // After dispatch only the worker deadline applies: retain the receipt on disconnect.
          if (client?.aborted) throw Object.assign(new Error("managed_client_disconnected"), { notSubmitted: true });
          // Unpaid calls have no receipt to protect: bound them and stop with the client.
          const deadline = AbortSignal.timeout(unpaidDeadlineMs ?? 4 * 3600000);
          const signal = unpaidDeadlineMs && client ? AbortSignal.any([client, deadline]) : deadline;
          // The private account bridge forwards JSON but strips custom headers.
          const payload = !images && cacheEnabled && route.model === "muse" && typeof hint === "string" && digest.safeParse(hint).success
            ? { ...body, prompt_cache_key: mac(JSON.stringify(["muse", account, hint])) } : body;
          const shared = pool && !unpaidDeadlineMs && (!images || pool.vision) && route.model === pool.model
            && (standalone || pool.choose(required));
          if (measure) {
            await pool!.checkLongPrompt(body, body.max_tokens, signal);
            if (client?.aborted) throw Object.assign(new Error("managed_client_disconnected"), { notSubmitted: true });
            try { await requireConsent(account); }
            catch { throw Object.assign(new Error("managed_vast_consent_required"), { notSubmitted: true }); }
          }
          const r = shared ? await pool.run(body, signal) : await transport(base + "chat/completions", {
            method: "POST", headers: headers(account), signal, redirect: "error", body: JSON.stringify(payload),
          });
          if ([400,401,403,413,429].includes(r.status)) {
            await r.body?.cancel();
            const code = unpaidDeadlineMs && r.status === 429 ? "managed_free_tier_exhausted" : "managed_request_refused";
            throw Object.assign(new Error(code), { notSubmitted: true, status: r.status });
          }
          // Client delivery is best effort. Keep consuming the paid stream through its receipt.
          const detach = () => { chunk = undefined; };
          const response = await readManagedTextStream(r, signal, JSON.parse, route.id, value => {
            if (!chunk || client?.aborted) return;
            try { void Promise.resolve(chunk(value)).catch(detach); }
            catch { detach(); }
          });
          const usage = z.object({ prompt_tokens: z.int().positive(), completion_tokens: z.int().nonnegative() }).parse(response.usage);
          const inputTokens = usage.prompt_tokens, outputTokens = usage.completion_tokens;
          if (outputTokens > body.max_tokens || inputTokens + outputTokens > (shared && !standalone ? SharedMuse.context : limit))
            throw new Error("managed_usage_invalid");
          return { response, receiptId: (shared ? "salad:" : "vast:") + response.id, inputTokens, outputTokens, usd: vastPrice(inputTokens, outputTokens) };
        },
      };
    },
  };
}

export async function visibleModels<T extends {id:string}>(models:T[], id:string | null,
  consent?:Pick<VastConsent,"accepted"> | null, demoModel?:string) {
  if (!id || /^(guest|demo):/.test(id)) models = models.filter(m => !isDirectFree(m.id));
  if (id?.startsWith("demo:")) return models.filter(m => !isVast(m.id) && m.id === demoModel);
  const needsConsent = (model:string) => isVast(model) || model === DIRECT_MUSE;
  if (!models.some(m => needsConsent(m.id)) || (id && await consent?.accepted(id))) return models;
  return models.filter(m => !needsConsent(m.id));
}
