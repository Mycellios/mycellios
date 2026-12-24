import { MANAGED_FREE_TEXT_MAX_REQUEST_BYTES } from "../contracts/managed-provider.js";
import { FREE_ASSUMED_CONTEXT, FREE_ASSUMED_OUTPUT, FREE_PROBE_REQUEST, FREE_ROUTE_ID,
  freeProbePassed, freeRequestFits, freeRouteModel } from "./managed-free-offers.js";
import { managedJson, validateManagedText, type ManagedTextRequest, type ManagedTextResult } from "./managed-openrouter.js";
import type { ManagedTextBackend } from "./managed-text-router.js";

type Service = "openrouter" | "groq" | "cloudflare";
const zero = (value: unknown) => typeof value === "string" && /^0(?:\.0+)?$/.test(value);
const validId = (value: unknown): value is string => typeof value === "string" && /^[@\w.-]+(?:\/[\w.-]+)*(?::free)?$/.test(value) && value.length <= 180;
const unavailable = () => new Error("managed_upstream_unavailable");

export function freeCloudBackends(allowed: readonly string[], env = process.env, transport = fetch): ManagedTextBackend[] {
  const sources: ManagedTextBackend[] = [];
  const accepts = (model: string) => allowed.includes("*") || allowed.includes(model);
  for (const service of ["openrouter", "groq", "cloudflare"] as const) {
    const prefix = "MYCELLIOS_FREE_" + service.toUpperCase();
    const key = env[prefix + "_KEY"]?.trim();
    if (!key || env[prefix + "_FREE_ONLY"] !== "true" || key === env.MYCELLIOS_MANAGED_OPENROUTER_KEY?.trim()) continue;
    const account = env[prefix + "_ACCOUNT_ID"];
    if (service === "cloudflare" && !/^[a-f0-9]{32}$/i.test(account ?? "")) continue;
    const base = service === "openrouter" ? "https://openrouter.ai/api/v1"
      : service === "groq" ? "https://api.groq.com/openai/v1"
      : `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1`;
    const configured = env[prefix + "_MODEL"]?.trim();
    if (service !== "openrouter" && (!validId(configured) || !accepts(configured)
      || (service === "cloudflare" ? !configured.startsWith("@cf/") : /compound|:|@/i.test(configured)))) continue;
    sources.push(new CloudFree(service, key, base, configured, accepts, transport));
  }
  return sources;
}

class CloudFree implements ManagedTextBackend {
  readonly id: string;
  private models: string[] = [];
  private stopped = false;
  private expires = 0;
  private rotation = 0;
  private readonly probes: number[] = [];
  private verifiedUntil = 0;
  private refreshAt = 0;
  private pending?: Promise<void> | undefined;
  constructor(private service: Service, private key: string, private base: string, private configured: string | undefined,
    private accepts: (model: string) => boolean, private transport: typeof fetch) {
    this.id = "free-" + service;
  }

  private async discover() {
    if (this.service !== "openrouter") return [this.configured!];
    const signal = AbortSignal.timeout(5_000);
    const response = await this.transport(this.base + "/models", { redirect: "error", signal });
    const { data } = await managedJson(response, 8_388_608, signal) as { data: Record<string, any>[] };
    const ids = data.filter(row => validId(row?.id) && row.id.endsWith(":free") && !/toolcall|scaledown/i.test(row.id) && this.accepts(row.id)
      && Number.isSafeInteger(row.context_length) && row.context_length >= FREE_ASSUMED_CONTEXT
      && (row.top_provider?.max_completion_tokens == null || row.top_provider.max_completion_tokens >= FREE_ASSUMED_OUTPUT)
      && Array.isArray(row.supported_parameters) && row.supported_parameters.includes("tools")
      && zero(row.pricing?.prompt) && zero(row.pricing?.completion) && Object.values(row.pricing).every(zero))
      .sort((a,b) => b.context_length - a.context_length).map(row => String(row.id));
    if (!ids.length) return [];
    if (this.models[0] && ids.includes(this.models[0]) && Date.now() < this.verifiedUntil) return this.models;
    return [ids[this.rotation++ % ids.length]!];
  }

  async ensureFresh() {
    if (this.stopped) return;
    if (this.pending) return this.pending;
    if (Date.now() < this.refreshAt) return;
    this.refreshAt = Date.now() + 60_000;
    this.pending = this.discover().then(async models => {
      const qualified = await Promise.all(models.map(async model => {
        if (this.models.includes(model) && Date.now() < this.verifiedUntil) return model;
        // Reserve the bulk of a small shared allowance for people, even during an outage.
        while (this.probes.length && this.probes[0]! <= Date.now() - 86_400_000) this.probes.shift();
        if (this.probes.length >= (this.service === "openrouter" ? 6 : 24)) return null;
        this.probes.push(Date.now());
        try {
          const result = await this.complete({ ...FREE_PROBE_REQUEST, model, messages: [...FREE_PROBE_REQUEST.messages] }, AbortSignal.timeout(12_000));
          if (!freeProbePassed(result.response)) return null;
          this.verifiedUntil = Date.now() + 6 * 3_600_000;
          return model;
        } catch { return null; }
      }));
      this.models = qualified.filter((m): m is string => !!m);
      this.expires = Date.now() + 600_000;
      this.refreshAt = this.models.length ? this.expires - 60_000 : Date.now() + 15 * 60_000;
    }).catch(() => { this.models = []; }).finally(() => { this.pending = undefined; });
    return this.pending;
  }

  catalog() {
    const model = !this.stopped && Date.now() < this.expires && freeRouteModel(this.models, 0);
    return model ? [model] : [];
  }

  quote(request: ManagedTextRequest) {
    const model = this.models[0];
    if (this.stopped || !model || request.model !== FREE_ROUTE_ID || Date.now() >= this.expires) throw new Error("managed_model_unavailable");
    validateManagedText(request);
    const output = request.max_tokens ?? 256, bytes = Buffer.byteLength(JSON.stringify(request));
    if (!Number.isSafeInteger(output) || output < 1 || output > FREE_ASSUMED_OUTPUT || bytes > MANAGED_FREE_TEXT_MAX_REQUEST_BYTES
      || !freeRequestFits(bytes, output, FREE_ASSUMED_CONTEXT)) throw new Error("managed_request_too_large");
    const body = { ...request, model, max_tokens: output, stream: false };
    return { body, maximumUsd: "0", maximumMicrounits: 0, expiresAt: this.expires,
      run: async (_chunk?: unknown, _submitted?: unknown, _payload?: unknown, client?: AbortSignal) => {
        if (this.stopped || !this.models.includes(model) || Date.now() >= this.expires)
          throw Object.assign(new Error("managed_model_unavailable"), {notSubmitted:true});
        const timeout = AbortSignal.timeout(45_000);
        try { return await this.complete(body, client ? AbortSignal.any([client, timeout]) : timeout); }
        catch (error) {
          if (!client?.aborted) this.models = this.models.filter(id => id !== model);
          if (!this.models.length) this.refreshAt = Date.now() + 60_000;
          throw error;
        }
      } };
  }

  private async complete(request: ManagedTextRequest, signal: AbortSignal): Promise<ManagedTextResult> {
    const { store: _store, ...body } = request;
    const openRouter = this.service === "openrouter";
    const response = await this.transport(this.base + "/chat/completions", {
      method: "POST", redirect: "error", signal,
      headers: { authorization: "Bearer " + this.key, "content-type": "application/json" },
      body: JSON.stringify(openRouter ? { ...body, store: false, usage: { include: true },
        plugins: [{ id: "web", enabled: false }], provider: { allow_fallbacks: false, require_parameters: true,
          max_price: { prompt: 0, completion: 0, request: 0, image: 0 } } } : body),
    });
    if (response.status === 429) {
      // A proxy status alone is ambiguous. Require a provider quota error with no work evidence.
      const refusal = await managedJson(new Response(response.body), 16_384, signal) as Record<string, any>;
      const code = refusal?.error?.code;
      // Workers AI uses the Cloudflare envelope. 3036 = free quota, 3040 = no capacity.
      const workersRefused = this.service === "cloudflare" && refusal?.success === false
        && Array.isArray(refusal.errors) && refusal.errors.length === 1
        && [3036, 3040].includes(refusal.errors[0]?.code);
      const emptyResult = refusal?.result == null || (workersRefused && typeof refusal.result === "object"
        && !Array.isArray(refusal.result) && Object.keys(refusal.result).length === 0);
      if (!refusal?.id && !refusal?.usage && !refusal?.choices && emptyResult
        && refusal?.cost == null && refusal?.total_cost == null && refusal?.cost_usd == null
        && (workersRefused || code === 429 || code === "rate_limit_exceeded" || code === "insufficient_quota"))
        throw new Error("managed_free_tier_exhausted");
      throw unavailable();
    }
    const result = await managedJson(response, 4_194_304, signal) as Record<string, any>;
    const usage = result?.usage;
    for (const row of [usage, result]) {
      if (!row || typeof row !== "object") continue;
      for (const field of ["cost", "cost_usd", "total_cost"]) {
        if (field in row && !zero(row[field])) {
          this.stopped = true;
          throw unavailable();
        }
      }
    }
    if (result?.error || typeof result?.id !== "string" || !result.id || result.id.length > 256
      || !Array.isArray(result.choices) || result.choices.length !== 1 || !result.choices[0]?.message
      || ![usage?.prompt_tokens, usage?.completion_tokens].every(n => Number.isSafeInteger(n) && n >= 0)
      || (openRouter && !zero(usage.cost))) throw unavailable();
    // Groq and Workers AI have no invoice on a free-only plan. Keep the actual completion ID and usage.
    const inputTokens = usage.prompt_tokens, outputTokens = usage.completion_tokens;
    return { receiptId: result.id, usd: "0", inputTokens, outputTokens,
      response: { id: result.id, model: FREE_ROUTE_ID, object: "chat.completion", created: result.created,
        choices: result.choices, usage: { prompt_tokens: inputTokens, completion_tokens: outputTokens, total_tokens: inputTokens + outputTokens } } };
  }
}
