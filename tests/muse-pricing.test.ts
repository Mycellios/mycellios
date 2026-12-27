import { generateKeyPairSync } from "node:crypto";
import postgres from "postgres";
import { expect, it } from "vitest";
import { MUSE_MODEL } from "../src/contracts/muse.js";
import { ApiAccessManager } from "../src/coordinator/api-access.js";
import { vastPrice } from "../src/coordinator/managed-vast.js";
import { nativeCreditMetadata } from "../src/coordinator/model-credit-pricing.js";
import { sha256Text } from "../src/core/json.js";
import { ContributionCreditWallet } from "../src/economy/contribution-credit-wallet.js";
import { EconomicLedger, musePricingId, nativeUsageMicrounits } from "../src/economy/economic-ledger.js";
import { managedCharge } from "../src/economy/managed-pricing.js";
import { MeshDatabase } from "../src/storage/database.js";
import { createContributionSchema } from "./fixtures/contribution-postgres.js";

function ledgerFor(db: MeshDatabase) {
  return new EconomicLedger(db, { receiptSigning: { keyId: "test", privateKey: generateKeyPairSync("ed25519").privateKey } });
}

it("prices native Muse replicas once at the published tariff without falling back to the wildcard", async () => {
  const db = await MeshDatabase.open(":memory:");
  try {
    const ledger = ledgerFor(db);
    const wildcard = { modelId: "*", routeClass: "remote-replica", version: 1, inputMicrounitsPerToken: 1,
      outputMicrounitsPerToken: 4, platformFeeBps: 1500, effectiveAt: 0, retiredAt: null };
    await ledger.registerPricingPolicy(wildcard);
    expect(await ledger.resolvePricingPolicy(MUSE_MODEL, "remote-replica", 1)).toBeNull();
    await ledger.registerDefaultInternalPricing();
    expect(await ledger.resolvePricingPolicy(MUSE_MODEL, "distributed-pipeline", 1)).toBeNull();
    const policy = (await ledger.resolvePricingPolicy(MUSE_MODEL, "remote-replica", 1))!;
    expect(policy.id).toBe(musePricingId);
    await expect(ledger.registerPricingPolicy({ ...wildcard, modelId: MUSE_MODEL, version: 2 }))
      .rejects.toThrow("invalid_muse_pricing");
    expect(await nativeCreditMetadata(ledger, { id: MUSE_MODEL, replicas: 4, pipelines: 0 }))
      .toMatchObject({ creditEligible: true, pricing: { input: "0.00000005", output: "0.0000002" } });
    for (const [input, output] of [[0, 0], [1, 1], [16, 1], [17, 1], [1000000, 0], [0, 1000000], [523264, 32768]] as const) {
      expect(nativeUsageMicrounits(policy, input, output)).toBe(BigInt(managedCharge(vastPrice(input, output)).totalMicrounits));
    }
    await db.raw.prepare("UPDATE pricing_policies SET input_microunits_per_token=2 WHERE id=?").run(policy.id);
    await expect(ledger.resolvePricingPolicy(MUSE_MODEL, "remote-replica", 1)).rejects.toThrow("invalid_muse_pricing");
  } finally {
    await db.close();
  }
});

const postgresUrl = process.env.MYCELLIOS_REFERRAL_TEST_POSTGRES_URL;
it.skipIf(!postgresUrl)("credits one owner for four separate simulated Muse devices with atomic payer holds", async () => {
  const sql = postgres(postgresUrl!, { max: 1, onnotice: () => {} });
  const schema = "muse_test_" + Math.random().toString(36).slice(2);
  let db: MeshDatabase | undefined;
  try {
    await createContributionSchema(sql, schema);
    db = await MeshDatabase.openPostgres(postgresUrl!, schema);
    const ledger = ledgerFor(db);
    await ledger.registerDefaultInternalPricing();
    const wallet = new ContributionCreditWallet(db, ledger, true);
    await wallet.initialize();
    const api = new ApiAccessManager(db, { starterTokens: 0, requestsPerMinute: 100, maxConcurrent: 10, maxActiveKeys: 2 }, {}, true);
    await api.getOrCreateAccount("payer");
    await api.getOrCreateAccount("owner");
    const now = Date.now();
    await db.raw.prepare(`INSERT INTO economic_promotional_grants
      (id,account_id,issued_by,reason,amount_microunits,created_at,expires_at) VALUES ('test','payer','test','test',2000,?,?)`)
      .run(now, now + 600000);
    for (const nodeId of ["replica-1", "replica-2", "replica-3", "replica-4"]) {
      const jobId = "job-" + nodeId;
      const request = { model: MUSE_MODEL, messages: [{ role: "user" as const, content: "x".repeat(200) }],
        max_tokens: 50, temperature: 0 };
      const usage = await api.beginUsage("payer", null, request, true);
      await wallet.reserve(usage.id, "payer", request);
      const inputBound = Buffer.byteLength(JSON.stringify(request.messages)) + 64;
      expect(await wallet.reserved("payer")).toBe(Math.ceil((inputBound + 4 * request.max_tokens) / 20));
      const executionReceiptId = sha256Text(jobId);
      const evidence = {
        schema: "mycellios-physical-contribution-evidence/1", id: sha256Text(nodeId), jobId, executionReceiptId,
        traceDigest: sha256Text("trace-" + nodeId), physicalBoundaryCount: 0, observedFrom: now, observedUntil: now, createdAt: now,
        participants: [{ nodeId, workerId: nodeId, physicalIdentityDigest: sha256Text("host-" + nodeId),
          canaryEvidenceIds: [sha256Text("canary-" + nodeId)], stageCount: 1 }],
      };
      await db.raw.prepare(`INSERT INTO economic_contribution_evidence
        (id,job_id,execution_receipt_id,trace_digest,evidence_json,created_at) VALUES (?,?,?,?,?,?)`)
        .run(evidence.id, jobId, executionReceiptId, evidence.traceDigest, JSON.stringify(evidence), now);
      const tiny = nodeId === "replica-4";
      const input = { jobId, executionReceiptId, contributionEvidenceId: evidence.id, pricingPolicyId: musePricingId,
        executionRecovery: { mode: "none" as const, attempts: 1, replayedTokenEvents: 0 }, payerAccountId: "payer",
        inputTokens: tiny ? 1 : 200, outputTokens: tiny ? 1 : 50, contributors: [{ nodeId, weight: 1 }], createdAt: now };
      await expect(wallet.settle(input)).rejects.toThrow("contribution_hold_missing");
      await wallet.attach(usage.id, jobId);
      await expect(wallet.settle({ ...input, payerAccountId: "owner" })).rejects.toThrow("contribution_settlement_invalid");
      await expect(wallet.settle(input)).rejects.toThrow("contribution_owner_changed");
      await db.raw.prepare(`INSERT INTO node_ownership
        (identity_kind,identity_id,account_id,credential_fingerprint,status,generation,created_at,updated_at)
        VALUES ('device',?,'owner',?,'active',1,?,?)`).run(nodeId, sha256Text("key-" + nodeId), now, now);
      const result = await wallet.settle(input);
      expect(result).toMatchObject({ grossMicrounits: tiny ? 1 : 20, providerMicrounits: tiny ? 1 : 17,
        platformMicrounits: tiny ? 0 : 3 });
      expect(await wallet.settle(input)).toEqual(result);
      expect(await wallet.reserved("payer")).toBe(0);
    }
    expect((await wallet.summary("account", "payer")).balanceMicrounits).toBe(1939);
    expect((await wallet.summary("account", "owner")).contributionEarnedMicrounits).toBe(52);
    expect(await ledger.balance("platform", "mycellios")).toBe(9);
  } finally {
    await db?.close();
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await sql.end();
  }
}, 20000);
