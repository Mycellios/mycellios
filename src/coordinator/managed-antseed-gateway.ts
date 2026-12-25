import { randomUUID } from "node:crypto";
import { setTimeout as receiptDelay } from "node:timers/promises";
import type { ManagedCatalogDiscovery, ManagedModel } from "../contracts/managed-provider.js";
import { MANAGED_FREE_TEXT_MAX_REQUEST_BYTES, MANAGED_TEXT_MAX_REQUEST_BYTES, managedTextLimits } from "../contracts/managed-provider.js";
import { managedCharge, markedUpUnitPrice, tokenCost, usdAtoms } from "../economy/managed-pricing.js";
import { MANAGED_MODEL_PREFIX, parseManagedProviderJson, type ManagedTextRequest, type ManagedTextResult } from "./managed-openrouter.js";
import { KOKORO_MODEL, MANAGED_KOKORO_MODEL, KOKORO_ANTSEED_PRICE_CAP, KOKORO_MAX_CREDIT_MICROUNITS, MAX_SPEECH_RESPONSE_BYTES, resolveSpeechOptions, verifiedSpeechEnvelope } from "../contracts/speech.js";
import { readManagedTextStream } from "./managed-text-stream.js";
import { FREE_PROBE_REQUEST, FreeOfferCooldown, FreeOfferProbes, compareFreeRoutes, freeAllowanceRefusal, freeOfferLimits,
  freeOfferSignals, freeOfferStakersOnly, freeProbePassed, freeRequestFits, freeTextLimits, freeRouteModel, freeRoutePool,
  marketReferencePrices, pickFreeRoute, freeRefusalRetries, FREE_RESERVE_SELLERS, FREE_ROUTE_ID,
  type FreeOfferSignals, type FreeRefusal } from "./managed-free-offers.js";

const TTL = 60_000;
const KOKORO_SELLER = "5bebb66821636713c01d59c74b59370f7c9ea1c9";
const ALTERNATE_MODEL_IDS = [
  ["deepseek-v4.1-flash", "deepseek-v4-1-flash", "deepseek/deepseek-v4.1-flash"],
  ["deepseek-v4.1-flash-1017", "deepseek-v4-1-flash-1017"],
  ["gemini-3.1-flash-lite", "gemini-3-1-flash-lite"],
  ["gemini-3.1-pro", "gemini-3-1-pro"],
];
const INPUT_CAP = "0.0000005", OUTPUT_CAP = "0.000001";
const object = (v: unknown): Record<string, any> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("antseed_gateway_response_invalid");
  return v as Record<string, any>;
};
interface Offer { public: ManagedModel; seller: string; provider: string; context: number; output: number;
  service?: string; inputCap?: string; outputCap?: string; inputMillion?: string; outputMillion?: string;
  /** Exact-zero generic offer, sized by its own window, with its published recommendation signals. */
  free?: boolean; signals?: FreeOfferSignals | null }
function priceBound(value: unknown) {
  if (typeof value !== "string") throw new Error("antseed_price_invalid");
  const micros = (usdAtoms(value) + 999_999_999_999n) / 1_000_000_000_000n;
  if (micros > 1_000_000_000_000n) throw new Error("antseed_price_invalid");
  const decimal = (scale: number) => `${micros / 10n ** BigInt(scale)}.${(micros % 10n ** BigInt(scale)).toString().padStart(scale,"0")}`.replace(/\.?0+$/, "");
  return { million: decimal(6), token: decimal(12) };
}
export interface AntseedGatewayQuote {
  offer: Offer; body: Record<string, unknown> & {max_tokens: number}; maximumUsd: string;
  maximumMicrounits: number; fundingCostBasisPoints: number; expiresAt: number; billingContext: unknown;
  /** The caller's request, so a free seller's refusal can be quoted again on another free route. */
  request: ManagedTextRequest;
}
interface Job {
  kind: "antseed-gateway-v1"; keyId: string; nonce: string; offer: Offer; tag?: string;
  response?: Record<string, any>;
}

class GatewayRejection extends Error {
  constructor(readonly status: number, readonly tag: string | null, readonly seller: string | null) {
    super("managed_upstream_unavailable");
  }
}

/** Gateway API keys are not buyer control secrets. Use the key's own scoped ledger session.
 * The operator must qualify the deployed deepseek-bounded-v1 gateway price/usage guard.
 * Other models remain discovery-only until their maximum invoice is enforceable upstream. */
export class ManagedAntseedGateway {
  readonly provider = "antseed-gateway";
  private readonly base: string;
  private session: {cookie: string; keyId: string; until: number} | undefined;
  private signingIn: Promise<{cookie: string; keyId: string; until: number}> | undefined;
  private refreshedAt = 0;
  private refreshing: Promise<void> | undefined;
  private offers = new Map<string, Offer>();
  /** Other free sellers of each free model, best first, promoted when the current one refuses. */
  private reserves = new Map<string, Offer[]>();
  private discovered: ManagedCatalogDiscovery[] = [];
  private readonly cooldown = new FreeOfferCooldown();
  private readonly probes = new FreeOfferProbes();
  /** The Free alias and its probes serve only web guests (`guest:` accounts) in the coordinator;
   * registered accounts use the native backend. The router enforces this; a caller-supplied
   * non-guest account is refused here as well. Direct callers without an account keep the
   * adapter's historical behaviour (internal refusal retries pass no account). */
  guestFreeAlias = true;
  constructor(private readonly key: string, base: string, private readonly allowed: readonly string[],
    private readonly funding: number | null = null, private readonly transport: typeof fetch = fetch,
    private readonly contract = "") {
    const url = new URL(base);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
      || url.username || url.password || url.search || url.hash || !/^antseed_[A-Za-z0-9_-]{24,200}$/.test(key)
      || !allowed.length || (allowed.includes("*") && allowed.length !== 1) || !["deepseek-bounded-v1", "token-bounded-v2"].includes(contract))
      throw new Error("managed_antseed_gateway_configuration_invalid");
    this.base = url.href.replace(/\/+$/, "");
    if (funding !== null) managedCharge("0", funding);
  }
  private async request(path: string, signal: AbortSignal, init: RequestInit = {}) {
    const r = await this.transport(this.base + path, {...init, signal, redirect: "error"});
    if (!r.ok) {
      if (r.status === 401 || r.status === 403) this.session = undefined;
      const refusal = await freeAllowanceRefusal(r);
      if (refusal) throw Object.assign(new Error("managed_free_tier_exhausted"), {refusal});
      await r.body?.cancel().catch(() => {});
      if (path === "/v1/chat/completions" && [402, 413, 429].includes(r.status))
        throw new GatewayRejection(r.status, r.headers.get("x-antseed-gateway-tag"), r.headers.get("x-antseed-peer-id"));
      throw new Error("managed_upstream_unavailable");
    }
    return r;
  }
  private async json(r: Response, signal: AbortSignal, maximum = 8_388_608) {
    const reader = r.body?.getReader(); if (!reader) throw new Error("antseed_response_missing");
    const chunks: Uint8Array[] = []; let size = 0;
    try {
      for (;;) {
        signal.throwIfAborted(); const value = await reader.read(); if (value.done) break;
        size += value.value.length; if (size > maximum) throw new Error("antseed_response_too_large"); chunks.push(value.value);
      }
      return object(parseManagedProviderJson(Buffer.concat(chunks).toString("utf8"),
        ["inputUsdPerMillion", "cachedInputUsdPerMillion", "outputUsdPerMillion"]));
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  }
  private async authenticate(signal: AbortSignal) {
    if (this.session && this.session.until > Date.now()) return this.session;
    this.signingIn ??= (async () => {
      // Authentication creates a key-scoped session, never a model execution or an admin token.
      const r = await this.request("/console/api/auth/api-key", signal, {method: "POST",
        headers: {"content-type": "application/json", "x-antseed-console": "1"}, body: JSON.stringify({key: this.key})});
      const cookies = r.headers.getSetCookie().map(c => c.split(";")[0]!).filter(c => /^[A-Za-z0-9_-]+=[A-Za-z0-9_-]+$/.test(c));
      const auth = await this.json(r, signal, 65536), keyId = auth.me?.key?.id;
      if (auth.kind !== "key" || typeof keyId !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(keyId) || cookies.length !== 1)
        throw new Error("antseed_scoped_receipts_required");
      return this.session = {cookie: cookies[0]!, keyId, until: Date.now() + 300_000};
    })().finally(() => {this.signingIn = undefined;});
    return this.signingIn;
  }
  private async receipts(nonce: string, signal: AbortSignal) {
    const auth = await this.authenticate(signal);
    const result = await this.json(await this.request("/console/api/requests?q=" + encodeURIComponent(nonce) + "&limit=2",
      signal, {headers: {cookie: auth.cookie}}), signal, 65536);
    if (!Array.isArray(result.requests) || result.requests.length > 2 || result.nextBefore)
      throw new Error("antseed_receipts_ambiguous");
    return {keyId: auth.keyId, requests: result.requests};
  }
  async refresh() {
    const signal = AbortSignal.timeout(12_000);
    await this.receipts("mycellios-preflight-" + randomUUID(), signal);
    const response = await this.request("/v1/models", signal, {headers: {authorization: "Bearer " + this.key}});
    if (this.contract === "token-bounded-v2" && response.headers.get("x-mycellios-cost-contract") !== this.contract) {
      await response.body?.cancel(); throw new Error("antseed_cost_contract_unavailable");
    }
    const kokoroBounded = response.headers.get("x-mycellios-speech-cost-contract") === "kokoro-v1";
    const data = await this.json(response, signal);
    if (!Array.isArray(data.data) || data.data.length > 10000) throw new Error("antseed_catalog_invalid");
    const hasLiteralDeepseek = data.data.some(v => v?.id === "deepseek-v4-flash");
    const market = marketReferencePrices(data.data);
    const offers = new Map<string, Offer>(), reserves = new Map<string, Offer[]>();
    const discovered: ManagedCatalogDiscovery[] = [], seen = new Set<string>();
    for (const raw of data.data) {
      try {
        const row = object(raw);
        // Discovery may name the same group with its vendor namespace. The
        // selected peer must still advertise the exact bounded service below.
        const modelId = row.id === "deepseek/deepseek-v4-flash" ? "deepseek-v4-flash" : row.id;
        if (row.id !== modelId && hasLiteralDeepseek) continue;
        if (typeof row.id !== "string" || !/^[A-Za-z0-9._:/-]{1,180}$/.test(row.id)
          || (!this.allowed.includes("*") && !this.allowed.includes(row.id) && !this.allowed.includes(modelId))) continue;
        const prefix = MANAGED_MODEL_PREFIX + "antseed/";
        const publicId = prefix + modelId;
        const aliases = ALTERNATE_MODEL_IDS.find(ids => ids.includes(modelId))
          ?.filter(id => id !== modelId).map(id => prefix + id);
        if (seen.has(publicId)) {
          offers.delete(publicId); const prior = discovered.find(r => r.id === publicId);
          if (prior) {prior.available = false; prior.reason = "duplicate_model"; prior.pricing = null;} continue;
        }
        seen.add(publicId);
        const entry: ManagedCatalogDiscovery = {id: publicId, name: typeof row.name === "string" ? row.name.slice(0, 200) : row.id,
          inputModalities: ["text"], outputModalities: [typeof row.type === "string" ? row.type : "unknown"],
          available: false, reason: "cost_contract_not_qualified", provider: "Mycellios", processing: "external", pricing: null};
        discovered.push(entry);
        // This deployment enforces these caps ONLY for the exact text DeepSeek route.
        const generic = this.contract === "token-bounded-v2";
        const speech = modelId === KOKORO_MODEL;
        if (speech && (!generic || !kokoroBounded)) continue;
        if ((!generic && modelId !== "deepseek-v4-flash") || row.type !== "text" || !Array.isArray(row.peers) || row.peers.length > 1000) continue;
        if (this.funding === null) {entry.reason = "funding_cost_not_configured"; continue;}
        const candidates: (Offer & {quality: number; free: boolean; signals: FreeOfferSignals | null})[] = [];
        for (const rawPeer of row.peers) {
          try {
            const p = object(rawPeer);
            if (typeof p.peerId !== "string" || !/^[a-f0-9]{40}$/.test(p.peerId)
              || (generic ? typeof p.serviceId !== "string" || !/^[A-Za-z0-9._:/-]{1,180}$/.test(p.serviceId) : p.serviceId !== "deepseek-v4-flash")
              || (generic ? typeof p.provider !== "string" || !/^[A-Za-z0-9._-]{1,100}$/.test(p.provider) : p.provider !== "openai") || p.type !== "text" || p.unitBillingModels !== undefined
              || (generic && p.allowed === false)
              || !Array.isArray(p.protocols) || !p.protocols.includes("openai-chat-completions")) continue;
            // Exact-zero generic offers cannot charge, so missing capabilities get conservative
            // assumptions; staked-only pools and recently exhausted sellers would only refuse.
            if (speech && (p.serviceId !== KOKORO_MODEL || p.provider !== "openai"
              || p.peerId !== KOKORO_SELLER)) continue;
            const free = !speech && generic && [p.inputUsdPerMillion, p.cachedInputUsdPerMillion ?? p.inputUsdPerMillion, p.outputUsdPerMillion]
              .every(v => typeof v === "string" && /^[0-9.]+$/.test(v) && usdAtoms(v) === 0n);
            let context: number, maxOutput: number, signals: FreeOfferSignals | null = null;
            if (speech) {
              const caps = object(p.capabilities);
              if (!Array.isArray(caps.inputs) || !caps.inputs.includes("text")
                || !Array.isArray(caps.outputs) || !caps.outputs.includes("audio")
                || !Array.isArray(caps.supportedParameters)
                || !["language", "voice", "speed"].every(key => caps.supportedParameters.includes(key))) continue;
              context = 512;
              maxOutput = 1;
            } else if (free) {
              if (freeOfferStakersOnly(p) || this.cooldown.blocked(p.peerId, p.serviceId)) continue;
              const limits = freeOfferLimits(p); if (!limits) continue;
              ({context, maxOutput} = limits); signals = freeOfferSignals(p, row, context, market);
            } else {
              const caps = object(p.capabilities);
              if ((generic && caps.toolUse !== true)
                || !Array.isArray(caps.inputs) || (generic ? !caps.inputs.includes("text") : caps.inputs.length !== 1 || caps.inputs[0] !== "text")
                || !Array.isArray(caps.outputs) || caps.outputs.length !== 1 || caps.outputs[0] !== "text"
                || !Number.isSafeInteger(caps.contextWindow) || caps.contextWindow < 16384
                || !Number.isSafeInteger(caps.maxOutputTokens) || caps.maxOutputTokens < 1) continue;
              context = caps.contextWindow; maxOutput = Math.min(8192, caps.maxOutputTokens);
            }
            let inputCap = INPUT_CAP, outputCap = OUTPUT_CAP;
            let inputMillion = "0.5", outputMillion = "1";
            if (generic) {
              const input = priceBound(p.inputUsdPerMillion), cached = priceBound(p.cachedInputUsdPerMillion ?? p.inputUsdPerMillion), output = priceBound(p.outputUsdPerMillion);
              const maximum = usdAtoms(input.million) >= usdAtoms(cached.million) ? input : cached;
              if (speech && (usdAtoms(maximum.million) > usdAtoms(KOKORO_ANTSEED_PRICE_CAP) || usdAtoms(output.million) !== 0n)) continue;
              inputCap = maximum.token; outputCap = output.token; inputMillion = maximum.million; outputMillion = output.million;
            } else for (const [value, maximum] of [[p.inputUsdPerMillion, "0.5"], [p.cachedInputUsdPerMillion ?? p.inputUsdPerMillion, "0.5"], [p.outputUsdPerMillion, "1"]]) {
              if (typeof value !== "string" || usdAtoms(value) > usdAtoms(maximum)) throw new Error("antseed_price_invalid");
            }
            // Rank only already-qualified offers. Effective reputation includes the
            // gateway's availability penalties; an arbitrary peer id says nothing
            // about its ability to answer. Missing/invalid scores carry no trust.
            const score = p.effectiveReputationScore;
            const quality = typeof score === "number" && Number.isFinite(score) && score >= 0 && score <= 100 ? score : 0;
            candidates.push({quality, free, signals, seller: p.peerId, provider: p.provider, context, output: maxOutput,
              service: p.serviceId, inputCap, outputCap, inputMillion, outputMillion,
              public: {id: publicId, ...(aliases ? {aliases} : {}), name: entry.name, owned_by: "mycellios", processing: "external", modality: speech ? "speech" : "text",
                pricing: {currency: "credits", unit: "token", serviceFeeBasisPoints: 400, fundingCostBasisPoints: this.funding,
                  input: markedUpUnitPrice(inputCap, this.funding), output: markedUpUnitPrice(outputCap, this.funding), estimate: "maximum"}}});
          } catch { /* Unpriced or unsupported offers cannot spend platform funds. */ }
        }
        // A free seller precedes paid ones for the same model (one that fails its probe rests);
        // among free sellers the probed and eligible lead, otherwise reputation decides.
        candidates.sort((a, b) => Number(b.free) - Number(a.free) || (a.free && b.free ? compareFreeRoutes(a, b, this.probes) : 0)
          || b.quality - a.quality || a.seller.localeCompare(b.seller));
        // Overhead covers the quote allowance with the 256-message maximum framing.
        const sized = ({quality: _quality, ...offer}: typeof candidates[number]): Offer => ({...offer, public: {...offer.public,
          ...(offer.free ? freeTextLimits(offer.context, offer.output) : managedTextLimits(offer.context, offer.output, 8192 + 256 * 64))}});
        if (candidates[0]) {
          const offer = sized(candidates[0]);
          offers.set(publicId, offer); entry.available = true; entry.reason = "ready"; entry.pricing = offer.public.pricing;
          if (offer.free) reserves.set(publicId, candidates.slice(1).filter(c => c.free).slice(0, FREE_RESERVE_SELLERS).map(sized));
        }
      } catch { /* Invalid discovery entries cannot authorize spend. */ }
    }
    // Automatic discovery applies the buyer's recommendation floor. The qualified
    // dedicated Kokoro route is a fixed pin and is still admitted by the buyer's
    // policy for explicit requests. The gateway enforces both price caps at dispatch.
    if (!seen.has(MANAGED_KOKORO_MODEL) && kokoroBounded && this.contract === "token-bounded-v2"
      && this.funding !== null && (this.allowed.includes("*") || this.allowed.includes(KOKORO_MODEL))) {
      const price = priceBound(KOKORO_ANTSEED_PRICE_CAP);
      offers.set(MANAGED_KOKORO_MODEL, {
        seller: KOKORO_SELLER, provider: "openai", service: KOKORO_MODEL, context: 512, output: 1,
        inputCap: price.token, inputMillion: price.million, outputCap: "0", outputMillion: "0",
        public: {
          id: MANAGED_KOKORO_MODEL, name: "Kokoro", modality: "speech", owned_by: "mycellios", processing: "external",
          pricing: { currency: "credits", unit: "token", serviceFeeBasisPoints: 400, fundingCostBasisPoints: this.funding,
            input: markedUpUnitPrice(price.token, this.funding), output: "0", estimate: "maximum" },
        },
      });
    }
    this.offers = offers; this.reserves = reserves; this.discovered = discovered; this.refreshedAt = Date.now();
    this.qualifyFreeRoutes();
  }
  /** Background tool-call probes of the strongest free routes; the catalog never waits for them. */
  private qualifyFreeRoutes() {
    if (!this.guestFreeAlias) return;
    void this.probes.run(this.probes.due(this.offers.values()), offer => this.probe(offer));
  }
  /** One zero-bounded tool call. A refusal rests the seller; a wrong answer is never recommended. */
  private async probe(offer: Offer) {
    if (!offer.free || !offer.signals) return;
    const started = Date.now(), signal = AbortSignal.timeout(30_000);
    try {
      const r = await this.request("/v1/chat/completions", signal, {method: "POST",
        headers: {authorization: "Bearer " + this.key, "content-type": "application/json",
          "x-antseed-end-user": "mycellios-probe-" + randomUUID(), "x-antseed-provider": offer.provider},
        body: JSON.stringify({...FREE_PROBE_REQUEST, model: offer.seller + "@" + offer.service,
          mycellios_cost_bounds: {version: 2, input: "0", output: "0"}})});
      const passed = freeProbePassed(await this.json(r, signal, 1_048_576));
      this.probes.record(offer.signals.key, passed, Date.now() - started);
      // A seller that cannot call tools rests, so the next refresh tries another seller of this model.
      if (!passed) this.retire(offer, "exhausted");
    } catch (error) {
      this.probes.record(offer.signals.key, false, Date.now() - started);
      const refusal = (error as {refusal?: FreeRefusal}).refusal;
      this.retire(offer, refusal ?? "exhausted");
    }
  }
  async ensureFresh() {
    if (Date.now() - this.refreshedAt < TTL) return;
    this.refreshing ??= this.refresh().finally(() => {this.refreshing = undefined;}); await this.refreshing;
  }
  catalog(): ManagedModel[] {
    if (Date.now() - this.refreshedAt >= TTL) return [];
    const free = !this.guestFreeAlias || this.funding === null ? null : freeRouteModel(freeRoutePool(this.offers.values(), this.probes), this.funding);
    return [...[...this.offers.values()].map(o => o.public), ...(free ? [free] : [])];
  }
  /** A concrete route, or for the stable free model the pool route this conversation maps to. */
  private route(model: string, request: ManagedTextRequest) {
    if (Date.now() - this.refreshedAt >= TTL) return undefined;
    return model === FREE_ROUTE_ID && this.guestFreeAlias ? pickFreeRoute(freeRoutePool(this.offers.values(), this.probes), request) : this.offers.get(model);
  }
  inventory() {return this.discovered.map(row => ({...row, available: Date.now() - this.refreshedAt < TTL && row.available}));}
  quote(request: ManagedTextRequest, accountId?: string): AntseedGatewayQuote {
    if (request.model === FREE_ROUTE_ID && accountId !== undefined && !accountId.startsWith("guest:"))
      throw new Error("managed_model_unavailable");
    const offer = this.route(request.model, request);
    if (!offer || this.funding === null) throw new Error("managed_model_unavailable");
    const fields = new Set(["model", "messages", "max_tokens", "stream", "store", "temperature", "top_p", "stop", "tools", "tool_choice", "parallel_tool_calls", "response_format"]);
    const speech = offer.public.modality === "speech";
    if (speech) for (const field of ["language", "voice", "speed"]) fields.add(field);
    if (Object.keys(request).some(k => !fields.has(k)) || (request.stream !== undefined && typeof request.stream !== "boolean")
      || (request.store !== undefined && request.store !== false)) throw new Error("managed_request_unsupported");
    if (!Array.isArray(request.messages) || !request.messages.length || request.messages.length > 256) throw new Error("managed_messages_invalid");
    for (const value of request.messages) {
      const m = object(value);
      if (!["system", "developer", "user", "assistant", "tool"].includes(m.role)
        || (typeof m.content !== "string" && !(m.content === null && Array.isArray(m.tool_calls)))
        || Object.keys(m).some(k => !["role", "content", "name", "tool_calls", "tool_call_id"].includes(k))) throw new Error("managed_text_only");
    }
    if (speech) {
      const message = object(request.messages[0]);
      if (request.messages.length !== 1 || message.role !== "user" || typeof message.content !== "string"
        || message.content !== message.content.trim() || !message.content || message.content.length > 400
        || Object.keys(message).length !== 2 || request.stream !== false || request.max_tokens !== 1
        || Object.keys(request).some(key => !["model", "messages", "stream", "max_tokens", "store", "language", "voice", "speed"].includes(key)))
        throw new Error("managed_request_unsupported");
      const options = resolveSpeechOptions({
        language: typeof request.language === "string" ? request.language : undefined,
        voice: typeof request.voice === "string" ? request.voice : undefined,
        speed: typeof request.speed === "number" ? request.speed : undefined,
      });
      if (request.language !== options.language || request.voice !== options.voice || request.speed !== options.speed)
        throw new Error("managed_request_unsupported");
    }
    if (request.tools !== undefined && (!Array.isArray(request.tools) || request.tools.length > 128 || request.tools.some(raw => {
      const t = object(raw), fn = object(t.function); return t.type !== "function" || typeof fn.name !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(fn.name);
    }))) throw new Error("managed_server_tools_not_allowed");
    const output = request.max_tokens ?? Math.min(256, offer.output);
    if (!Number.isSafeInteger(output) || output < 1 || output > offer.output) throw new Error("managed_request_too_large");
    const {store: _store, ...forwarded} = request;
    // The Kokoro service uses a strict speech schema behind the chat transport.
    const body = {...forwarded, model: offer.seller + "@" + (offer.service ?? "deepseek-v4-flash"),
      ...(speech ? {} : {store: false}), max_tokens: output,
      ...(request.stream ? {stream_options: {include_usage: true}} : {})};
    const bytes = Buffer.byteLength(JSON.stringify(body)), inputBound = bytes + 8192 + request.messages.length * 64;
    const fits = speech || (offer.free ? freeRequestFits(bytes, output, offer.context) : inputBound + output <= offer.context);
    if (bytes > (offer.free ? MANAGED_FREE_TEXT_MAX_REQUEST_BYTES : MANAGED_TEXT_MAX_REQUEST_BYTES) || !fits) throw new Error("managed_request_too_large");
    // The gateway rounds its own upper bound to USDC micro-units. Cover that ceil as well.
    const rawUsd = tokenCost(offer.inputCap ?? INPUT_CAP, offer.outputCap ?? OUTPUT_CAP, inputBound, output);
    const micro = managedCharge(rawUsd, 0).upstreamMicrounits;
    const maximumUsd = tokenCost("0.000001", "0", micro, 0);
    const maximumMicrounits = managedCharge(maximumUsd, this.funding).totalMicrounits;
    if (speech && maximumMicrounits > KOKORO_MAX_CREDIT_MICROUNITS) throw new Error("managed_user_budget_exceeded");
    return {offer, request, body: this.contract === "token-bounded-v2" ? {...body, mycellios_cost_bounds: {version: 2, input: offer.inputMillion!, output: offer.outputMillion!}} : body, maximumUsd, maximumMicrounits,
      fundingCostBasisPoints: this.funding, expiresAt: this.refreshedAt + TTL,
      billingContext: {contract: this.contract, seller: offer.seller, provider: offer.provider,
        input: offer.inputCap ?? INPUT_CAP, output: offer.outputCap ?? OUTPUT_CAP, keyId: this.session?.keyId}};
  }
  async execute(quote: AntseedGatewayQuote, chunk?: (v: Record<string, unknown>) => void, submitted?: (job: unknown) => Promise<void>, options?: unknown): Promise<ManagedTextResult> {
    if (!submitted || quote.expiresAt <= Date.now()) throw new Error("managed_quote_expired");
    const signal = AbortSignal.timeout(120_000), auth = await this.authenticate(signal), retries = freeRefusalRetries(options);
    if ((quote.billingContext as any).keyId !== auth.keyId) throw new Error("antseed_payer_changed");
    let q = quote, job!: Job, r!: Response;
    for (let attempt = 0; ; attempt++) {
      job = {kind: "antseed-gateway-v1", keyId: auth.keyId, nonce: "mycellios-" + randomUUID(), offer: q.offer};
      await submitted(job); // Durable intent before the single potentially billable POST.
      try {
        r = await this.request("/v1/chat/completions", signal, {method: "POST",
          headers: {authorization: "Bearer " + this.key, "content-type": "application/json", "x-antseed-end-user": job.nonce,
            "x-antseed-provider": q.offer.provider}, body: JSON.stringify(q.body)});
        break;
      } catch (error) {
        const next = this.afterFreeRefusal(q, error, attempt, retries);
        if (!next || (next.billingContext as any).keyId !== auth.keyId) {
          if (error instanceof GatewayRejection && q.offer.public.modality !== "speech"
            && await this.confirmRejection(job, error, signal).catch(() => false))
            throw Object.assign(new Error("managed_request_refused"), {notSubmitted: true, status: error.status});
          throw error;
        }
        q = next;
      }
    }
    const tag = r.headers.get("x-antseed-gateway-tag"), seller = r.headers.get("x-antseed-peer-id");
    if ((tag !== null && !/^gw_[a-f0-9-]{36}$/.test(tag)) || seller !== q.offer.seller) {await r.body?.cancel(); throw new Error("antseed_attribution_missing");}
    // Gateway 0.1.196 forwards the seller header but omits its own request tag.
    // Its authenticated key-scoped ledger still binds our durable unique nonce.
    // Preserve the answer; billing below must resolve exactly one matching tag.
    if (tag !== null) {job.tag = tag; await submitted(job);}
    const speech = q.offer.public.modality === "speech";
    if (speech && (r.headers.get("x-mycellios-cost-contract") !== this.contract
      || r.headers.get("x-mycellios-speech-cost-contract") !== "kokoro-v1")) {
      await r.body?.cancel();
      throw new Error("antseed_cost_contract_unavailable");
    }
    const value = object(q.body.stream ? await readManagedTextStream(r, signal, parseManagedProviderJson, q.offer.public.id, chunk, true) : await this.json(r, signal, speech ? MAX_SPEECH_RESPONSE_BYTES : 4_194_304));
    const usage = object(value.usage);
    if (typeof value.id !== "string" || !value.id || !Array.isArray(value.choices) || value.choices.length !== 1
      || ![usage.prompt_tokens, usage.completion_tokens].every(n => Number.isSafeInteger(n) && n >= 0)
      || usage.completion_tokens > q.body.max_tokens) throw new Error("antseed_usage_missing");
    if (speech) {
      const choice = object(value.choices[0]);
      const text = object(q.request.messages[0]).content;
      if (choice.finish_reason !== "stop" || usage.completion_tokens !== 0 || typeof choice.message?.content !== "string")
        throw new Error("invalid_antseed_speech");
      const options = resolveSpeechOptions({ language: String(q.body.language), voice: String(q.body.voice), speed: Number(q.body.speed) });
      verifiedSpeechEnvelope(choice.message.content, text, options);
    }
    job.response = {id: value.id, object: "chat.completion", created: Math.floor(Date.now() / 1000), model: q.offer.public.id,
      choices: value.choices, usage: {prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens,
        total_tokens: usage.prompt_tokens + usage.completion_tokens}};
    await submitted(job);
    // The signed spend feed may follow the final token frame. Wait briefly using
    // receipt GETs only, under the same execution deadline; never repeat the POST.
    for (const delay of [0, 100, 200, 400, 800, 1600, 3200]) {
      if (delay) await receiptDelay(delay, undefined, {signal});
      const result = await this.recover(job, signal); if (result) return result;
    }
    throw new Error("antseed_receipt_pending");
  }
  /**
   * A free seller's explicit allowance refusal (HTTP 429) means it did no work and charged nothing.
   * Rest it and, a bounded number of times, quote the same request again: on a reserve seller of the
   * same model, or for the stable free model on another pool route. Only another exact-zero route
   * qualifies; any other failure, and any priced route, is never retried.
   */
  private afterFreeRefusal(q: AntseedGatewayQuote, error: unknown, attempt: number, retries: number): AntseedGatewayQuote | undefined {
    const refusal = (error as {refusal?: FreeRefusal}).refusal;
    if (!q.offer.free || !refusal) return undefined;
    this.retire(q.offer, refusal);
    if (attempt >= retries) return undefined;
    try {
      const next = this.quote(q.request);
      return next.offer.free && next.maximumMicrounits === 0 ? next : undefined;
    } catch { return undefined; }
  }
  /** The seller refused before any work: rest it and promote a reserve seller of the same model. */
  private retire(offer: Offer, refusal: FreeRefusal) {
    this.cooldown.block(offer.seller, offer.service ?? "", refusal);
    const id = offer.public.id, current = this.offers.get(id);
    if (current?.seller !== offer.seller || current.service !== offer.service) return;
    const reserves = (this.reserves.get(id) ?? []).filter(o => !this.cooldown.blocked(o.seller, o.service ?? ""));
    const next = reserves.shift();
    this.reserves.set(id, reserves);
    if (!next) { this.offers.delete(id); return; }
    this.offers.set(id, next);
    this.qualifyFreeRoutes();
  }
  // Only a final scoped refusal can release a hold. Missing spend alone is inconclusive.
  private async confirmRejection(job: Job, error: GatewayRejection, signal: AbortSignal): Promise<boolean> {
    if (error.seller !== null && error.seller !== job.offer.seller) return false;
    // A refusal can reach us before the ledger finishes indexing it.
    // Retry reads only. Conflicting identities and ambiguous evidence fail closed.
    let row;
    for (const delay of [0, 100, 200, 400, 800, 1600, 3200]) {
      if (delay) await receiptDelay(delay, undefined, {signal});
      try {
        row = await this.matchedReceipt(job, signal, true);
      } catch (cause) {
        if (cause instanceof TypeError || (cause instanceof Error && cause.message === "managed_upstream_unavailable")) continue;
        throw cause;
      }
      if (row && row.finishedAt && row.costPending !== true) break;
    }
    if (!row || signal.aborted || (error.tag !== null && error.tag !== row.tag)
      || row.status !== error.status || !row.finishedAt || (row.costPending !== undefined && row.costPending !== false)
      || row.spent !== null || row.inputTokens !== 0 || row.cachedInputTokens !== 0 || row.outputTokens !== 0) return false;
    switch (row.status) {
      case 402: return row.errorCode === "antseed_buyer_fault" && typeof row.errorMessage === "string"
        && row.errorMessage.startsWith("You are out of Antseed credits for this request.");
      case 413: return row.errorCode === "request_too_large";
      case 429: return ["seller_busy", "rate_limit_exceeded", "upstream_rate_limited"].includes(row.errorCode);
      default: return false;
    }
  }
  private async matchedReceipt(job: Job, signal: AbortSignal, requireSingleRow = false) {
    if (!/^mycellios-[a-f0-9-]{36}$/.test(job.nonce)) throw new Error("antseed_job_invalid");
    const rows = await this.receipts(job.nonce, signal);
    if (rows.keyId !== job.keyId) throw new Error("antseed_payer_changed");
    if (requireSingleRow && rows.requests.length > 1) throw new Error("antseed_receipts_ambiguous");
    const matches = rows.requests.filter(v => object(v).endUser === job.nonce);
    if (requireSingleRow && rows.requests.length && !matches.length) throw new Error("antseed_receipt_mismatch");
    if (!matches.length) return null;
    if (matches.length !== 1) throw new Error("antseed_receipts_ambiguous");
    const row = object(matches[0]);
    if (row.keyId !== job.keyId || typeof row.tag !== "string" || !/^gw_[a-f0-9-]{36}$/.test(row.tag)
      || (job.tag !== undefined && row.tag !== job.tag) || row.sellerPeerId !== job.offer.seller
      || row.model !== (job.offer.service ?? "deepseek-v4-flash") || row.method !== "POST" || row.path !== "/v1/chat/completions") throw new Error("antseed_receipt_mismatch");
    return row;
  }
  async recover(value: unknown, signal = AbortSignal.timeout(12_000), onMissing?: () => void, audit?: (usd:string,receiptId:string)=>void): Promise<ManagedTextResult | null> {
    const job = object(value) as Job;
    if (job.kind !== "antseed-gateway-v1" || (!job.response && !onMissing && !audit)) return null;
    const row = await this.matchedReceipt(job, signal, !!onMissing || !!audit);
    if (!row) {
      if (job.offer?.public?.modality === "text" && job.offer.seller) onMissing?.();
      return null;
    }
    if (audit && row.finishedAt && row.status === 200 && (row.costPending === false || row.costPending === undefined)
      && typeof row.spent === "string" && usdAtoms(row.spent)>0n)
      audit(row.spent,"antseed-gateway:" + job.keyId + ":" + row.tag);
    if (!job.response) {
      // Only the final operator sweep can cover a lost response. This is not a refund
      // or a zero invoice. The full maximum stays in the operator budget.
      const finalFailure = (row.status === 502 && row.errorCode === "upstream_error")
        || (row.status === 503 && row.errorCode === "upstream_unavailable");
      const servedFree = row.status === 200 && job.offer.free === true && row.servedFree === true;
      if (job.offer.public.modality === "text" && (finalFailure || servedFree) && row.finishedAt
        && (row.costPending === undefined || row.costPending === false) && row.spent === null
        && row.inputTokens === 0 && row.cachedInputTokens === 0 && row.outputTokens === 0) onMissing?.();
      return null;
    }
    // The gateway records a request a free seller served as servedFree with no spend at all
    // (spent null). Only for an exact-zero offer does that count as an explicit zero invoice;
    // a priced offer still needs its signed amount.
    const servedFreeWithoutSpend = row.spent === null && row.servedFree === true && job.offer.free === true;
    if (row.costPending || !row.finishedAt || row.status !== 200 || (row.spent === null && !servedFreeWithoutSpend)) return null;
    const prompt = job.response.usage.prompt_tokens, output = job.response.usage.completion_tokens;
    const counts = [row.inputTokens, row.cachedInputTokens, row.outputTokens];
    // The gateway normalizes OpenAI prompt_tokens into total inputTokens;
    // cachedInputTokens is a subset, not an additional billable token count.
    if (!counts.every(n => Number.isSafeInteger(n) && n >= 0) || row.cachedInputTokens > row.inputTokens
      || row.inputTokens !== prompt || row.outputTokens !== output) return null;
    const spent = servedFreeWithoutSpend ? "0" : row.spent;
    if (typeof spent !== "string") throw new Error("antseed_receipt_invalid");
    const cost = usdAtoms(spent);
    // Return the authoritative invoice even for an overcharge. ManagedPurchases
    // must persist its safety stop and retain the hold, not lose that evidence.
    if (cost === 0n && row.servedFree !== true) return null;
    // The gateway's costPending flag alone is insufficient: require the complete signed token coverage above.
    return {response: job.response, receiptId: "antseed-gateway:" + job.keyId + ":" + row.tag,
      usd: spent, inputTokens: prompt, outputTokens: output};
  }
}
