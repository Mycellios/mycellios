import { afterEach, describe, it, expect, vi } from "vitest";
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
  const log = vi.fn((_line: string) => {});
  const backend = nativeFreeBackend(db, allowed ?? undefined, log);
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
  return { backend, models, price, hasCapacity, submit, refresh, answers, log };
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
  it.each(["price", "offline"])("rechecks %s before dispatch", async (reason) => {
    const { backend, models, price, refresh, submit } = fixture();
    await refresh();
    const quote = backend.quote(request);
    if (reason === "price") price.mockResolvedValue({ inputMicrounitsPerToken: 1, outputMicrounitsPerToken: 0 });
    if (reason === "offline") models.mockResolvedValue([]);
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

  const fakeClock = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  afterEach(() => vi.useRealTimers());

  it("waits for the slot to be announced free after the probe instead of cooling the model down", async () => {
    const { backend, refresh, hasCapacity, submit } = fixture();
    await refresh();
    fakeClock();
    hasCapacity.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    const outcome = expect(backend.quote(request).run()).resolves.toMatchObject({ receiptId: "signed" });
    await vi.advanceTimersByTimeAsync(1_000);
    await outcome;
    expect(submit).toHaveBeenCalledTimes(2);
    expect(backend.catalog()).toHaveLength(1);
  });
  it("rechecks zero pricing while waiting for the slot", async () => {
    const { backend, refresh, hasCapacity, price, submit } = fixture();
    await refresh();
    fakeClock();
    hasCapacity.mockResolvedValueOnce(false);
    const outcome = expect(backend.quote(request).run()).rejects.toMatchObject({ notSubmitted: true });
    await vi.advanceTimersByTimeAsync(100);
    price.mockResolvedValue({ inputMicrounitsPerToken: 1, outputMicrounitsPerToken: 0 });
    await vi.advanceTimersByTimeAsync(500);
    await outcome;
    expect(submit).toHaveBeenCalledTimes(1);
  });
  it("gives up on a node that stays busy without submitting or losing its qualification", async () => {
    const { backend, refresh, hasCapacity, submit } = fixture();
    await refresh();
    fakeClock();
    hasCapacity.mockResolvedValue(false);
    const outcome = expect(backend.quote(request).run()).rejects.toMatchObject({ notSubmitted: true });
    await vi.advanceTimersByTimeAsync(11_000);
    await outcome;
    expect(submit).toHaveBeenCalledTimes(1);
    expect(backend.catalog()).toHaveLength(1);
  });
  it("stops waiting for capacity as soon as the client cancels", async () => {
    const { backend, refresh, hasCapacity, submit } = fixture();
    await refresh();
    fakeClock();
    hasCapacity.mockResolvedValue(false);
    const client = new AbortController();
    const outcome = expect(
      backend.quote(request).run(undefined, undefined, undefined, client.signal),
    ).rejects.toMatchObject({ notSubmitted: true });
    await vi.advanceTimersByTimeAsync(100);
    client.abort();
    await outcome;
    expect(vi.getTimerCount()).toBe(0);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(backend.catalog()).toHaveLength(1);
  });
  it("retries a submission refused for capacity but never any other one", async () => {
    const { backend, refresh, submit } = fixture();
    await refresh();
    fakeClock();
    submit.mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "no_capacity" }));
    const outcome = expect(backend.quote(request).run()).resolves.toMatchObject({ receiptId: "signed" });
    await vi.advanceTimersByTimeAsync(1_000);
    await outcome;
    expect(submit).toHaveBeenCalledTimes(3);
    submit.mockRejectedValueOnce(Object.assign(new Error("uncertain"), { busy: true }));
    await expect(backend.quote(request).run()).rejects.toThrow("uncertain");
    expect(submit).toHaveBeenCalledTimes(4);
  });
  it("retries a probe that found the node busy without the failure cooldown", async () => {
    const { backend, refresh, hasCapacity, submit, log } = fixture();
    fakeClock();
    hasCapacity.mockResolvedValue(false);
    await backend.ensureFresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(submit).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join()).toContain("reason=no_capacity");
    hasCapacity.mockResolvedValue(true);
    await vi.advanceTimersByTimeAsync(5_000);
    await backend.ensureFresh();
    await vi.advanceTimersByTimeAsync(0);
    await backend.ensureFresh();
    expect(backend.catalog()).toHaveLength(1);
  });
  it.each([
    ["Claro, Madrid secreto", "reply_not_json"],
    ['{"answer":"secreto"}', "reply_not_envelope"],
    ['{"reply":"secreto"}', "no_tool_call"],
    ['{"call":"get_secreto","arguments":{}}', "unrequested_tool"],
    ['{"call":"get_weather","arguments":{"city":"secreto"}}', "wrong_arguments"],
  ])("probes deterministically and names why %s did not qualify", async (reply, reason) => {
    const { backend, refresh, submit, log } = fixture(reply);
    await refresh();
    expect(backend.catalog()).toEqual([]);
    expect(submit.mock.calls[0]![0]).toMatchObject({ temperature: 0 });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toContain(`model=a reason=${reason}`);
    expect(log.mock.calls[0]![0]).not.toContain("secreto");
  });
  const sized = async (contextLimit: number) => {
    const f = fixture(weather, "a");
    f.models.mockResolvedValue([{ id: "a", replicas: 1, pipelines: 0, contextLimit }]);
    await f.refresh();
    return f;
  };
  it.each([
    [4_096, 1_024, 2_560],
    [16_384, 4_096, 11_264],
    [32_768, 4_096, 27_648],
  ])("serves a %i-token node with limits that fit its window", async (context, output, input) => {
    const { backend, submit } = await sized(context);
    expect(backend.catalog()).toMatchObject([
      { context_length: input + output, max_input_tokens: input, max_output_tokens: output },
    ]);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(() => backend.quote({ ...request, max_tokens: output + 1 })).toThrow("managed_request_too_large");
    expect(backend.quote({ ...request, max_tokens: output })).toMatchObject({
      maximumUsd: "0",
      maximumMicrounits: 0,
    });
  });
  it.each([1_024, 2_048, 4_095])("leaves a %i-token node out without probing it", async (context) => {
    const { backend, submit, log } = await sized(context);
    expect(backend.catalog()).toEqual([]);
    expect(submit).not.toHaveBeenCalled();
    expect(log.mock.calls[0]![0]).toContain("reason=context_too_small");
  });
  it("refuses what does not fit a small window instead of trimming messages or tools", async () => {
    const { backend, submit, answers } = await sized(4_096);
    const long = { ...request, messages: [{ role: "user", content: "a".repeat(12_000) }] };
    expect(() => backend.quote(long)).toThrow("managed_request_too_large");
    const description = "d".repeat(12_000);
    const heavy = { ...request, tools: [{ type: "function", function: { name: "ask_user", description } }] };
    expect(() => backend.quote(heavy)).toThrow("managed_request_too_large");
    expect(submit).toHaveBeenCalledTimes(1);
    const content = "inicio " + "a".repeat(8_000) + " fin";
    answers[0] = "Hola";
    await backend.quote({ ...request, messages: [{ role: "user", content }] }).run();
    expect(submit.mock.calls[1]![0]).toMatchObject({ messages: [{ role: "user", content }], max_tokens: 256 });
  });
  it("sends a turn that only fits the large window to the large node", async () => {
    const f = fixture(weather, null);
    const node = (id: string, contextLimit: number) => ({ id, replicas: 1, pipelines: 0, contextLimit });
    f.answers[1] = weather;
    f.models.mockResolvedValue([node("small", 4_096), node("large", 16_384)]);
    await f.refresh();
    f.answers.push("Hola");
    await f.backend.quote({ ...request, messages: [{ role: "user", content: "a".repeat(20_000) }] }).run();
    expect(f.submit.mock.calls.at(-1)![0].model).toBe("large");
  });
  it("says once why connected capacity is not eligible", async () => {
    const { backend, models, refresh, log } = fixture();
    models.mockResolvedValue([{ id: "a", replicas: 1, pipelines: 0, contextLimit: 2_048 }]);
    await refresh();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6_000);
    await backend.ensureFresh();
    clock.mockRestore();
    expect(log.mock.calls).toEqual([["mycellios_free_native model=a reason=context_too_small"]]);
  });

  // Settles background probes without advancing the clock.
  const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r));
  };
  async function qualifiedFixture() {
    const f = fixture();
    fakeClock();
    await f.refresh();
    expect(f.backend.catalog()).toHaveLength(1);
    f.answers.length = 0;
    return f;
  }
  /** Holds the next submission until released, so a probe stays in flight. */
  function hold(f: ReturnType<typeof fixture>) {
    let release!: (text: string) => void;
    const text = new Promise<string>((r) => (release = r));
    f.submit.mockImplementationOnce(async () => {
      async function* events(): AsyncIterable<JobStreamEvent> {
        const result = { text: await text, jobId: "job", finishReason: "stop", metrics: {} } as CompletionResult;
        yield { type: "completed", result };
      }
      return { events: events(), jobId: "job", sessionId: "session" };
    });
    return async (reply: string) => {
      release(reply);
      await flush();
    };
  }
  async function at(f: ReturnType<typeof fixture>, ms: number) {
    await vi.advanceTimersByTimeAsync(ms);
    await f.backend.ensureFresh();
    await flush();
  }

  it("requalifies a model that dropped out during dispatch as soon as it is listed again", async () => {
    const f = await qualifiedFixture();
    const quote = f.backend.quote(request);
    f.models.mockResolvedValueOnce([]);
    await expect(quote.run()).rejects.toMatchObject({ notSubmitted: true });
    expect(f.backend.catalog()).toEqual([]);
    const release = hold(f);
    await at(f, 6_000);
    expect(f.submit).toHaveBeenCalledTimes(2);
    expect(f.backend.catalog()).toEqual([]);
    await release(weather);
    expect(f.backend.catalog()).toHaveLength(1);
  });
  it("renews before expiry without leaving the catalog", async () => {
    const f = await qualifiedFixture();
    const release = hold(f);
    await at(f, 240_001);
    expect(f.submit).toHaveBeenCalledTimes(2);
    expect(f.backend.catalog()).toHaveLength(1);
    await release(weather);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.backend.catalog()).toHaveLength(1);
  });
  it("keeps a late renewal listed only for a bounded grace", async () => {
    const f = await qualifiedFixture();
    hold(f);
    await at(f, 300_001);
    expect(f.submit).toHaveBeenCalledTimes(2);
    expect(f.backend.catalog()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.backend.catalog()).toEqual([]);
    expect(() => f.backend.quote(request)).toThrow("managed_model_unavailable");
  });
  it("drops a model as soon as its renewal fails", async () => {
    const f = await qualifiedFixture();
    f.answers.push('{"reply":"no"}');
    await at(f, 240_001);
    expect(f.backend.catalog()).toEqual([]);
  });
  it("keeps a busy renewal only until the grace ends", async () => {
    const f = await qualifiedFixture();
    f.hasCapacity.mockResolvedValue(false);
    await at(f, 300_001);
    expect(f.backend.catalog()).toHaveLength(1);
    await at(f, 60_000);
    expect(f.backend.catalog()).toEqual([]);
  });
  it("ignores a renewal that finishes after its model was removed", async () => {
    const f = await qualifiedFixture();
    const stale = hold(f);
    await at(f, 240_001);
    const listed = await f.models();
    f.models.mockResolvedValue([]);
    await at(f, 6_000);
    await stale(weather);
    expect(f.backend.catalog()).toEqual([]);
    f.models.mockResolvedValue(listed);
    hold(f);
    await at(f, 6_000);
    expect(f.submit).toHaveBeenCalledTimes(3);
    expect(f.backend.catalog()).toEqual([]);
  });
});
