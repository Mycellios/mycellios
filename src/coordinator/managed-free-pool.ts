import { usdAtoms } from "../economy/managed-pricing.js";
import { FREE_ROUTE_ID, freeRefusalRetries, freeRouteModel } from "./managed-free-offers.js";
import type { ManagedTextBackend } from "./managed-text-router.js";

/** One signed zero-price contract. Only the actual dispatch takes a slot and binds a supplier. */
export function freePool(primary: ManagedTextBackend, extras: ManagedTextBackend[]): ManagedTextBackend[] {
  if (!extras.length) return [primary];
  const sources = [...(primary.id.startsWith("antseed") ? [primary] : []), ...extras]
    .map(backend => ({ backend, active: 0, until: 0, last: 0 }));
  let sequence = 0;
  const available = () => sources.filter(s => s.until <= Date.now() && s.backend.catalog().some(m =>
    m.id === FREE_ROUTE_ID && m.modality === "text" && usdAtoms(m.pricing.input) === 0n && usdAtoms(m.pricing.output) === 0n && usdAtoms(m.pricing.request ?? "0") === 0n));
  const pool: ManagedTextBackend = {
    id: "free-pool",
    async ensureFresh(request) {
      if (request && request.model !== FREE_ROUTE_ID) return;
      // A slow probe never stalls a healthy source or startup. Refreshes are single-flight per adapter.
      const refresh = Promise.any(sources.filter(s => request || s.backend !== primary).map(async source => {
        await source.backend.ensureFresh(request);
        if (!available().includes(source)) throw new Error("managed_model_unavailable");
      })).catch(() => {});
      if (request && !available().length) await refresh;
    },
    catalog() {
      const model = freeRouteModel(available(), 0);
      return model ? [model] : [];
    },
    quote(request, account) {
      if (request.model !== FREE_ROUTE_ID) throw new Error("managed_model_unavailable");
      let failure: unknown = new Error("managed_model_unavailable");
      const candidates = available().flatMap(source => {
        try {
          const quote = source.backend.quote(request, account);
          if (quote.maximumMicrounits === 0 && usdAtoms(quote.maximumUsd) === 0n && quote.expiresAt > Date.now())
            return [{ source, quote }];
        } catch (error) { failure = error; }
        return [];
      });
      if (!candidates.length) throw failure;
      const body = { ...request, max_tokens: request.max_tokens ?? 256 };
      const first = !!account && !account.startsWith("guest:") && request.messages.filter(m => (m as {role?: unknown})?.role === "user").length === 1
        && !request.messages.some(m => ["assistant", "tool"].includes((m as {role:string})?.role));
      return { maximumUsd: "0", maximumMicrounits: 0, body, expiresAt: Date.now() + 60_000,
        async run(chunk, submitted, payload, client, bind) {
          if (!bind) throw new Error("managed_submission_claim_lost");
          const retries = freeRefusalRetries(payload);
          let attempts = 0;
          candidates.sort((a,b) => a.source.active - b.source.active || a.source.last - b.source.last);
          for (const { source, quote } of candidates) {
            if (client?.aborted) throw Object.assign(new Error("managed_client_disconnected"), {notSubmitted:true});
            if (source.active >= (first ? 4 : 3) || source.until > Date.now() || quote.expiresAt <= Date.now()) continue;
            source.active++;
            source.last = ++sequence;
            try {
              try {
                await quote.authorize?.();
                await bind(source.backend.id);
              } catch (error) {
                if (error instanceof Error && error.message === "managed_provider_safety_stop") continue;
                throw error;
              }
              let emitted = false;
              try {
                // Leave the remaining refusal budget with AntSeed only when it is the last alternative.
                const remaining = candidates.at(-1)?.source === source ? retries - attempts : 0;
                return await quote.run(chunk ? value => { emitted = true; chunk(value); } : undefined,
                  submitted, { freeRefusalRetries: remaining }, client);
              } catch (error) {
                const refused = error instanceof Error && (error.message === "managed_free_tier_exhausted"
                  || (error as {notSubmitted?:unknown}).notSubmitted === true);
                if (!client?.aborted && (!refused || !source.backend.id.startsWith("antseed"))) source.until = Date.now() + 30_000;
                if (emitted) throw new Error("managed_stream_incomplete");
                if (!refused || attempts++ >= retries) throw error;
              }
            } finally { source.active--; }
          }
          throw new Error("managed_free_tier_exhausted");
        } };
    },
  };
  return [{ ...primary, catalog: () => primary.catalog().filter(m => m.id !== FREE_ROUTE_ID) }, pool];
}
