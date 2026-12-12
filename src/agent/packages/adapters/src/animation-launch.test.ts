import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./thread-artifacts.js", () => ({
  attachWorkspaceFileToThread: vi.fn(async (_deps: unknown, input: { bytes: Uint8Array }) => ({
    artifactId: "artifact-1",
    block: { kind: "file", name: "video.mp4", bytes: input.bytes.byteLength },
  })),
}));

import { approvedLaunchOfRun, planFromApproval, renderApprovedAnimation } from "./animation-launch.js";
import { DEMO_VIDEO_APP_ID, resolveAppLaunchOffer } from "./app-launch-offers.js";
import { attachWorkspaceFileToThread } from "./thread-artifacts.js";

const values = { topic: "A lighthouse", style: "Noir", seconds: 30, format: "9:16", voice: "Grave", music: false };
const approved = { values, maximumMicrounits: 0 };
const scenes = [{ title: "Uno", narration: "Primera frase." }, { title: "Dos", narration: "Segunda frase." }];

describe("planFromApproval", () => {
  it("takes the settings from the card and only the story from the model", () => {
    const result = planFromApproval(approved, { scenes, style: "cartoon", seconds: 90, format: "16:9" });
    expect(result).toEqual({ ok: true, plan: { style: "noir", format: "9:16", seconds: 30, voice: "grave", music: false, scenes } });
  });

  it("passes the subtitle and film-finish switches from the card, never from the model", () => {
    const off = { values: { ...values, subtitles: false, finish: false }, maximumMicrounits: 0 };
    expect(planFromApproval(off, { scenes, subtitles: true, finish: true })).toMatchObject({ ok: true, plan: { subtitles: false, finish: false } });
  });

  it("lets the model pick the style only when the person chose Automatic", () => {
    const auto = { values: { ...values, style: { auto: true as const } }, maximumMicrounits: 0 };
    expect(planFromApproval(auto, { scenes, style: "3D" })).toMatchObject({ ok: true, plan: { style: "3d" } });
    expect(planFromApproval(auto, { scenes })).toMatchObject({ ok: false });
    expect(planFromApproval(auto, { scenes, style: "anime" })).toMatchObject({ ok: false });
  });

  it("keeps only title and narration from each scene and refuses a missing list", () => {
    const result = planFromApproval(approved, { scenes: [{ title: "A", narration: "B", image: "file:///etc/passwd" }] });
    expect(result).toMatchObject({ ok: true, plan: { scenes: [{ title: "A", narration: "B" }] } });
    expect(planFromApproval(approved, {})).toMatchObject({ ok: false });
  });

  it("passes a scene's picture through as is and nothing else: the engine validates it", () => {
    const art = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000"></svg>';
    const result = planFromApproval(approved, { scenes: [{ title: "A", narration: "B", art, href: "x" }, { title: "C", narration: "D" }] });
    expect(result).toMatchObject({ ok: true, plan: { scenes: [{ title: "A", narration: "B", art }, { title: "C", narration: "D" }] } });
    expect(JSON.stringify(result)).not.toContain("href");
    expect((result as unknown as { plan: { scenes: Record<string, unknown>[] } }).plan.scenes[1]).not.toHaveProperty("art");
  });
});

describe("approvedLaunchOfRun", () => {
  const prisma = (blocks: unknown[][]) =>
    ({ message: { findMany: vi.fn(async () => blocks.map((b) => ({ blocks: b }))) } }) as never;
  const offer = () => ({ ...resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, undefined, { MYCELLIOS_APP_LAUNCH_CARDS: "true" })!, approved });

  it("finds the approval written on this run's card", async () => {
    const found = await approvedLaunchOfRun(prisma([[{ kind: "ask", text: "x", status: "answered", appLaunch: offer() }]]), { threadId: "t", runId: "r" });
    expect(found).toMatchObject({ appId: DEMO_VIDEO_APP_ID, choice: approved });
  });

  it("ignores cards that were never approved and unreadable blocks", async () => {
    const pending = { ...offer(), approved: undefined };
    expect(await approvedLaunchOfRun(prisma([[{ kind: "ask", text: "x", status: "pending", appLaunch: pending }]]), { threadId: "t", runId: "r" })).toBeNull();
    expect(await approvedLaunchOfRun(prisma([[{ nonsense: true }]]), { threadId: "t", runId: "r" })).toBeNull();
  });
});

describe("renderApprovedAnimation", () => {
  let engineDir = "";
  const plans = () => (globalThis as { __animationPlans?: unknown[] }).__animationPlans ?? [];
  beforeEach(async () => {
    engineDir = await mkdtemp(path.join(os.tmpdir(), "engine-"));
    await mkdir(engineDir, { recursive: true });
    await writeFile(
      path.join(engineDir, "render.mjs"),
      `import {writeFile} from 'node:fs/promises';
       export class AnimationError extends Error { constructor(code, message) { super(message); this.code = code; } }
       export async function renderAnimation(plan, {outFile}) {
         globalThis.__animationPlans = [...(globalThis.__animationPlans ?? []), plan];
         if (plan.scenes[0].title === 'boom') throw new AnimationError('too_long', 'too long');
         await writeFile(outFile, Buffer.from('mp4'));
         return {file: outFile, bytes: 3, sha256: 'x', seconds: 12, scenes: plan.scenes.length, speedUp: 1};
       }`,
    );
    vi.stubEnv("MYCELLIOS_ANIMATION_ENGINE_DIR", engineDir);
    vi.stubEnv("MYCELLIOS_APP_LAUNCH_CARDS", "true");
    (globalThis as { __animationPlans?: unknown[] }).__animationPlans = [];
    vi.mocked(attachWorkspaceFileToThread).mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  const offerNow = () => resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, undefined)!;
  const run = (overrides: Record<string, unknown> = {}, runId = `run-${Math.random()}`) =>
    renderApprovedAnimation({
      prisma: { message: { findMany: async () => [{ blocks: [{ kind: "ask", text: "x", status: "answered", appLaunch: { ...offerNow(), approved } }] }] } } as never,
      artifacts: {} as never, spaceId: "s", userId: "u", botId: "b", threadId: "t", runId, executionId: "e",
      args: { scenes }, currentDigest: offerNow().digest, ...overrides,
    });

  it("exposes the engine only through the approved card and attaches the video", async () => {
    expect(offerNow()).toMatchObject({ engine: "local-animation", demo: { perUnitMicrounits: 0 } });
    const made = await run();
    expect(made).toMatchObject({ ok: true, artifactId: "artifact-1", seconds: 12 });
    expect(vi.mocked(attachWorkspaceFileToThread).mock.calls[0]![1]).toMatchObject({ filePath: "video.mp4", name: "video.mp4" });
    expect(plans()).toHaveLength(1);
    expect(plans()[0]).toMatchObject({ style: "noir", format: "9:16", seconds: 30, voice: "grave", music: false });
  });

  it("refuses without an approved card, a stale digest or a second render in the same run", async () => {
    expect(await run({ prisma: { message: { findMany: async () => [] } } })).toMatchObject({ error: expect.stringContaining("no approved") });
    expect(await run({ currentDigest: "0".repeat(64) })).toMatchObject({ error: expect.stringContaining("out of date") });
    expect(plans()).toHaveLength(0);
    expect(await run({}, "same")).toMatchObject({ ok: true });
    expect(await run({}, "same")).toMatchObject({ error: expect.stringContaining("already") });
  });

  it("reports an engine failure by code and lets the person try again", async () => {
    const failing = { args: { scenes: [{ title: "boom", narration: "x" }] } };
    expect(await run(failing, "again")).toMatchObject({ error: "too_long: too long" });
    expect(await run({}, "again")).toMatchObject({ ok: true });
  });

  it("is unavailable when the engine directory is not configured", async () => {
    vi.stubEnv("MYCELLIOS_ANIMATION_ENGINE_DIR", "");
    expect(await run()).toMatchObject({ error: expect.stringContaining("not available") });
    expect(await readFile(path.join(engineDir, "render.mjs"), "utf8")).toContain("renderAnimation");
  });
});
