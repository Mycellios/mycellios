import { describe, expect, it } from "vitest";
import { deploymentSchema, workerConfigSchema } from "../src/contracts/schemas.js";
import { loadCoordinatorConfig } from "../src/core/config.js";

const model = "mycellios-free-qwen";
const deployment = { modelDigest: "sha256:" + "1".repeat(64), activationId: "sha256:" + "2".repeat(64), contextLimit: 4096 };
const adapter = { kind: "mycellios-pipeline", baseUrl: "http://127.0.0.1:8080", model };
const worker = { region: "test", offeredVramMb: 4096, limits: {}, deployment };

describe("voluntary replicas", () => {
  it("requires a separate alias and explicit consent at the worker", () => {
    const parse = (model: string, voluntaryFree?: boolean) =>
      workerConfigSchema.safeParse({ ...worker, adapter: { ...adapter, model, voluntaryFree } }).success;
    expect(parse(model)).toBe(false);
    expect(parse(model, false)).toBe(false);
    expect(parse("qwen", true)).toBe(false);
    expect(parse("qwen")).toBe(true);
    expect(parse(model, true)).toBe(true);
  });

  it("enforces consent on the wire even for workers that bypass local config", () => {
    const row = { ...deployment, deploymentId: "test", model, adapter: adapter.kind,
      mode: "replica", peakVramMb: 2048, maxConcurrency: 1, freeSlots: 1, tokensPerSecond: 2,
      ttftMs: 200, verificationState: "pending", throughputSource: "default", dataLocality: "local" };
    expect(deploymentSchema.safeParse(row).success).toBe(false);
    expect(deploymentSchema.parse({ ...row, voluntaryFree: true }).voluntaryFree).toBe(true);
    expect(deploymentSchema.safeParse({ ...row, voluntaryFree: true, model: "qwen" }).success).toBe(false);
  });

  it("defaults to no voluntary aliases and reads only the operator list", () => {
    expect(loadCoordinatorConfig({}).voluntaryFreeReplicas).toEqual([]);
    expect(loadCoordinatorConfig({ MYCELLIOS_VOLUNTARY_FREE_REPLICAS: " " + model + ", " }).voluntaryFreeReplicas).toEqual([model]);
  });
});
