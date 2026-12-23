import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createCoordinator } from "../src/coordinator/server.js";
import { refreshReference, rankReference, startReferenceSync } from "../src/coordinator/artificial-analysis.js";

let directory: string;
const day = 86_400_000;
beforeEach(() => {
  vi.stubEnv("ARTIFICIAL_ANALYSIS_PRO", undefined);
  vi.stubEnv("MYCELLIOS_MODEL_RANKINGS_PATH", undefined);
  vi.stubEnv("ARTIFICIAL_ANALYSIS_WEB", undefined);
  directory = mkdtempSync(join(tmpdir(), "aa-"));
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(directory, { recursive: true, force: true }); });
function page(n: number, benchmarks: { frontiercode_v2_0?: number | null; automationbench_aa?: number | null } = {}) {
  return {
    intelligence_index_version: 5.1,
    pagination: { page: n, page_size: 1, total_pages: 2, has_more: n === 1 },
    data: [{
      id: String(n), slug: "model-" + n, privateExtra: "discard",
      evaluations: {
        artificial_analysis_intelligence_index: 50 - n,
        artificial_analysis_coding_index: null,
        artificial_analysis_agentic_index: null,
        frontiercode_v2_0: benchmarks.frontiercode_v2_0 ?? null,
        automationbench_aa: benchmarks.automationbench_aa ?? null,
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
const request = (makePage: (n: number) => unknown = (n) => page(n)) => vi.fn(async (url: string, options: RequestInit) => {
  expect(options.redirect).toBe("error");
  expect(options.headers).toEqual({ "x-api-key": "fake-secret" });
  expect(options.signal).toBeInstanceOf(AbortSignal);
  return Response.json(makePage(url.endsWith("?page=2") ? 2 : 1));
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
  expect(() => rankReference(directory, "unknown", allowed)).toThrow();
  // Free snapshots carry no benchmark scores.
  expect(rankReference(directory, "coding", allowed)).toMatchObject({
    specialty: "coding", benchmark: "FrontierCode 2.0", ranking: [],
  });
  expect(rankReference(directory, "agentic", allowed)).toMatchObject({
    specialty: "agentic", benchmark: "AutomationBench-AA", ranking: [],
  });
  for (const [name, score] of Object.entries({
    finance_and_accounting: 12, strategy_and_ops: 22, legal: 32, healthcare_and_medical: 42,
  })) {
    expect(rankReference(directory, name, allowed).ranking[0]).toEqual({ slug: "model-2", score });
  }
});
it("uses the Pro catalog for coding and agentic benchmarks only when opted in", async () => {
  const get = request((n) => page(n, {
    frontiercode_v2_0: n === 1 ? 0.4 : 0.8,
    automationbench_aa: n === 1 ? 0.9 : null,
  }));
  await refreshReference(directory, "fake-secret", { get, now: day, pro: true });
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    "https://artificialanalysis.ai/api/v2/language/models",
    "https://artificialanalysis.ai/api/v2/language/models?page=2",
  ]);
  const allowed = ["model-2", "model-1"];
  expect(rankReference(directory, "coding", allowed)).toEqual({
    updatedAt: day, intelligenceIndexVersion: 5.1, specialty: "coding",
    benchmark: "FrontierCode 2.0",
    ranking: [{ slug: "model-2", score: 0.8 }, { slug: "model-1", score: 0.4 }],
  });
  // A null AutomationBench-AA score is excluded, not replaced by another index.
  expect(rankReference(directory, "agentic", allowed)).toMatchObject({
    benchmark: "AutomationBench-AA", ranking: [{ slug: "model-1", score: 0.9 }],
  });
});

it("reads ARTIFICIAL_ANALYSIS_PRO=true and keeps the free endpoint by default", async () => {
  const get = request();
  vi.stubEnv("ARTIFICIAL_ANALYSIS_PRO", "true");
  vi.stubEnv("ARTIFICIAL_ANALYSIS_WEB", "true");
  try {
    await refreshReference(directory, "fake-secret", { get, now: day });
  } finally {
    vi.unstubAllEnvs();
  }
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    "https://artificialanalysis.ai/api/v2/language/models",
    "https://artificialanalysis.ai/api/v2/language/models?page=2",
  ]);
  vi.stubEnv("ARTIFICIAL_ANALYSIS_PRO", "false");
  try {
    await refreshReference(directory, "fake-secret", { get, now: 2 * day });
  } finally {
    vi.unstubAllEnvs();
  }
  expect(get.mock.calls.slice(2).map(([url]) => url)).toEqual([
    "https://artificialanalysis.ai/api/v2/language/models/free",
    "https://artificialanalysis.ai/api/v2/language/models/free?page=2",
  ]);
});

const coding = "frontiercode-2-0";
const agentic = "automationbench-aa";
const first = { id: "1", slug: "model-1", score: 0 };
const second = { id: "2", slug: "model-2", score: 1 };
function html(route: string, rows: unknown[]) {
  const payload = `0:{"c":["","en","evaluations","${route}"]}\n75:` +
    JSON.stringify({ initialModels: rows, defaultSlugs: [] });
  const cut = payload.indexOf("initialModels") + 4;
  return [payload.slice(0, cut), payload.slice(cut)].map(fragment =>
    `<script>self.__next_f.push(${JSON.stringify([1, fragment])})</script>`).join("");
}

it("enriches the free catalog once without sending credentials and joins both identifiers", async () => {
  vi.stubEnv("ARTIFICIAL_ANALYSIS_WEB", "true");
  const api = request();
  const get = vi.fn(async (url: string, options: RequestInit) => {
    if (!url.includes("/evaluations/")) return api(url, options);
    expect(options.credentials).toBe("omit");
    expect([...new Headers(options.headers)]).toEqual([]);
    expect(options.redirect).toBe("error");
    expect(options.signal).toBeInstanceOf(AbortSignal);
    return new Response(url.endsWith(coding) ? html(coding, [second, first]) :
      html(agentic, [{ ...first, score: 0.7 }, { ...second, slug: "different" }]));
  });
  await refreshReference(directory, "fake-secret", { get, now: day });
  await refreshReference(directory, "fake-secret", { get, now: day + 1 });
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    "https://artificialanalysis.ai/api/v2/language/models/free",
    "https://artificialanalysis.ai/api/v2/language/models/free?page=2",
    "https://artificialanalysis.ai/evaluations/frontiercode-2-0",
    "https://artificialanalysis.ai/evaluations/automationbench-aa",
  ]);
  const allowed = [first.slug, second.slug];
  expect(rankReference(directory, "coding", allowed).ranking).toEqual([
    { slug: second.slug, score: 1 }, { slug: first.slug, score: 0 },
  ]);
  expect(rankReference(directory, "agentic", allowed).ranking).toEqual([{ slug: first.slug, score: 0.7 }]);
});

it.each([
  () => new Response(null, { status: 403 }),
  () => new Response(" ".repeat(2 ** 21) + html(agentic, [first])),
  () => new Response(html(coding, [first])),
  () => new Response(html(agentic, [first]).repeat(2)),
  () => new Response(html(agentic, [first, { ...second, id: first.id }])),
  () => new Response(html(agentic, [first, { ...second, slug: first.slug }])),
  () => new Response(html(agentic, [{ ...first, id: "unknown" }])),
  () => new Response(html(agentic, [first, { ...second, score: 1.1 }])),
  () => new Response(html(agentic, [first]).replace("defaultSlugs", "other")),
  () => new Response(html(agentic, [first]).replace("[]}", "[")),
  () => new Response(html(agentic, [first]).replace("score", '"')),
])("keeps the previous snapshot and throttles failed web enrichment %#", async failure => {
  const get = request();
  await refreshReference(directory, "fake-secret", { get, now: day });
  const path = join(directory, "models.json");
  const previous = readFileSync(path, "utf8");
  vi.stubEnv("ARTIFICIAL_ANALYSIS_WEB", "true");
  get.mockResolvedValueOnce(Response.json(page(1))).mockResolvedValueOnce(Response.json(page(2)))
    .mockResolvedValueOnce(new Response(html(coding, [second]))).mockImplementationOnce(async () => failure());
  await expect(refreshReference(directory, "fake-secret", { get, now: 2 * day })).rejects.toThrow("Reference sync failed");
  await refreshReference(directory, "fake-secret", { get, now: 3 * day - 1 });
  expect(get).toHaveBeenCalledTimes(6);
  expect(readFileSync(path, "utf8")).toBe(previous);
});

it("reads old snapshots without benchmark fields", () => {
  writeFileSync(join(directory, "models.json"), JSON.stringify({
    updatedAt: day, version: 5.1,
    data: [{
      id: "1", slug: "model-1",
      evaluations: {
        artificial_analysis_intelligence_index: 49,
        artificial_analysis_finance_and_accounting_index: 11,
        artificial_analysis_strategy_and_ops_index: 21,
        artificial_analysis_legal_index: 31,
        artificial_analysis_healthcare_and_medical_index: 41,
        artificial_analysis_engineering_index: 1,
        artificial_analysis_economics_index: null,
      },
    }],
  }));
  expect(rankReference(directory, "coding", ["model-1"])).toMatchObject({
    specialty: "coding", benchmark: "FrontierCode 2.0", ranking: [],
  });
  expect(rankReference(directory, "agentic", ["model-1"])).toMatchObject({
    specialty: "agentic", benchmark: "AutomationBench-AA", ranking: [],
  });
  expect(rankReference(directory, "engineering", ["model-1"]).ranking)
    .toEqual([{ slug: "model-1", score: 1 }]);
});

it("preserves the snapshot and throttles a 403 on the Pro catalog", async () => {
  const get = request();
  const sync = (now: number, pro = false) => refreshReference(directory, "fake-secret", { get, now, pro });
  await sync(day);
  get.mockResolvedValueOnce(Response.json(page(1))).mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(sync(2 * day, true)).rejects.toThrow("Reference sync failed");
  await sync(3 * day - 1, true);
  expect(get).toHaveBeenCalledTimes(4);
  expect(rankReference(directory, "engineering", ["model-2"]).updatedAt).toBe(day);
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
  () => Response.json(page(2, { frontiercode_v2_0: 1.5 })),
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

function rankingSync() {
  const output = join(directory, "private", "rankings.json");
  const cache = join(directory, "artificial-analysis", "models.json");
  vi.useFakeTimers();
  vi.setSystemTime(day);
  vi.stubEnv("ARTIFICIAL_ANALYSIS_API_KEY", "fake-secret");
  vi.stubEnv("MYCELLIOS_MODEL_RANKINGS_PATH", output);
  const get = request(n => page(n, { frontiercode_v2_0: n / 2, automationbench_aa: 0 }));
  vi.stubGlobal("fetch", get);
  let pending: Promise<void> | undefined;
  const active = vi.fn(() => true);
  const warn = vi.fn();
  const start = () => startReferenceSync({
    databasePath: join(directory, "coordinator.db"), active, warn,
    run: task => { pending = task(); },
  });
  const read = () => JSON.parse(readFileSync(output, "utf8"));
  const advance = async (ms = 0) => {
    if (ms > 300_000) vi.setSystemTime(Date.now() + ms - 300_000);
    vi.advanceTimersByTime(Math.min(ms, 300_000));
    await pending;
  };
  return { output, cache, get, active, warn, start, read, advance };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("publishes private slug lists immediately and every 12h across restarts with only daily requests", async () => {
  const { output, get, warn, start, read, advance } = rankingSync();
  const stop = start();
  await advance();
  const initial = {
    version: 1, generatedAt: day, sourceUpdatedAt: day,
    rankings: { coding: ["model-2", "model-1"], agentic: ["model-1", "model-2"], intelligence: ["model-1", "model-2"] },
  };
  expect(read()).toEqual(initial);
  expect(statSync(output).mode & 0o777).toBe(0o600);
  stop();
  vi.setSystemTime(day + 300_000);
  const close = start();
  await advance();
  await advance(day / 2 - 600_000);
  expect(read()).toEqual(initial);
  await advance(300_000);
  expect(read()).toEqual({ ...initial, generatedAt: 1.5 * day });
  expect(get).toHaveBeenCalledTimes(2);
  await advance(day / 2);
  expect(read()).toEqual({ ...initial, generatedAt: 2 * day, sourceUpdatedAt: 2 * day });
  expect(get).toHaveBeenCalledTimes(4);
  expect(warn).not.toHaveBeenCalled();
  close();
});

it("publishes a newer cache early without credentials and preserves good rankings on incomplete or invalid input", async () => {
  const { output, cache, get, warn, start, read, advance } = rankingSync();
  const stop = start();
  await advance();
  stop();
  vi.stubEnv("ARTIFICIAL_ANALYSIS_API_KEY", undefined);
  const source = JSON.parse(readFileSync(cache, "utf8"));
  source.updatedAt += 1;
  writeFileSync(cache, JSON.stringify(source));
  vi.setSystemTime(day + 1);
  const close = start();
  await advance();
  expect(read().sourceUpdatedAt).toBe(day + 1);
  const previous = readFileSync(output, "utf8");
  source.updatedAt++;
  for (const row of source.data) row.evaluations.automationbench_aa = null;
  writeFileSync(cache, JSON.stringify(source));
  await advance(300_000);
  expect(readFileSync(output, "utf8")).toBe(previous);
  writeFileSync(cache, "{");
  await advance(300_000);
  expect(readFileSync(output, "utf8")).toBe(previous);
  expect(warn).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenCalledTimes(2);
  close();
});

it("stops before further requests or publication on leadership loss and shutdown", async () => {
  const { output, get, active, start, advance } = rankingSync();
  active.mockReturnValue(false);
  const stop = start();
  expect(get).not.toHaveBeenCalled();
  active.mockReturnValue(true);
  const pending = Promise.withResolvers<Response>();
  get.mockImplementationOnce(() => pending.promise);
  const done = advance(300_000);
  active.mockReturnValue(false);
  pending.resolve(Response.json(page(1)));
  await done;
  active.mockReturnValue(true);
  stop();
  await advance(day);
  expect(get).toHaveBeenCalledTimes(1);
  expect(() => readFileSync(output)).toThrow(/ENOENT/);
});

it("retains the file on daily API failure and resumes from cache without retrying the API", async () => {
  const { output, get, warn, start, read, advance } = rankingSync();
  const stop = start();
  await advance();
  const previous = readFileSync(output, "utf8");
  get.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await advance(day);
  expect(readFileSync(output, "utf8")).toBe(previous);
  expect(warn).toHaveBeenCalledTimes(1);
  await advance(300_000);
  expect(read()).toMatchObject({ generatedAt: 2 * day + 300_000, sourceUpdatedAt: day });
  expect(get).toHaveBeenCalledTimes(3);
  stop();
});

it("refuses a relative ranking path without interrupting daily collection", async () => {
  const { cache, warn, start, advance } = rankingSync();
  vi.stubEnv("MYCELLIOS_MODEL_RANKINGS_PATH", "relative-rankings.json");
  const stop = start();
  await advance();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(JSON.parse(readFileSync(cache, "utf8")).updatedAt).toBe(day);
  stop();
});
