import { describe, it, expect, vi } from "vitest";
import type { MeshDatabase } from "../src/storage/database.js";
import type { EconomicLedger } from "../src/economy/economic-ledger.js";
import type { CompletionResult } from "../src/contracts/types.js";
import type { JobStreamEvent } from "../src/coordinator/mesh-service.js";
import { nativeFreeBackend, bindFreeNative } from "../src/coordinator/managed-free-native.js";
import { FREE_ROUTE_ID } from "../src/coordinator/managed-free-offers.js";

const request = { model: FREE_ROUTE_ID, messages: [{ role: "user", content: "hola" }] };
const weather = JSON.stringify({ call: "get_weather", arguments: { city: "Madrid" } });
function fixture(probe = weather, allowed: string | null = "a,b") {
  const db = {} as MeshDatabase;
  const backend = nativeFreeBackend(db, allowed ?? undefined);
  const models = vi.fn(async () => [{ id: "a", replicas: 1, pipelines: 1, contextLimit: 65_536 }]);
  const price = vi.fn(async (_id: string, _route: string) => ({
    inputMicrounitsPerToken: 0,
    outputMicrounitsPerToken: 0,
  }));
  const hasCapacity = vi.fn(async (_chat: { model: string }) => true);
  const answers = [probe, "Hola"];
  const submit = vi.fn(async (_chat: { model: string }) => {
    const result = {
      text: answers.shift(),
      jobId: "job",
      finishReason: "stop",
      metrics: { inputTokens: 40, outputTokens: 15 },
    } as CompletionResult;
    async function* events(): AsyncIterable<JobStreamEvent> {
      yield { type: "completed", result };
    }
    return { events: events(), jobId: "job", sessionId: "session" };
  });
  bindFreeNative(db, {
    models,
    ledger: { resolvePricingPolicy: price } as unknown as EconomicLedger,
    service: { submit, hasCapacity, cancel: async () => true },
    receipt: async (e) => ({ ...e, result: { ...e.result, executionReceiptId: "signed" } }),
  });
  async function refresh() {
    await backend.ensureFresh();
    await new Promise<void>((r) => setImmediate(r));
    await backend.ensureFresh();
  }
  return { backend, models, price, hasCapacity, submit, refresh, answers };
}

describe("native capacity for Mycellios Free", () => {
  it("admits nothing under an empty operator restriction or without a scoped scheduler", async () => {
    const restricted = fixture(weather, "");
    await restricted.refresh();
    expect(restricted.backend.catalog()).toEqual([]);
    expect(restricted.submit).not.toHaveBeenCalled();
    const isolated = nativeFreeBackend({} as MeshDatabase, "a");
    await isolated.ensureFresh();
    expect(isolated.catalog()).toEqual([]);
  });
  it("rejects even a single paid pipeline and ignores unlisted capacity", async () => {
    const { backend, price, submit, refresh, models } = fixture();
    models.mockResolvedValue(
      ["a", "unlisted"].map((id) => ({ id, replicas: 1, pipelines: 1, contextLimit: 65536 })),
    );
    price.mockImplementation(async (_id, route) => ({
      inputMicrounitsPerToken: 0,
      outputMicrounitsPerToken: Number(route === "distributed-pipeline"),
    }));
    await refresh();
    expect(backend.catalog()).toEqual([]);
    expect(submit).not.toHaveBeenCalled();
  });
  it("admits every compatible zero-priced model as it joins and moves on when one has no capacity", async () => {
    const { backend, models, hasCapacity, submit, refresh, answers } = fixture(weather, null);
    const node = (id: string, contextLimit: number) => ({ id, replicas: 1, pipelines: 0, contextLimit });
    models.mockResolvedValue([node("first", 65_536)]);
    await refresh();
    expect(backend.catalog()).toHaveLength(1);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6_000);
    answers[0] = weather;
    models.mockResolvedValue([node("first", 65_536), node("joined", 32_768), node("jev", 65_536)]);
    await refresh();
    clock.mockRestore();
    expect(submit.mock.calls.map(([chat]) => chat.model)).toEqual(["first", "joined"]);
    hasCapacity.mockImplementation(async (chat) => chat.model === "joined");
    answers[0] = "Hola";
    const quote = backend.quote(request);
    expect(quote.body).not.toHaveProperty("privacy");
    expect(await quote.run()).toMatchObject({ usd: "0", receiptId: "signed" });
    expect(submit.mock.calls.at(-1)![0].model).toBe("joined");
  });
  it("does not treat plain text as proof of tool use", async () => {
    const { backend, refresh, submit } = fixture("Madrid");
    await refresh();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(backend.catalog()).toEqual([]);
  });
  it("probes once and binds the zero quote to a native receipt", async () => {
    const { backend, refresh, submit } = fixture();
    await Promise.all([refresh(), refresh()]);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(backend.catalog()).toMatchObject([{ id: FREE_ROUTE_ID, recommended: true }]);
    const quote = backend.quote(request);
    expect(quote).toMatchObject({ maximumUsd: "0", maximumMicrounits: 0 });
    expect(await quote.run()).toMatchObject({
      usd: "0",
      receiptId: "signed",
      inputTokens: 40,
      outputTokens: 15,
      response: { model: FREE_ROUTE_ID, choices: [{ message: { content: "Hola" } }] },
    });
    expect(submit).toHaveBeenCalledTimes(2);
  });
  it.each(["price", "offline", "capacity"])("rechecks %s before dispatch", async (reason) => {
    const { backend, models, price, hasCapacity, refresh, submit } = fixture();
    await refresh();
    const quote = backend.quote(request);
    if (reason === "price") price.mockResolvedValue({ inputMicrounitsPerToken: 1, outputMicrounitsPerToken: 0 });
    if (reason === "offline") models.mockResolvedValue([]);
    if (reason === "capacity") hasCapacity.mockResolvedValue(false);
    await expect(quote.run()).rejects.toMatchObject({ notSubmitted: true });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(backend.catalog()).toEqual([]);
  });
  it("honors an explicit welcome tool and excludes guests from native job persistence", async () => {
    const { backend, refresh, answers } = fixture();
    await refresh();
    expect(() => backend.quote(request, "guest:one")).toThrow("managed_model_unavailable");
    const choice = { type: "function", function: { name: "ask_user" } };
    const input = { ...request, tools: [choice], tool_choice: choice };
    expect(() => backend.quote({ ...input, tools: [] })).toThrow("managed_request_unsupported");
    answers[0] = JSON.stringify({ call: "ask_user", arguments: { question: "¿Qué quieres hacer?" } });
    const result = await backend.quote(input, "user").run();
    expect(result.response.choices).toMatchObject([
      {
        finish_reason: "tool_calls",
        message: {
          tool_calls: [{ function: { name: "ask_user", arguments: '{"question":"¿Qué quieres hacer?"}' } }],
        },
      },
    ]);
  });
  it("does not accept routing overrides or return unrequested tool calls", async () => {
    const { backend, refresh, answers } = fixture();
    await refresh();
    expect(() => backend.quote({ ...request, model: "paid" })).toThrow();
    expect(() => backend.quote({ ...request, session_id: "foreign" })).toThrow();
    answers[0] = weather;
    const quote = backend.quote({ ...request, tools: [{ type: "function", function: { name: "ask_user" } }] });
    await expect(quote.run()).rejects.toThrow("managed_stream_tool_invalid");
  });
});
