import { DirectFreeQueue } from "./direct-free-queue.js";
import { FREE_ROUTE_ID } from "./managed-free-offers.js";
import { MANAGED_KOKORO_MODEL } from "../contracts/speech.js";
import { ApiAccessError } from "./api-access.js";
import { isVast, VastQueue, type MuseAdmission, remainingAdmission, vastAdmissionMs, waitForUsage } from "./managed-vast-queue.js";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { MeshDatabase } from "../storage/database.js";
import { sha256CanonicalEvidence } from "../core/json.js";
import { TEXT_RECEIPT_GRACE_MS, type ManagedPurchases } from "../economy/managed-purchases.js";
import type { ManagedOpenRouter, ManagedTextRequest, ManagedTextResult } from "./managed-openrouter.js";
import type { ChatCompletionRequest } from "../contracts/types.js";
import { DIRECT_MUSE, DIRECT_WHISPER, type ManagedModel } from "../contracts/managed-provider.js";
import { usdAtoms } from "../economy/managed-pricing.js";
export interface GatewayQuote { authorize?:()=>Promise<void>; maximumUsd:string; maximumMicrounits:number; expiresAt:number; body:{max_tokens?:number};provider?:string;fundingCostBasisPoints?:number;billingContext?:unknown }
export interface GatewayProvider<R,Q,C> {
 museAdmission?(request:R, hint:unknown): MuseAdmission | undefined;
 provider:string; ensureFresh(request?:R, phase?:"quote"|"dispatch"):Promise<void>; catalog():C[]; quote(request:R,accountId?:string):Q; quoteForAccount?(request:R,accountId:string):Q;
 execute(quote:Q,onChunk?: (v:Record<string,unknown>)=>void,onSubmitted?: (job:unknown)=>Promise<void>,privatePayload?:unknown,client?:AbortSignal,bind?:(provider:string)=>Promise<void>):Promise<ManagedTextResult>;
  isConfiguredTextRoute?(id:string,backend:string):boolean;
  recover?(job:unknown, signal?:AbortSignal, onMissing?:()=>void,audit?:(usd:string,receiptId:string)=>void):Promise<ManagedTextResult|null>;
}

/** A refusal proven to have sent and charged nothing, so a client may use its own backup model. */
export type SafeRefusal = "spending_limit" | "unavailable";
export class SafeManagedRefusal extends Error {
  constructor(error: Error, readonly kind: SafeRefusal) {
    super(error.message, { cause: error });
  }
}
const SAFE_BEFORE_SUBMISSION: Readonly<Record<string, SafeRefusal>> = {
  managed_operator_budget_exceeded: "spending_limit",
  managed_vast_queue_busy: "unavailable",
  managed_model_unavailable: "unavailable",
  managed_vast_catalog_unavailable: "unavailable",
  managed_upstream_unavailable: "unavailable",
  managed_provider_safety_stop: "unavailable",
};
// Only the gateway knows whether a code was raised before or after a submission.
function markBeforeSubmission(error: unknown) {
  if (error instanceof Error && Object.hasOwn(SAFE_BEFORE_SUBMISSION, error.message))
    return new SafeManagedRefusal(error, SAFE_BEFORE_SUBMISSION[error.message]!);
  return error;
}
/** For a claimed purchase, only after its hold and usage were released. 400, 402 and 413 keep their own error. */
function markRefusedSubmission(error: Error) {
  const { notSubmitted, status } = error as { notSubmitted?: unknown; status?: unknown };
  if (notSubmitted === true && ((error.message === "managed_request_refused" && (status === 401 || status === 403 || status === 429))
    || (error.message === "managed_model_unavailable" && status === undefined)))
    return new SafeManagedRefusal(error, "unavailable");
  return error;
}

// Check both the initial offer and the freshly resolved route before reservation.
function checkDevOffer(account: string, model: string, quote: GatewayQuote) {
  if (!account.startsWith("dev:")) return;
  const route = (quote.body as { route?: { model?: string; backend?: string } }).route;
  if (model !== FREE_ROUTE_ID || route?.model !== FREE_ROUTE_ID || (route.backend !== "antseed-gateway" && route.backend !== "antseed" && route.backend !== "free-native")
    || quote.provider !== route.backend || quote.maximumMicrounits !== 0 || usdAtoms(quote.maximumUsd) !== 0n)
    throw new Error("managed_model_unavailable");
}

function reportUncertain(id: string, error: unknown) {
  // Never log upstream bodies, prompts, credentials or arbitrary exception messages.
  const reason = error instanceof Error && [
    "managed_stream_incomplete", "managed_stream_error", "managed_stream_identity_changed",
    "managed_stream_tool_invalid", "managed_stream_tool_incomplete", "managed_usage_invalid",
    "managed_upstream_unavailable", "managed_receipt_binding_failed", "managed_settlement_outside_reservation",
    "antseed_receipt_history_lost", "antseed_receipt_history_incomplete", "managed_receipt_missing",
    "antseed_receipt_pending", "antseed_receipt_mismatch", "antseed_receipts_ambiguous",
  ].includes(error.message) ? error.message : error instanceof Error && error.name === "TimeoutError" ? "timeout" : "unknown";
  console.warn("managed_purchase_uncertain", { requestId: id, reason });
}

interface UsageAccess {
  beginUsage(account: string, key: string | null, request: ChatCompletionRequest, funded: true, managedProvider?: string): Promise<{ id: string }>;
  completeUsage(id: string, input: number, output: number): unknown;
  failUsage(id: string, code: string): unknown;
}
/** Explicit quote acceptance, account binding and one durable submission. No implicit paid fallback. */
export class ManagedGateway<R extends {model:string}=ManagedTextRequest,Q extends GatewayQuote=ReturnType<ManagedOpenRouter["quote"]>,C=ManagedModel> {
  private readonly whisperQueue = new DirectFreeQueue();
  private readonly vastQueue = new VastQueue();
  private readonly signingKey = randomBytes(32);
  constructor(private readonly db: MeshDatabase, private readonly purchases: ManagedPurchases,
    private readonly usage: UsageAccess, private readonly provider: GatewayProvider<R,Q,C>,
    private readonly requestLimitMicrounits: number) {
    if (!Number.isSafeInteger(requestLimitMicrounits) || requestLimitMicrounits < 1) throw new Error("managed_budget_invalid");
  }
  async catalog(waitForRefresh = false) {
    if (waitForRefresh) {
      await this.provider.ensureFresh();
      return this.provider.catalog();
    }
    // Metadata refresh must never delay the native catalog during an external outage.
    void this.provider.ensureFresh().catch(() => {});
    return this.provider.catalog();
  }
  async quote(accountId: string, request: R, key?: string) {
    try { return await this.offer(accountId, request); }
    catch (error) {
      // A concurrent call may have reserved the same key since the chat replay lookup.
      if (key !== undefined && await this.purchaseStored(accountId, key)) throw error;
      throw markBeforeSubmission(error);
    }
  }
  private async offer(accountId: string, request: R) {
    await this.provider.ensureFresh(request, "quote");
    const quote = this.provider.quoteForAccount?.(request,accountId) ?? this.provider.quote(request);
    checkDevOffer(accountId, request.model, quote);
    await quote.authorize?.();
    const provider = quote.provider??this.provider.provider;
    await this.purchases.assertAdmitting(provider);
    // Refuse before a stream opens, so the caller sees a clear daily-limit answer.
    if (usdAtoms(quote.maximumUsd) === 0n) await this.purchases.assertFreeAllowance(accountId, provider);
    if (quote.maximumMicrounits > this.requestLimitMicrounits) throw new Error("managed_operator_budget_exceeded");
    const value = { accountId, digest: sha256CanonicalEvidence(request), maximum: quote.maximumMicrounits,
      expires: Math.min(quote.expiresAt, Date.now() + 60_000), executionDigest: sha256CanonicalEvidence({body:quote.body,fundingCostBasisPoints:quote.fundingCostBasisPoints??0,billingContext:quote.billingContext??null}) };
    const payload = Buffer.from(JSON.stringify(value)).toString("base64url");
    const mac = createHmac("sha256", this.signingKey).update(payload).digest("base64url");
    return { provider: "Mycellios", processing: "external", currency: "credits", serviceFeeBasisPoints: 400,
      fundingCostBasisPoints:quote.fundingCostBasisPoints??0,
      maximumMicrounits: value.maximum, expiresAt: value.expires, token: `${payload}.${mac}` };
  }
  private verify(accountId: string, request: R, token: string) {
    if (token.length > 2048) throw new Error("managed_quote_invalid");
    const [payload, signature, extra] = token.split(".");
    if (!payload || !signature || extra) throw new Error("managed_quote_invalid");
    const expected = createHmac("sha256", this.signingKey).update(payload).digest();
    const supplied = Buffer.from(signature, "base64url");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new Error("managed_quote_invalid");
    const value = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      accountId: string; digest: string; maximum: number; expires: number; executionDigest:string };
    if (value.accountId !== accountId || value.digest !== sha256CanonicalEvidence(request) || Date.now() >= value.expires)
      throw new Error("managed_quote_expired_or_changed");
    return value;
  }
  async replayFor(accountId: string, key: string, request: R) {
    const row = await this.purchases.find(accountId, key);
    if (!row) return null;
    const replay = this.replay(row, sha256CanonicalEvidence(request));
    // Retrying the same compatible chat checks the old receipt, never re-quotes
    // or submits another inference. No dedicated recovery UI is needed.
    if (replay.status === "pending_reconciliation" && this.provider.recover && typeof row.remote_job_json === "string")
      return this.reconcile(accountId,key);
    return replay;
  }
  async execute(accountId: string, apiKeyId: string | null, key: string, request: R, token: string,
    onChunk?: (value: Record<string, unknown>) => void, privatePayload?:unknown, signal?: AbortSignal) {
    try {
      return await this.admit(accountId, apiKeyId, key, request, token, onChunk, privatePayload, signal);
    } catch (error) {
      // A stored purchase (this attempt's or a concurrent one with the same key) is never proof of no submission.
      throw await this.purchaseStored(accountId, key) ? error : markBeforeSubmission(error);
    }
  }
  /** An unreadable store proves nothing, so it counts as stored. */
  private async purchaseStored(accountId: string, key: string) {
    try { return Boolean(await this.purchases.find(accountId, key)); } catch { return true; }
  }
  private async admit(accountId: string, apiKeyId: string | null, key: string, request: R, token: string,
    onChunk?: (value: Record<string, unknown>) => void, privatePayload?:unknown, signal?: AbortSignal) {
    const digest = sha256CanonicalEvidence(request);
    if (key.length < 8 || key.length > 200) throw new Error("managed_idempotency_required");
    // A lost response can be recovered with the same account/key even after a quote expires.
    const previous = await this.purchases.find(accountId, key);
    if (previous) return this.replay(previous, digest);
    const accepted = this.verify(accountId, request, token);
    // Accept the signed ceiling while valid. Rebuild the quote after admission
    // and require the exact same execution digest even after a long wait.
    const vast = isVast(request.model);
    const deadline = vast || request.model === DIRECT_MUSE ? Date.now() + vastAdmissionMs : undefined;
    const muse = vast ? this.provider.museAdmission?.(request, privatePayload) : undefined;
    // The native Muse worker admits independent calls against its shared GPU budget.
    const release = vast
      ? await this.vastQueue.enter(accountId, signal, deadline, muse)
      : request.model === DIRECT_WHISPER ? await this.whisperQueue.enter(accountId, signal) : undefined;
    try {
      for (;;) {
        if (release || deadline !== undefined) {
          signal?.throwIfAborted();
          if (deadline !== undefined) remainingAdmission(deadline);
          const saved = await this.purchases.find(accountId, key);
          if (saved) return this.replay(saved, digest);
          if (sha256CanonicalEvidence(request) !== digest) throw new Error("managed_quote_expired_or_changed");
        }
        const result = await this.submit(accountId, apiKeyId, key, request, digest, accepted, deadline, onChunk, privatePayload, signal, muse);
        if (result !== null) return result;
        await waitForUsage(deadline!, signal);
      }
    } finally { release?.(); }
  }
  private async submit(accountId: string, apiKeyId: string | null, key: string, request: R, digest: string,
    accepted: { maximum: number; executionDigest: string }, deadline: number | undefined, onChunk?: (value: Record<string, unknown>) => void,
    privatePayload?: unknown, signal?: AbortSignal, muse?: MuseAdmission) {
    await this.provider.ensureFresh(request, "dispatch");
    // A bridge downgrade must not turn an expanded admission into ordinary work.
    if (muse && !this.provider.museAdmission?.(request, privatePayload)) throw new Error("managed_model_unavailable");
    const quote = this.provider.quoteForAccount?.(request,accountId) ?? this.provider.quote(request);
    checkDevOffer(accountId, request.model, quote);
    await quote.authorize?.();
    if (quote.maximumMicrounits > accepted.maximum || quote.maximumMicrounits > this.requestLimitMicrounits
      || sha256CanonicalEvidence({body:quote.body,fundingCostBasisPoints:quote.fundingCostBasisPoints??0,billingContext:quote.billingContext??null})!==accepted.executionDigest)
      throw new Error("managed_price_changed");
    // Only a refused beginUsage may request another admission attempt. Roll back
    // before waiting, even if a later step could throw the same API error.
    let occupied: ApiAccessError | undefined;
    const reservation = await this.db.transaction(async () => {
      // Serialize beginUsage with reservation, so a failed/replayed hold never leaves an orphan API usage.
      const existing = await this.purchases.find(accountId, key);
      if (existing) return { id: String(existing.usage_id), replay: existing };
      signal?.throwIfAborted();
      if (deadline !== undefined) remainingAdmission(deadline);
      const usage = await this.usage.beginUsage(accountId, apiKeyId, {
        // Credit-funded API admission counts requests/concurrency, not estimated prompt tokens.
        model: request.model, messages: [], ...(quote.body.max_tokens===undefined?{}:{max_tokens:quote.body.max_tokens}) }, true,
        quote.maximumUsd === "0" && quote.maximumMicrounits === 0 ? quote.provider : undefined)
        .catch(error => {
          if (deadline !== undefined && error instanceof ApiAccessError && error.code === "concurrency_limit_exceeded") occupied = error;
          throw error;
        });
      signal?.throwIfAborted();
      if (deadline !== undefined) remainingAdmission(deadline);
      await this.purchases.reserve({ usageId: usage.id, accountId, key, digest, provider: quote.provider??this.provider.provider,
        model: request.model, maximumUsd: quote.maximumUsd, fundingCostBasisPoints:quote.fundingCostBasisPoints??0 });
      signal?.throwIfAborted();
      return { id: usage.id, replay: null };
    }).catch(error => {
      if (occupied && error === occupied) return null;
      throw error;
    });
    if (reservation === null) return null;
    if (reservation.replay) return this.replay(reservation.replay, digest);
    if (!(await this.purchases.claim(reservation.id, accountId))) throw new Error("managed_submission_in_progress");
    try {
      if (signal?.aborted) throw Object.assign(new Error("managed_client_disconnected"), { notSubmitted: true });
      const result = await this.provider.execute(quote, onChunk, async job => {
        const saved = await this.db.raw.prepare("UPDATE economic_managed_purchases SET remote_job_json=? WHERE usage_id=? AND state='submitted'")
          .run(JSON.stringify(job),reservation.id);
        if (Number(saved.changes) !== 1) throw new Error("managed_submission_claim_lost");
      },privatePayload,signal);
      await this.purchases.recordReceipt(reservation.id, accountId, result.receiptId, result);
      return await this.finish(reservation.id, accountId, result);
    } catch (error) {
      // A zero-maximum request refused by its seller's exhausted free allowance did no work and
      // cannot carry a charge. Release it and say so; another free route may serve the next request.
      if (usdAtoms(quote.maximumUsd) === 0n && error instanceof Error && error.message === "managed_free_tier_exhausted") {
        await this.purchases.release(reservation.id, accountId, true);
        await this.usage.failUsage(reservation.id, "managed_free_tier_exhausted");
        throw error;
      }
      // Publish the failed dispatch and the zero-cost release together for idempotent replay.
      if (quote.provider === "direct-free" && quote.maximumUsd === "0" && error instanceof Error && error.message === "managed_direct_unavailable") {
        await this.db.transaction(async () => {
          await this.usage.failUsage(reservation.id, error.message);
          await this.purchases.release(reservation.id, accountId, true);
        });
        throw error;
      }
      // A provider that proved its service accepted nothing (a definitive refusal) did no billable work.
      if (error instanceof Error && (error as { notSubmitted?: unknown }).notSubmitted === true) {
        await this.purchases.release(reservation.id, accountId, true);
        await this.usage.failUsage(reservation.id, error.message.slice(0, 80));
        throw markRefusedSubmission(error);
      }
      // Timeout, rejected response or missing actual-cost receipt: retain the hold for reconciliation.
      // Never retry a paid POST, invent usage, or mark this account's pending purchase as refunded.
      reportUncertain(reservation.id, error);
      await this.purchases.uncertain(reservation.id);
      return { status: "pending_reconciliation" as const, requestId: reservation.id };
    }
  }
  async completeKnown(id:string,accountId:string,result:ManagedTextResult) {
    await this.purchases.recordReceipt(id,accountId,result.receiptId,result);
    return await this.finish(id,accountId,result);
  }
  /** A purchase the provider proved did no billable work: release its hold without any charge. */
  async failKnown(id:string,accountId:string,code:string) {
    await this.purchases.release(id,accountId,true);
    await this.usage.failUsage(id,code.slice(0,80));
  }
  /** Recovery consumes only a previously stored server receipt, never another inference POST. */
  async reconcile(accountId: string, key: string) {
    const row = await this.purchases.find(accountId, key);
    if (!row || row.state === "released") throw new Error("managed_receipt_missing");
    if (row.state === "uncertain" && row.hold_released)
      return {status:"released" as const, requestId:String(row.usage_id)};
    if (row.state === "settled" && typeof row.response_json === "string")
      return {status:"completed" as const,response:JSON.parse(row.response_json) as Record<string,unknown>};
    return this.reconcileById(String(row.usage_id), accountId);
  }

  private async reconcileById(id: string, accountId: string, sweepActive?: () => boolean) {
    const pending = {status:"pending_reconciliation" as const, requestId:id};
    const lease = await this.purchases.claimPoll(id, accountId);
    if (lease === null) return pending;
    try {
      // Reread after claiming. Another coordinator may have saved a receipt since selection.
      const row = await this.db.raw.prepare(`SELECT pending_receipt_json,remote_job_json,provider,model,created_at,safety_stop,maximum_usd FROM economic_managed_purchases
        WHERE usage_id=? AND account_id=? AND poll_until=? AND state IN ('submitted','uncertain')`).get(id,accountId,lease);
      if (!row) return pending;
      if (typeof row.pending_receipt_json === "string")
        return await this.finish(id,accountId,JSON.parse(row.pending_receipt_json) as ManagedTextResult);
      const provider = String(row.provider), model = String(row.model);
      const final = sweepActive && model !== MANAGED_KOKORO_MODEL && !row.safety_stop && Date.now() - Number(row.created_at) >= TEXT_RECEIPT_GRACE_MS;
      const remote = row.remote_job_json;
      let missing = false;
      if (typeof remote === "string" && this.provider.recover) {
        const saved = JSON.parse(remote);
        // A null result alone can mean partial spend, an unavailable backend or a pending invoice.
        const bound = saved?.backend === provider && saved.publicModel === model
          && (provider === "antseed" || provider === "antseed-gateway");
        const result = await this.provider.recover(saved, undefined, final && bound ? () => { missing = true; } : undefined);
        if (result) return await this.completeKnown(id,accountId,result);
      } else if (final && remote === null && row.maximum_usd === "0" && model === FREE_ROUTE_ID
        && ["free-pool","free-openrouter","free-groq","free-cloudflare","free-native"].includes(provider)) {
        missing = true;
      } else if (final && remote === null && ((provider === "vast-gguf" || provider === "salad-muse") ? isVast(model)
        : (provider === "antseed" || provider === "antseed-gateway") && (model === FREE_ROUTE_ID || model.startsWith("mycellios/managed/antseed/") || this.provider.isConfiguredTextRoute?.(model,provider)))) {
        missing = true;
      } else throw new Error("managed_receipt_missing");
      if (missing && sweepActive?.() && await this.purchases.absorbMissingText(id,accountId,lease,provider,model,remote as string | null))
        return {status:"released" as const, requestId:id};
      return pending;
    } finally { await this.purchases.releasePoll(id,lease); }
  }

  private recovering = false;
  private recoveryCursor = "";
  private readonly recoveryWarnings = new Map<string, number>();
  private warnRecovery(id: string, error: unknown, now: number) {
    // Bound both the log rate and the memory used for suppression. Never suppress a safety stop.
    if (!(error instanceof Error && error.message === "managed_settlement_outside_reservation")) {
      if ((this.recoveryWarnings.get(id) ?? 0) > now) return;
      if (this.recoveryWarnings.size >= 512) this.recoveryWarnings.delete(this.recoveryWarnings.keys().next().value!);
      this.recoveryWarnings.set(id, now + 3_600_000);
    }
    reportUncertain(id, error);
  }
  // A covered user never participates in settlement again. Only check for provider overcharges.
  private async auditCoveredText(now: number) {
    if (!this.provider.recover) return;
    const until = now + 3_600_000;
    const row = await this.db.raw.prepare(`UPDATE economic_managed_purchases SET poll_until=?
      WHERE usage_id=(SELECT p.usage_id FROM economic_managed_purchases p
        JOIN economic_credit_holds h ON h.id=p.usage_id AND h.account_id=p.account_id
        JOIN api_usage u ON u.id=p.usage_id AND u.user_id=p.account_id
        WHERE h.status='released' AND u.error_code='managed_text_receipt_timeout'
          AND p.state='uncertain' AND NOT p.safety_stop AND p.provider IN ('antseed','antseed-gateway')
          AND p.poll_until<=? AND p.remote_job_json IS NOT NULL AND p.provider_receipt_id IS NULL
        ORDER BY p.poll_until,p.usage_id LIMIT 1 FOR UPDATE OF p SKIP LOCKED)
      RETURNING usage_id,provider,model,remote_job_json,maximum_usd`).get(until,now);
    if (!row) return;
    const id = String(row.usage_id);
    try {
      const saved = JSON.parse(String(row.remote_job_json));
      if (saved?.backend !== row.provider || saved.publicModel !== row.model) return;
      // Supplier evidence may survive a discarded answer. It cannot authorize a user charge.
      let overage: {usd:string;receiptId:string} | undefined;
      const result = await this.provider.recover(saved, undefined, undefined, (usd,receiptId) => {
        if (usdAtoms(usd) > usdAtoms(String(row.maximum_usd))) overage={usd,receiptId};
      }) ?? overage;
      if (!result) return;
      const over = usdAtoms(result.usd) > usdAtoms(String(row.maximum_usd));
      await this.db.raw.prepare(`UPDATE economic_managed_purchases SET provider_receipt_id=?,safety_stop=(?=1),pending_receipt_json=?
        WHERE usage_id=? AND state='uncertain' AND poll_until=? AND provider_receipt_id IS NULL
        AND EXISTS (SELECT 1 FROM economic_credit_holds WHERE id=? AND status='released')`)
        .run(result.receiptId,over ? 1 : 0,JSON.stringify({usd:result.usd,operatorCovered:true}),id,until,id);
    } catch (error) { this.warnRecovery(id,error,now); }
  }
  async recoverPendingText(active: () => boolean = () => true) {
    if (this.recovering || !active()) return;
    this.recovering = true;
    try {
      // Rotate past inconclusive jobs. Only the sweep can absorb an exhausted receipt after the grace period.
      const now = Date.now();
      await this.auditCoveredText(now);
      if (!active()) return;
      const rows = await this.db.raw.prepare(`SELECT usage_id,account_id,created_at,pending_receipt_json IS NOT NULL AS stored,remote_job_json IS NOT NULL AS remote FROM economic_managed_purchases
        WHERE usage_id>? AND poll_until<=? AND safety_stop=false
          AND EXISTS (SELECT 1 FROM economic_credit_holds h WHERE h.id=economic_managed_purchases.usage_id
            AND h.account_id=economic_managed_purchases.account_id AND h.status='reserved')
          AND (state='uncertain' OR (state='submitted' AND created_at<?))
          AND (provider IN ('vast-gguf','salad-muse','antseed','antseed-gateway')
            OR (provider IN ('free-pool','free-openrouter','free-groq','free-cloudflare','free-native')
              AND maximum_usd='0' AND model='mycellios/managed/free' AND remote_job_json IS NULL))
          AND (pending_receipt_json IS NOT NULL OR (provider IN ('antseed','antseed-gateway') AND remote_job_json IS NOT NULL) OR created_at<?)
        ORDER BY usage_id LIMIT 8`).all(this.recoveryCursor, now, now - 240_000, now - 4 * 3_600_000);
      for (const row of rows) {
        if (!active() || Date.now() - now >= 25_000) return;
        this.recoveryCursor = String(row.usage_id);
        if (!row.stored && !row.remote && now - Number(row.created_at) < TEXT_RECEIPT_GRACE_MS) {
          this.warnRecovery(this.recoveryCursor, new Error("managed_receipt_missing"), now);
          continue;
        }
        try {
          const result = await this.reconcileById(this.recoveryCursor, String(row.account_id), active);
          if (result.status === "pending_reconciliation")
            this.warnRecovery(this.recoveryCursor, new Error("antseed_receipt_pending"), now);
        } catch (error) { this.warnRecovery(this.recoveryCursor, error, now); }
      }
      if (rows.length < 8) this.recoveryCursor = "";

    } finally { this.recovering = false; }
  }
  private async finish(id: string, accountId: string, result: ManagedTextResult) {
      const settled = await this.db.transaction(async () => {
        const charge = await this.purchases.settle({ id, accountId, receiptId: result.receiptId,
          usd: result.usd, evidence: { model: result.response.model, input: result.inputTokens, output: result.outputTokens } });
        const response: Record<string, unknown> = { ...result.response, mycellios: { provider: "Mycellios", processing: "external",
          fundingCostBasisPoints:charge.fundingCostBasisPoints??0,
          fundingCostMicrounits:charge.fundingCostMicrounits??0,serviceFeeMicrounits:charge.operatorSponsored ? 0 : charge.serviceFeeMicrounits,
          creditsMicrounits: charge.operatorSponsored ? 0 : charge.totalMicrounits,
          ...(charge.operatorSponsored ? { sponsoredMicrounits: charge.totalMicrounits } : {}),
          serviceFeeBasisPoints: charge.operatorSponsored ? 0 : 400, requestId: id } };
        await this.db.raw.prepare("UPDATE economic_managed_purchases SET response_json=? WHERE usage_id=?")
          .run(JSON.stringify(response), id);
        await this.usage.completeUsage(id, result.inputTokens, result.outputTokens);
        return response;
      });
      return { status: "completed" as const, response: settled };
  }
  private replay(row: Record<string, unknown>, digest: string) {
    if (row.request_digest !== digest) throw new Error("managed_idempotency_conflict");
    if (row.state === "settled" && typeof row.response_json === "string")
      return { status: "completed" as const, response: JSON.parse(row.response_json) as Record<string, unknown> };
    return { status: row.state === "released" || (row.state === "uncertain" && row.hold_released) ? "released" as const : "pending_reconciliation" as const,
      requestId: String(row.usage_id) };
  }
}
