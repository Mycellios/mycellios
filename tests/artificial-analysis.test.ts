import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
        artificial_analysis_coding_index: n,
        artificial_analysis_agentic_index: n === 1 ? null : 0,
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
  const sync = (now: number) => refreshReference(directory, "fake-secret", get, now);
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
  expect(rankReference(directory, "coding", allowed).ranking[0]?.slug).toBe("model-2");
  expect(rankReference(directory, "intelligence", allowed).ranking[0]?.slug).toBe("model-1");
  expect(rankReference(directory, "agentic", allowed).ranking).toEqual([{slug: "model-2", score: 0}]);
  expect(rankReference(directory, "coding", ["model-1"]).ranking).toEqual([{slug: "model-1", score: 1}]);
  expect(() => rankReference(directory, "coding", [])).toThrow();
  expect(() => rankReference(directory, "unknown", allowed)).toThrow();
});
it("keeps collection opt-in and runs BenchLab offline", async () => {
  const get = request();
  await refreshReference(directory, " ", get, day);
  expect(get).not.toHaveBeenCalled();
  await refreshReference(directory, "fake-secret", get, day);
  const output = execFileSync(process.execPath, [
    "--import", "tsx", "src/benchlab/reference-cli.ts", directory, "coding", "model-1",
  ], { encoding: "utf8", env: { PATH: process.env.PATH } });
  expect(JSON.parse(output)).toEqual({
    updatedAt: day, intelligenceIndexVersion: 5.1, specialty: "coding", ranking: [{ slug: "model-1", score: 1 }],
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
  const sync = (now: number) => refreshReference(directory, "fake-secret", get, now);
  await sync(day);
  get.mockResolvedValueOnce(Response.json(page(1))).mockImplementationOnce(async () => failure());
  await expect(sync(2 * day)).rejects.toThrow("Reference sync failed");
  await sync(3 * day - 1);
  expect(get).toHaveBeenCalledTimes(4);
  expect(rankReference(directory, "coding", ["model-2"]).updatedAt).toBe(day);
  await sync(3 * day);
  expect(get).toHaveBeenCalledTimes(6);
});
