import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createCoordinator } from "../src/coordinator/server.js";
import { refreshReference, rankReference } from "../src/coordinator/artificial-analysis.js";

let directory: string;
const day = 86_400_000;
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), "aa-")); });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });
function page(n: number) {
  return {
    intelligence_index_version: 5.1,
    pagination: { page: n, page_size: 1, total_pages: 2, has_more: n === 1 },
    data: [{
      id: String(n), slug: "model-" + n, privateExtra: "discard",
      evaluations: {
        artificial_analysis_intelligence_index: 50 - n,
        artificial_analysis_coding_index: null,
        artificial_analysis_agentic_index: null,
        artificial_analysis_finance_and_accounting_index: n + 10,
        artificial_analysis_strategy_and_ops_index: n + 20,
        artificial_analysis_legal_index: n + 30,
        artificial_analysis_healthcare_and_medical_index: n + 40,
        artificial_analysis_engineering_index: n,
        artificial_analysis_economics_index: n === 1 ? null : 0,
      },
    }],
  };
}
const request = () => vi.fn(async (url: string, options: RequestInit) => {
  expect(options.redirect).toBe("error");
  expect(options.headers).toEqual({ "x-api-key": "fake-secret" });
  expect(options.signal).toBeInstanceOf(AbortSignal);
  return Response.json(page(url.endsWith("?page=2") ? 2 : 1));
});

it("reserves one daily sync before fetching and ranks only explicit cached slugs", async () => {
  const get = request();
  const sync = (now: number) => refreshReference(directory, "fake-secret", { get, now });
  await Promise.all([sync(day), sync(day)]);
  await sync(2 * day - 1);
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    "https://artificialanalysis.ai/api/v2/language/models/free",
    "https://artificialanalysis.ai/api/v2/language/models/free?page=2",
  ]);
  const path = join(directory, "models.json");
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(readFileSync(path, "utf8")).not.toMatch(/fake-secret|discard/);
  const allowed = ["model-2", "model-1"];
  expect(rankReference(directory, "engineering", allowed).ranking[0]?.slug).toBe("model-2");
  expect(rankReference(directory, "intelligence", allowed).ranking[0]?.slug).toBe("model-1");
  expect(rankReference(directory, "economics", allowed).ranking).toEqual([{slug: "model-2", score: 0}]);
  expect(rankReference(directory, "engineering", ["model-1"]).ranking).toEqual([{slug: "model-1", score: 1}]);
  expect(() => rankReference(directory, "engineering", [])).toThrow();
  for (const retired of ["coding", "agentic", "unknown"]) {
    expect(() => rankReference(directory, retired, allowed)).toThrow();
  }
  for (const [name, score] of Object.entries({
    finance_and_accounting: 12, strategy_and_ops: 22, legal: 32, healthcare_and_medical: 42,
  })) {
    expect(rankReference(directory, name, allowed).ranking[0]).toEqual({ slug: "model-2", score });
  }
});
it("keeps collection opt-in and runs BenchLab offline", async () => {
  const get = request();
  await refreshReference(directory, " ", { get, now: day });
  expect(get).not.toHaveBeenCalled();
  await refreshReference(directory, "fake-secret", { get, now: day });
  const output = execFileSync(process.execPath, [
    "--import", "tsx", "src/benchlab/reference-cli.ts", directory, "engineering", "model-1",
  ], { encoding: "utf8", env: { PATH: process.env.PATH } });
  expect(JSON.parse(output)).toEqual({
    attribution: "Artificial Analysis https://artificialanalysis.ai",
    updatedAt: day, intelligenceIndexVersion: 5.1, specialty: "engineering", ranking: [{ slug: "model-1", score: 1 }],
  });
});
it.each([
  () => Response.json({ ...page(2), intelligence_index_version: 6 }),
  () => new Response(null, { status: 429 }),
  () => Response.json(page(1)),
  () => Response.json({ ...page(2), data: [] }),
  () => Response.json({ ...page(2), data: [{ slug: "bad" }] }),
  () => new Response(" ".repeat(2 ** 21) + JSON.stringify(page(2))),
  () => { throw new Error("fake-secret"); },
])("preserves the complete snapshot and throttles failed second pages %#", async (failure) => {
  const get = request();
  const sync = (now: number) => refreshReference(directory, "fake-secret", { get, now });
  await sync(day);
  get.mockResolvedValueOnce(Response.json(page(1))).mockImplementationOnce(async () => failure());
  await expect(sync(2 * day)).rejects.toThrow("Reference sync failed");
  await sync(3 * day - 1);
  expect(get).toHaveBeenCalledTimes(4);
  expect(rankReference(directory, "engineering", ["model-2"]).updatedAt).toBe(day);
  await sync(3 * day);
  expect(get).toHaveBeenCalledTimes(6);
});

it("aborts the in-flight reference request when the coordinator closes", async () => {
  const pending = Promise.withResolvers<Response>();
  let signal: AbortSignal | null | undefined;
  vi.stubEnv("ARTIFICIAL_ANALYSIS_API_KEY", "fake-secret");
  vi.stubGlobal("fetch", (url: string, options: RequestInit) => {
    if (!url.startsWith("https://artificialanalysis.ai/")) throw new Error("Unexpected request");
    signal = options.signal;
    return pending.promise;
  });
  try {
    const runtime = await createCoordinator({
      host: "127.0.0.1", port: 0, databasePath: join(directory, "coordinator.db"), requestTimeoutMs: 5_000,
    });
    const initiallyAborted = signal?.aborted;
    const closing = runtime.close();
    const aborted = signal?.aborted;
    pending.resolve(Response.json(page(1)));
    await closing;
    expect(initiallyAborted).toBe(false);
    expect(aborted).toBe(true);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
