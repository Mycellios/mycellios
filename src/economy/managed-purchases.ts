import { createHash } from "node:crypto";
import type { MeshDatabase } from "../storage/database.js";
import { managedAdmissionBudget, type ManagedEventBudget } from "./managed-event-budget.js";
import type { ContributionCreditWallet } from "./contribution-credit-wallet.js";
import { PromotionalCredits } from "./promotional-credits.js";
import { managedCharge, usdAtoms, VOICE_PROVIDER } from "./managed-pricing.js";
import { sha256CanonicalEvidence } from "../core/json.js";

export { managedPurchasesAccessSchemaSql, managedPurchasesSchemaSql } from "./managed-purchases-schema.js";

/** Free managed requests one account may start per UTC day unless the operator configures another limit. */
export const DEFAULT_FREE_DAILY_REQUESTS = 50;

export { VOICE_PROVIDER };
export const TEXT_RECEIPT_GRACE_MS = 24 * 3_600_000;

function purchaseCharge(provider: unknown, usd: string, funding: number) {
  const charge = managedCharge(usd, funding);
  if (provider !== VOICE_PROVIDER || funding !== 0) return charge;
  return { ...charge, totalMicrounits: charge.upstreamMicrounits,
    serviceFeeMicrounits: 0, serviceFeeBasisPoints: 0 as const };
}

/** One budget shared with native inference, but external purchases have distinct accounting. */
const rentalModels = new Set(["mycellios/managed/vast/muse", "mycellios/managed/vast/qwen4-35b-a3b"]);

export class ManagedPurchases {
  private promotions: PromotionalCredits | null = null;
  constructor(private readonly db: MeshDatabase, private readonly wallet: ContributionCreditWallet,
    private readonly dailyLimitMicrounits: number, private readonly totalLimitMicrounits?: number,
    private readonly eventBudget?: ManagedEventBudget,
    private readonly freeDailyRequests = DEFAULT_FREE_DAILY_REQUESTS,
    private readonly sponsoredAccountSha256?: () => string | undefined) {
    if (!Number.isSafeInteger(freeDailyRequests) || freeDailyRequests < 0) throw new Error("managed_budget_invalid");
    if (!Number.isSafeInteger(dailyLimitMicrounits) || dailyLimitMicrounits < 1) throw new Error("managed_budget_invalid");
    if (totalLimitMicrounits !== undefined && (!Number.isSafeInteger(totalLimitMicrounits) || totalLimitMicrounits < 1)) throw new Error("managed_budget_invalid");
    if (eventBudget && (!/^[a-z0-9-]{8,64}$/.test(eventBudget.campaignId) || !Number.isSafeInteger(eventBudget.maximumMicrounits)
      || eventBudget.maximumMicrounits < 1 || eventBudget.maximumMicrounits > 10_000_000
      || !Number.isSafeInteger(eventBudget.startsAt) || !Number.isSafeInteger(eventBudget.endsAt)
      || eventBudget.endsAt <= eventBudget.startsAt || eventBudget.endsAt - eventBudget.startsAt > 48 * 3_600_000))
      throw new Error("managed_budget_invalid");
  }
  async initialize() {
    if (this.db.raw.dialect !== "postgres") throw new Error("managed_purchases_require_postgres");
    await this.db.raw.prepare("SELECT 1 FROM economic_managed_purchases LIMIT 0").all();
    await this.db.raw.prepare("SELECT funding_cost_basis_points,funding_cost_microunits,poll_until,settled_at,safety_stop FROM economic_managed_purchases LIMIT 0").all();
    const protection = await this.db.raw.prepare(`SELECT CASE WHEN c.relrowsecurity THEN 1 ELSE 0 END AS protected FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=current_schema() AND c.relname='economic_managed_purchases'`).get();
    if (protection?.protected !== 1) throw new Error("managed_private_storage_required");
    const expiry = await this.db.raw.prepare(`SELECT 1 FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='economic_promotional_grants' AND column_name='expires_at'`).get();
    this.promotions = expiry ? new PromotionalCredits(this.db) : null;
  }
  async find(accountId: string, key: string) {
    return await this.db.raw.prepare(`SELECT p.*, EXISTS (
      SELECT 1 FROM economic_credit_holds h WHERE h.id=p.usage_id AND h.account_id=p.account_id AND h.status='released'
    ) AS hold_released FROM economic_managed_purchases p WHERE p.account_id=? AND p.key_digest=?`)
      .get(accountId, sha256CanonicalEvidence({ accountId, key }));
  }
  async reserve(input: { usageId: string; accountId: string; key: string; digest: string;
    provider: string; model: string; maximumUsd: string; fundingCostBasisPoints?: number }) {
    const funding = input.fundingCostBasisPoints ?? 0;
    const amount = purchaseCharge(input.provider, input.maximumUsd, funding).totalMicrounits;
    if (input.key.length < 8 || input.key.length > 200) throw new Error("managed_reservation_invalid");
    return await this.db.transaction(async () => {
      const previous = await this.find(input.accountId, input.key);
      if (previous) {
        if (previous.request_digest !== input.digest || previous.provider !== input.provider || previous.model !== input.model)
          throw new Error("managed_idempotency_conflict");
        return { id: String(previous.usage_id), replay: true };
      }
      await this.assertAdmitting(input.provider);
      const now = Date.now();
      if (usdAtoms(input.maximumUsd) === 0n) await this.assertFreeAllowance(input.accountId, input.provider, now);
      const budget = await managedAdmissionBudget(this.db, input.accountId, now, this.dailyLimitMicrounits, this.eventBudget);
      if (budget.used + amount > budget.limit) throw new Error("managed_operator_budget_exceeded");
      // Dedicated rentals are paid by uptime. Keep their daily holds and user charges,
      // but do not spend the prepaid supplier envelope. Never reclassify old receipts.
      // "salad-muse" is the historical ledger id of this pool, whichever model it serves.
      const rental = input.provider === "salad-muse" && rentalModels.has(input.model);
      if (input.provider === "salad-muse" && (!rental || funding !== 0)) throw new Error("managed_reservation_invalid");
      if (!rental && this.totalLimitMicrounits !== undefined) {
        const lifetime = await this.db.raw.prepare(`SELECT COALESCE(SUM(CASE WHEN p.state='settled' THEN p.total_microunits
          ELSE h.amount_microunits END),0) AS total FROM economic_managed_purchases p
          JOIN economic_credit_holds h ON h.id=p.usage_id
          WHERE p.state IN ('settled','reserved','submitted','uncertain')
            AND NOT (p.provider='salad-muse' AND p.model IN ('mycellios/managed/vast/muse','mycellios/managed/vast/qwen4-35b-a3b'))`).get();
        if (Number(lifetime?.total ?? 0) + amount > this.totalLimitMicrounits) throw new Error("managed_operator_budget_exceeded");
      }
      // Pin coverage at admission. The full hold still bounds receipts and operator exposure.
      const sponsored = this.sponsoredAccountSha256 !== undefined && (input.provider === "vast-gguf" || rental)
        && rentalModels.has(input.model)
        && input.accountId.length > 0 && !/^(guest|demo):/.test(input.accountId)
        && createHash("sha256").update(input.accountId).digest("hex") === this.sponsoredAccountSha256();
      if (sponsored && !this.wallet.supportsSponsorship) throw new Error("managed_sponsorship_schema_required");
      if (!sponsored && (await this.wallet.summary("account", input.accountId, now)).availableMicrounits < amount)
        throw new Error("insufficient_contribution_credits");
      await this.db.raw.prepare(`INSERT INTO economic_credit_holds
        (id,account_id,request_digest,amount_microunits,status,created_at) VALUES (?,?,?,?,'reserved',?)`)
        .run(input.usageId, input.accountId, input.digest, amount, now);
      if (!sponsored) await this.promotions?.reserve(input.usageId, input.accountId, amount, now);
      await this.db.raw.prepare(`INSERT INTO economic_managed_purchases
        (usage_id,account_id,key_digest,request_digest,provider,model,maximum_usd,state,created_at,funding_cost_basis_points${sponsored ? ",operator_sponsored" : ""})
        VALUES (?,?,?,?,?,?,?,'reserved',?,?${sponsored ? ",true" : ""})`).run(input.usageId, input.accountId,
          sha256CanonicalEvidence({ accountId: input.accountId, key: input.key }), input.digest,
          input.provider, input.model, input.maximumUsd, now, funding);
      return { id: input.usageId, replay: false };
    });
  }
  // Only external free offers share the operator buyer's daily allowance.
  async assertFreeAllowance(accountId: string, provider: string, now = Date.now()) {
    if (provider === "direct-free") return;
    const row = await this.db.raw.prepare(`SELECT COUNT(*) AS used FROM economic_managed_purchases p
      WHERE p.account_id=? AND p.maximum_usd='0' AND p.created_at>=?
        AND p.provider<>'direct-free' AND p.state<>'released'`).get(accountId, now - now % 86_400_000);
    if (Number(row?.used ?? 0) >= this.freeDailyRequests) throw new Error("managed_free_daily_limit_reached");
  }
  async assertAdmitting(provider:string) {
    const peer = provider === "salad-muse" ? "vast-gguf" : provider === "vast-gguf" ? "salad-muse" : provider;
    if(await this.db.raw.prepare("SELECT 1 FROM economic_managed_purchases WHERE provider IN (?,?) AND safety_stop=true LIMIT 1").get(provider,peer))
      throw new Error("managed_provider_safety_stop");
  }
  /** Durable claim precedes any paid side effect. A crash/timeout is never retried as a new purchase. */
  async claim(id: string, accountId: string): Promise<boolean> {
    const result = await this.db.raw.prepare(`UPDATE economic_managed_purchases SET state='submitted'
      WHERE usage_id=? AND account_id=? AND state='reserved'`).run(id, accountId);
    return Number(result.changes) === 1;
  }
  async uncertain(id: string) {
    await this.db.raw.prepare(`UPDATE economic_managed_purchases SET state='uncertain'
      WHERE usage_id=? AND state='submitted'`).run(id);
  }
  async recordReceipt(id: string, accountId: string, receiptId: string, receipt: unknown) {
    await this.db.transaction(async()=>{
    const row=await this.db.raw.prepare("SELECT maximum_usd FROM economic_managed_purchases WHERE usage_id=? AND account_id=?").get(id,accountId);
    const cost=(receipt as {usd?:unknown}|null)?.usd;
    if(!row||typeof cost!=="string")throw new Error("managed_receipt_invalid");
    const overcharged=usdAtoms(cost)>usdAtoms(String(row.maximum_usd));
    const result = await this.db.raw.prepare(`UPDATE economic_managed_purchases
      SET provider_receipt_id=?,pending_receipt_json=?,safety_stop=CASE WHEN ?=1 THEN true ELSE false END WHERE usage_id=? AND account_id=? AND state IN ('submitted','uncertain')
      AND provider_receipt_id IS NULL AND EXISTS (SELECT 1 FROM economic_credit_holds h
        WHERE h.id=economic_managed_purchases.usage_id AND h.account_id=economic_managed_purchases.account_id
          AND h.status='reserved')`).run(receiptId, JSON.stringify(receipt), overcharged?1:0, id, accountId);
    if (Number(result.changes) !== 1) throw new Error("managed_receipt_binding_failed");
    });
  }
  /** Release only before submission, or after authoritative proof that no charge exists. */
  async release(id: string, accountId: string, confirmedUncharged = false) {
    await this.db.transaction(async () => {
      const row = await this.db.raw.prepare("SELECT * FROM economic_managed_purchases WHERE usage_id=? AND account_id=?").get(id, accountId);
      if (!row || row.state === "settled" || (row.state === "uncertain" && await this.db.raw.prepare(
        "SELECT 1 FROM economic_credit_holds WHERE id=? AND status='released'").get(id)))
        throw new Error("managed_release_invalid");
      if (row.state !== "reserved" && row.state !== "released" && !confirmedUncharged) throw new Error("managed_charge_unconfirmed");
      await this.db.raw.prepare("UPDATE economic_managed_purchases SET state='released' WHERE usage_id=?").run(id);
      await this.wallet.release(id);
    });
  }
  async settle(input: { id: string; accountId: string; receiptId: string; usd: string; evidence: unknown }) {
    if (!input.receiptId || input.receiptId.length > 256) throw new Error("managed_receipt_invalid");
    return await this.db.transaction(async () => {
      const row = await this.db.raw.prepare(`SELECT p.*,h.amount_microunits,h.status AS hold_status FROM economic_managed_purchases p
        JOIN economic_credit_holds h ON h.id=p.usage_id WHERE p.usage_id=? AND p.account_id=?`).get(input.id, input.accountId);
      if (!row) throw new Error("managed_purchase_not_found");
      const charge = purchaseCharge(row.provider, input.usd, Number(row.funding_cost_basis_points));
      const digest = sha256CanonicalEvidence({ receiptId: input.receiptId, charge, evidence: input.evidence });
      if (row.state === "settled") {
        if (row.receipt_digest !== digest) throw new Error("managed_receipt_conflict");
        return { ...charge, operatorSponsored: Boolean(row.operator_sponsored) };
      }
      if (!["submitted", "uncertain"].includes(String(row.state)) || row.hold_status !== "reserved"
        || (row.provider_receipt_id !== null && row.provider_receipt_id !== input.receiptId)
        || usdAtoms(input.usd)>usdAtoms(String(row.maximum_usd))
        || charge.totalMicrounits > Number(row.amount_microunits))
        throw new Error("managed_settlement_outside_reservation");
      if (!row.operator_sponsored) await this.promotions?.settle(input.id, charge.totalMicrounits);
      await this.db.raw.prepare(`UPDATE economic_managed_purchases SET state='settled',provider_receipt_id=?,
        upstream_usd=?,upstream_microunits=?,fee_microunits=?,total_microunits=?,receipt_digest=?,funding_cost_microunits=?,settled_at=? WHERE usage_id=?`)
        .run(input.receiptId, charge.upstreamUsd, charge.upstreamMicrounits, charge.serviceFeeMicrounits,
          charge.totalMicrounits, digest, charge.fundingCostMicrounits ?? 0, Date.now(), input.id);
      await this.db.raw.prepare("UPDATE economic_credit_holds SET status='settled' WHERE id=? AND status='reserved'").run(input.id);
      if (row.operator_sponsored) return { ...charge, operatorSponsored: true };
      const summary = await this.wallet.summary("account", input.accountId);
      if (summary.balanceMicrounits < summary.reservedMicrounits) throw new Error("managed_balance_changed");
      return { ...charge, operatorSponsored: false };
    });
  }
  /** Absorb only the user's reservation. Both operator budgets still count the full uncertain purchase. */
  async absorbMissingText(id: string, accountId: string, lease: number, provider: string, model: string, job: string | null) {
    return this.db.transaction(async () => {
      const now = Date.now();
      const row = await this.db.raw.prepare(`
        WITH eligible AS (
          SELECT p.usage_id FROM economic_managed_purchases p
          JOIN economic_credit_holds h ON h.id=p.usage_id AND h.account_id=p.account_id AND h.request_digest=p.request_digest
          JOIN api_usage u ON u.id=p.usage_id AND u.user_id=p.account_id AND u.model=p.model
          JOIN api_contribution_funded_usage f ON f.usage_id=u.id
          WHERE p.usage_id=? AND p.account_id=? AND p.provider=? AND p.model=?
            AND ((p.provider IN ('vast-gguf','salad-muse','antseed','antseed-gateway') AND p.model LIKE 'mycellios/managed/%')
              OR (p.provider IN ('free-pool','free-openrouter','free-groq','free-cloudflare','free-native')
                AND p.model='mycellios/managed/free' AND p.maximum_usd='0' AND h.amount_microunits=0 AND p.remote_job_json IS NULL))
            AND p.state IN ('submitted','uncertain') AND p.created_at<=? AND p.poll_until=? AND p.poll_until>?
            AND p.remote_job_json IS NOT DISTINCT FROM ? AND NOT p.safety_stop
            AND p.provider_receipt_id IS NULL AND p.pending_receipt_json IS NULL AND p.response_json IS NULL
            AND p.receipt_digest IS NULL AND p.settled_at IS NULL AND p.upstream_usd IS NULL
            AND p.upstream_microunits IS NULL AND p.fee_microunits IS NULL AND p.funding_cost_microunits=0
            AND p.total_microunits IS NULL AND h.status='reserved' AND h.job_id IS NULL
            AND u.status='pending' AND u.reserved_tokens=0 AND u.job_id IS NULL AND u.completed_at IS NULL
            AND u.input_tokens=0 AND u.output_tokens=0 AND u.error_code IS NULL
          FOR UPDATE OF p,h,u
        ), marked AS (
          UPDATE economic_managed_purchases SET state='uncertain'
          WHERE usage_id IN (SELECT usage_id FROM eligible) RETURNING usage_id
        ), unlocked AS (
          UPDATE economic_credit_holds SET status='released'
          WHERE id IN (SELECT usage_id FROM marked) RETURNING id
        )
        UPDATE api_usage SET status='failed',error_code='managed_text_receipt_timeout',completed_at=?
        WHERE id IN (SELECT id FROM unlocked) RETURNING id`).get(id,accountId,provider,model,now-TEXT_RECEIPT_GRACE_MS,
          lease,now,job,now);
      return !!row;
    });
  }
  /** Single-flight asynchronous recovery across coordinator instances. No inference POST. */
  // Shared media is only billable on delivery. Expire abandoned work without a
  // receipt, under the same exclusion as polling, even if the client has left.
  async expireSharedMedia(now = Date.now()) {
    const rows = await this.db.raw.prepare(`SELECT usage_id,account_id FROM economic_managed_purchases
      WHERE provider='shared-gpu' AND state IN ('submitted','uncertain') AND created_at<=?
      AND COALESCE(poll_until,0)<=? AND pending_receipt_json IS NULL AND provider_receipt_id IS NULL
      AND NOT safety_stop ORDER BY created_at LIMIT 32`).all(now-90*60000,now);
    for (const row of rows) await this.db.transaction(async () => {
      const id=String(row.usage_id);
      const updated=await this.db.raw.prepare(`UPDATE economic_managed_purchases SET state='released'
        WHERE usage_id=? AND account_id=? AND provider='shared-gpu' AND state IN ('submitted','uncertain')
        AND COALESCE(poll_until,0)<=? AND pending_receipt_json IS NULL AND provider_receipt_id IS NULL
        AND NOT safety_stop`).run(id,row.account_id!,now);
      if(Number(updated.changes)!==1)return;
      await this.wallet.release(id);
      await this.db.raw.prepare("UPDATE api_usage SET status='failed',error_code='shared_gpu_result_expired',completed_at=? WHERE id=? AND status='pending'").run(now,id);
    });
  }
  async claimPoll(id:string,accountId:string) {
    const now=Date.now(),lease=now+240000;
    const claim=await this.db.raw.prepare(`UPDATE economic_managed_purchases SET poll_until=? WHERE usage_id=? AND account_id=?
      AND state IN ('submitted','uncertain') AND COALESCE(poll_until,0)<=?
      AND EXISTS (SELECT 1 FROM economic_credit_holds h WHERE h.id=economic_managed_purchases.usage_id
        AND h.account_id=economic_managed_purchases.account_id AND h.status='reserved')`).run(lease,id,accountId,now);
    return Number(claim.changes)===1?lease:null;
  }
  async releasePoll(id:string,lease:number) {
    await this.db.raw.prepare("UPDATE economic_managed_purchases SET poll_until=0 WHERE usage_id=? AND poll_until=?").run(id,lease);
  }
  async savePollJob(id:string,accountId:string,lease:number,job:unknown) {
    const saved=await this.db.raw.prepare(`UPDATE economic_managed_purchases SET remote_job_json=? WHERE usage_id=? AND account_id=? AND poll_until=?
      AND state IN ('submitted','uncertain')`).run(JSON.stringify(job),id,accountId,lease);
    if(Number(saved.changes)!==1)throw new Error("managed_poll_claim_lost");
  }
}
