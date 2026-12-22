import { generateKeyPairSync } from "node:crypto";
import { expect, it } from "vitest";
import { catalogRates, estimateUsage, taskExamples } from "../landing/src/rebrand/pricing-estimate.js";
import { EconomicLedger } from "../src/economy/economic-ledger.js";
import { MeshDatabase } from "../src/storage/database.js";
import { mycelliosModelCatalog } from "../src/coordinator/model-credit-pricing.js";
import { publicModels } from "../src/coordinator/public-models.js";

it("reprices the same reference text with current network policies and drops offline models", async () => {
  const database = await MeshDatabase.open(":memory:");
  try {
    const ledger = new EconomicLedger(database, {
      receiptSigning: { keyId: "pricing-test", privateKey: generateKeyPairSync("ed25519").privateKey },
    });
    await ledger.registerDefaultInternalPricing();
    const read = async (replicas: number) => {
      const catalog = await mycelliosModelCatalog([{id: "test-model", replicas, pipelines: 0}], ledger, null);
      return catalogRates({ data: publicModels(catalog, []) });
    };
    const [first] = await read(1);
    expect(first?.maximum).toBe(true);
    const email = taskExamples[0];
    expect(estimateUsage(first!, email, 10).perTask).toBe((email.input + 4 * email.output) / 1e6);
    await ledger.registerPricingPolicy({
      modelId: "test-model", routeClass: "remote-replica", version: 1,
      inputMicrounitsPerToken: 3, outputMicrounitsPerToken: 7, platformFeeBps: 1500,
      effectiveAt: 0, retiredAt: null,
    });
    const [updated] = await read(1);
    expect(estimateUsage(updated!, email, 10).total).toBeCloseTo((3 * email.input + 7 * email.output) * 300 / 1e6, 10);
    expect(await read(0)).toEqual([]);
  } finally {
    await database.close();
  }
});
