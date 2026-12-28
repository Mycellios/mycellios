import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { MeshDatabase } from "../storage/database.js";
import type { ContributionCreditWallet } from "../economy/contribution-credit-wallet.js";
import { VOICE_PROVIDER, type ManagedPurchases } from "../economy/managed-purchases.js";
import type { ApiAccessManager } from "./api-access.js";

import { LENS_PROVIDER, OMNI_PROVIDER, VOICE_CALL_MAX_MINUTES } from "../economy/managed-pricing.js";

// Require the caller's own account AND an Agent signature. Only the trusted
// relay can report a cost. Never accept a payer or provider from the body.
export function mountVoiceWallet(app: FastifyInstance, db: MeshDatabase, wallet: ContributionCreditWallet,
  purchases: ManagedPurchases, api: ApiAccessManager, account: (req: FastifyRequest) => { userId: string; apiKeyId: string | null },
  secret: string, requestLimit: number, lensBudgetMicros = 4_000_000, omniLimit = requestLimit) {
  if (secret.length < 32) return;
  for (const route of ["voice", "lens", "omni"]) {
    const lens = route === "lens";
    const omni = route === "omni";
    const prefix = route === "voice" ? "" : route + "-v1\n";
    const model = lens || omni ? "qwen3.8-omni-flash-realtime" : "qwen/qwen-audio-3.1-realtime-flash";
    const provider = omni ? OMNI_PROVIDER : lens ? LENS_PROVIDER : VOICE_PROVIDER;
    app.post("/v1/managed/" + route, { bodyLimit: 1024 }, async (req, reply) => {
      const { userId, apiKeyId } = account(req);
      const body = req.body as { id: string; time: number; usd?: string };
      const signature = req.headers["x-voice-signature"];
      if (typeof signature !== "string" || !/^[a-f0-9]{64}$/.test(signature) ||
          !req.headers.authorization || !Number.isSafeInteger(body?.time) || Math.abs(Date.now() - body.time) > 60000 ||
          typeof body.id !== "string" || !/^[a-f0-9-]{36}$/.test(body.id)) return reply.code(403).send();
      const expected = createHmac("sha256", secret).update(prefix + req.headers.authorization + "\n" + JSON.stringify(body)).digest();
      if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return reply.code(403).send();
      const key = route + ":" + body.id;
      return db.transaction(async () => {
        const previous = await purchases.find(userId, key);
        if (body.usd === undefined) {
          if (previous) return reply.code(409).send();
          const available = (await wallet.summary("account", userId)).availableMicrounits;
          const cap = Math.min(omni ? 200000 : 100000, omni ? omniLimit : requestLimit, Math.ceil(available / 2));
          // DashScope uses the standard 4% service fee. Bound the entire reservation.
          const micros = lens || omni ? Math.floor(cap * 100 / 104) : cap;
          if (micros < 1) return reply.code(402).send();
          if (lens) {
            // MeshDatabase serializes transactions across processes. Include pending
            // holds and use a rolling window to cover provider timezone boundaries.
            const budget = await db.raw.prepare(`SELECT COALESCE(SUM(
              CASE WHEN p.state='settled' THEN GREATEST(p.upstream_microunits,5000)
                   ELSE h.amount_microunits END),0) AS spent
              FROM economic_managed_purchases p JOIN economic_credit_holds h ON h.id=p.usage_id
              WHERE p.provider=? AND p.created_at>=?`).get(provider, Date.now() - 31 * 86400000);
            if (!(Number(budget?.spent) + cap <= lensBudgetMicros)) return reply.code(429).send();
          }
          const usage = await api.beginUsage(userId, apiKeyId, { model, messages: [] }, true);
          await purchases.reserve({ usageId: usage.id, accountId: userId, key, digest: body.id,
            provider, model, maximumUsd: (micros / 1e6).toFixed(6) });
          if (!await purchases.claim(usage.id, userId)) throw new Error("voice_claim_failed");
          return lens ? { micros } : { micros, maxMinutes: VOICE_CALL_MAX_MINUTES };
        }
        if (typeof body.usd !== "string" || previous?.provider !== provider ||
            previous.state === "uncertain" || previous.state === "released" ||
            previous.model !== model || previous.request_digest !== body.id) return reply.code(409).send();
        const id = String(previous.usage_id);
        const charge = await purchases.settle({ id, accountId: userId, receiptId: key, usd: body.usd, evidence: { model } });
        if (previous.state !== "settled") await api.completeUsage(id, 0, 0);
        return { micros: charge.totalMicrounits };
      });
    });
  }
}
