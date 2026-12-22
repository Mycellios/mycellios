import { afterEach, expect, it, vi } from "vitest";
import { candidates } from "../landing/src/rebrand/engine-candidates.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
});

const createdAt = "2026-02-03T00:00:00.000Z";
const example = { id: "Qwen/Chat", private: false, gated: false, disabled: false, createdAt,
  tags: ["license:apache-2.0"], pipeline_tag: "text-generation" };

it("expands public metadata, fails closed and caps each release group newest first", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-04-01"));
  const rows = [example, example, { ...example, id: "other/Chat" },
    { ...example, id: "Qwen/Old", createdAt: "2023-07-04" },
    ...["Base", "FP8", "LoRA", "GGUF", "NVFP4", "decoder", "BF16"].map(name => ({ ...example, id: "Qwen/Chat-" + name })),
    ...[{ gated: undefined }, { gated: "auto" }, { private: true }, { disabled: true },
      { tags: ["license:other"] }, { tags: ["license:mit", "license:other"] },
      { tags: ["license:mit", "base_model:adapter:Qwen/X"] }]
      .map((fields, index) => ({ ...example, id: "Qwen/Hidden" + index, ...fields })),
    { ...example, id: "Qwen/Film", pipeline_tag: "text-to-video", tags: ["license:mit"] },
    ...[1, 2, 3, 4].map(day => ({ ...example, id: "Qwen/Image" + day,
      pipeline_tag: "text-to-image", createdAt: "2026-03-0" + day + "T00:00:00Z" }))];
  const request = vi.fn(async (url: string) => Response.json(url.includes("author=Qwen") ? rows : []));
  vi.stubGlobal("fetch", request);
  const { getOpenModels } = await import("../src/coordinator/open-models.js");
  const result = await getOpenModels();
  const params = new URL(request.mock.calls[0]![0]).searchParams;
  expect(params.getAll("expand")).toEqual(["gated", "private", "tags", "createdAt", "pipeline_tag", "disabled"]);
  expect(result.models.map(row => row.id)).toEqual(["Qwen/Image4", "Qwen/Image3", "Qwen/Image2", "Qwen/Chat", "Qwen/Film"]);
});

it("shares refreshes and preserves dated results through empty and offline responses", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-04-01"));
  const request = vi.fn(async () => Response.json([example]));
  vi.stubGlobal("fetch", request);
  const { getOpenModels } = await import("../src/coordinator/open-models.js");
  const [first, second] = await Promise.all([getOpenModels(), getOpenModels()]);
  expect(first).toBe(second);
  expect(first.models).toHaveLength(1);
  const calls = request.mock.calls.length;
  vi.advanceTimersByTime(6 * 3600_000 - 1);
  expect(await getOpenModels()).toBe(first);
  expect(request).toHaveBeenCalledTimes(calls);
  request.mockImplementation(async () => Response.json([]));
  vi.advanceTimersByTime(1);
  expect(await getOpenModels()).toBe(first);
  expect(request).toHaveBeenCalledTimes(2 * calls);
  request.mockRejectedValue(new Error("offline"));
  expect(await getOpenModels()).toBe(first);
  expect(request).toHaveBeenCalledTimes(2 * calls);
  vi.advanceTimersByTime(300_000);
  expect(await getOpenModels()).toBe(first);
  expect(request).toHaveBeenCalledTimes(3 * calls);
});

it("reports unavailable on a cold offline start", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  const { getOpenModels } = await import("../src/coordinator/open-models.js");
  expect(await getOpenModels()).toEqual({ updatedAt: null, models: [] });
});

it("keeps distinct real requests including speech and filters fixtures and failures", () => {
  const row = { source: "Qwen/Qwen3-4B", status: "profiling", compatible: null, createdAt } as const;
  expect(candidates([row, { ...row, source: "openai/whisper-small" }, { ...row, source: "hexgrad/Kokoro-82M" },
    { ...row, createdAt: "2026-03-01", status: "waiting_capacity" },
    { ...row, source: "org/a", status: "failed" }, { ...row, source: "org/b", status: "incompatible" }, { ...row, id: "qa-fixture", source: "org/Model" },
    ...["test/a", "org/qa-model", "org/tiny-random-model", "/local/path"].map(source => ({ ...row, source }))])
    .map(entry => [entry.source, entry.status])).toEqual([
      ["Qwen/Qwen3-4B", "waiting_capacity"], ["openai/whisper-small", "profiling"], ["hexgrad/Kokoro-82M", "profiling"],
    ]);
});

it("retries incomplete cold results after five minutes and excludes specialist fine-tunes", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-04-01"));
  let incomplete = true;
  vi.stubGlobal("fetch", async (url: string) => {
    const author = new URL(url).searchParams.get("author");
    if (author === "Qwen") return Response.json([example]);
    if (incomplete) return new Response(null, {status: 429});
    const id = author === "google" ? "google/cellgemma-e4b" :
      author === "black-forest-labs" ? "black-forest-labs/flux-3-image-klein-pup" : null;
    return Response.json(id ? [{ ...example, id, tags: ["license:apache-2.0", "base_model:finetune:Qwen/Chat"] }] : []);
  });
  const { getOpenModels } = await import("../src/coordinator/open-models.js");
  expect((await getOpenModels()).updatedAt).toBeNull();
  incomplete = false;
  vi.advanceTimersByTime(300_000);
  expect((await getOpenModels()).models.map(model => model.id)).toEqual(["Qwen/Chat"]);
});
