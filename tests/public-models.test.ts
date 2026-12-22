import { expect, it, vi } from "vitest";
import type { EconomicLedger } from "../src/economy/economic-ledger.js";
import { mycelliosModelCatalog } from "../src/coordinator/model-credit-pricing.js";
import { cachedPublicModels, publicModels } from "../src/coordinator/public-models.js";
import { isFreeModel } from "../src/contracts/public-models.js";

it("publishes only usable prices and public capabilities, without inventory, aliases or worker metadata", async () => {
  const ledger = { resolvePricingPolicy: async (id: string) => id === "unpriced" ? null :
    { inputMicrounitsPerToken: 1, outputMicrounitsPerToken: 3 } } as unknown as EconomicLedger;
  const catalog = await mycelliosModelCatalog(["qwen", "mycellios-qwen3-embedding-0.6b", "mycellios-qwen3-embedding-4b", "unpriced", "agent-credit-lab-test", "tiny", "mycellios-kokoro-es"].map(id =>
    ({ id, replicas: 2, pipelines: 0, contextLimit: id === "tiny" ? 128 : 32768 })), ledger, {
    catalog: async () => [{
      id: "mycellios/managed/free", name: "Free", modality: "text", processing: "external",
      owned_by: "mycellios", aliases: ["internal"],
      pricing: { input: "0", output: "0.00", unit: "token", currency: "credits", serviceFeeBasisPoints: 400 },
    }],
    inventory: async () => [{ id: "hidden", name: "hidden", available: false, processing: "external",
      provider: "upstream", inputModalities: [], outputModalities: ["text"], pricing: null }],
  });
  const result = publicModels(catalog, []);
  expect(result.map(m => [m.id, m.launch, isFreeModel(m)])).toEqual([
    ["qwen", "chat", false], ["tiny", "api", false], ["mycellios-kokoro-es", "api", false], ["mycellios/managed/free", "chat", true],
  ]);
  expect(result[0]).toMatchObject({ context: 32768, source: "network", price: { input: "0.000001", output: "0.000003", maximum: true } });
  expect(JSON.stringify(result)).not.toMatch(/internal|replicas|pipelines|hidden|upstream/);
});

it("does not round a request charge down to free or launch frame-dependent video in Studio", () => {
  const offer = { id: "video", name: "Video", modality: "video", provider: "Mycellios", processing: "external",
    currency: "credits", serviceFeeBasisPoints: 400, estimate: "maximum", voices: [], durations: [10], maximumCreditsMicrounits: 1 } as const;
  const [model] = publicModels({ object: "list", data: [] }, [{ ...offer, voices: [], durations: [10], requiresFirstFrame: true }]);
  expect(model?.launch).toBe("api");
  expect(isFreeModel(model!)).toBe(false);
  expect(isFreeModel({ ...model!, price: { input: "0", output: "0", maximum: false, request: "0.000000000000000001" } })).toBe(false);
});

it("shares in-flight reads and recovers after an outage", async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue([]);
  const get = cachedPublicModels(read);
  const initial = get();
  expect(get()).toBe(initial);
  await expect(initial).rejects.toThrow("offline");
  await expect(get()).resolves.toEqual([]);
  await get();
  expect(read).toHaveBeenCalledTimes(2);
});

it("serves the anonymous catalog through the coordinator without inventing capacity", async () => {
  const { createCoordinator } = await import("../src/coordinator/server.js");
  const runtime = await createCoordinator({
    host: "127.0.0.1", port: 8787, apiAccessEnabled: true, databasePath: ":memory:", requestTimeoutMs: 30000,
  });
  try {
    const response = await runtime.app.inject({ method: "GET", url: "/public/v1/models" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ data: [] });
    expect(response.headers["set-cookie"]).toBeUndefined();
  } finally {
    await runtime.close();
  }
});

it("waits for current chat prices but bounds an external outage", async () => {
  const { freshPublicCatalog } = await import("../src/coordinator/public-models.js");
  let ready = false;
  const provider = {
    ensureFresh: async () => { await Promise.resolve(); ready = true; },
    catalog: () => ready ? ["current"] : [],
  };
  expect(await freshPublicCatalog(provider)).toEqual(["current"]);
  vi.useFakeTimers();
  try {
    const stalled = freshPublicCatalog({ ...provider, ensureFresh: () => new Promise<void>(() => {}) });
    await vi.advanceTimersByTimeAsync(3000);
    expect(await stalled).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});
