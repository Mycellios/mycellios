import { generateKeyPairSync } from "node:crypto";
import { expect, it } from "vitest";
import { estimateUsage } from "../landing/src/rebrand/pricing-estimate.js";
import { EconomicLedger } from "../src/economy/economic-ledger.js";
import { MeshDatabase } from "../src/storage/database.js";

it("prices the public example at the default network rates before any model overrides", async () => {
  const database = await MeshDatabase.open(":memory:");
  try {
    const ledger = new EconomicLedger(database, {
      receiptSigning: { keyId: "pricing-test", privateKey: generateKeyPairSync("ed25519").privateKey },
    });
    const policies = await ledger.registerDefaultInternalPricing();
    expect(policies.length).toBeGreaterThan(0);
    for (const policy of policies) {
      const gross = 4_000 * policy.inputMicrounitsPerToken + 1_500 * policy.outputMicrounitsPerToken;
      expect(estimateUsage(10).perRequest).toBe(gross / 1_000_000);
    }
  } finally {
    await database.close();
  }
});
