import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DESKTOP_RUNTIME_SETUP_PROGRESS_SCHEMA,
  DESKTOP_RUNTIME_SETUP_STAGES,
  parseDesktopRuntimeSetupProgress,
} from "../src/contracts/desktop-runtime.js";
import { acceleratorSetupStage, createInstallProgressReporter } from "../src/node/install-progress.js";

const cleanup: string[] = [];
afterEach(async () => Promise.all(cleanup.splice(0).map((path) => rm(path, { recursive: true, force: true }))));

async function directory() {
  const path = await mkdtemp(join(tmpdir(), "mycellios-install-progress-"));
  cleanup.push(path);
  return path;
}

describe("desktop setup progress", () => {
  it("writes only the stage and a measured percent, replacing the previous record", async () => {
    const root = await directory();
    const file = join(root, "grant.json.progress");
    let now = 0;
    const progress = createInstallProgressReporter(file, { now: () => now });
    await progress.stage("pairing");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ schema: DESKTOP_RUNTIME_SETUP_PROGRESS_SCHEMA, stage: "pairing" });
    await progress.stage("downloading-gpu", 12.7);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ schema: DESKTOP_RUNTIME_SETUP_PROGRESS_SCHEMA, stage: "downloading-gpu", percent: 12 });
    // Byte ticks of the same stage are throttled; a new stage or completion is always written.
    await progress.stage("downloading-gpu", 40);
    expect(JSON.parse(await readFile(file, "utf8")).percent).toBe(12);
    now = 1_000;
    await progress.stage("downloading-gpu", 40);
    expect(JSON.parse(await readFile(file, "utf8")).percent).toBe(40);
    await progress.stage("downloading-gpu", 100);
    expect(JSON.parse(await readFile(file, "utf8")).percent).toBe(100);
    await progress.stage("checking-gpu");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ schema: DESKTOP_RUNTIME_SETUP_PROGRESS_SCHEMA, stage: "checking-gpu" });
    // No temporary files remain beside the record.
    expect(await readdir(root)).toEqual(["grant.json.progress"]);
  });

  it("replaces a link planted at the progress path instead of writing through it", async () => {
    const root = await directory();
    const target = join(root, "elsewhere.txt");
    await writeFile(target, "unchanged");
    const file = join(root, "grant.json.progress");
    try { await symlink(target, file); } catch { return; /* Links need extra rights on some Windows hosts. */ }
    await createInstallProgressReporter(file).stage("finishing");
    expect(await readFile(target, "utf8")).toBe("unchanged");
    expect(JSON.parse(await readFile(file, "utf8")).stage).toBe("finishing");
  });

  it("never fails the installation when no path is given or the directory is gone", async () => {
    await expect(createInstallProgressReporter(undefined).stage("pairing")).resolves.toBeUndefined();
    await expect(createInstallProgressReporter("relative/progress").stage("pairing")).resolves.toBeUndefined();
    const root = await directory();
    await expect(createInstallProgressReporter(join(root, "missing", "grant.json.progress")).stage("pairing")).resolves.toBeUndefined();
  });

  it("shows a percent only for measured download bytes", () => {
    expect(acceleratorSetupStage({ phase: "downloading", download: {
      artifact: "torch", artifactIndex: 1, artifactCount: 2, bytesDownloaded: 5, bytesTotal: 10,
      aggregateDownloaded: 250, aggregateTotal: 1_000, bytesPerSecond: null, etaSeconds: null, resumed: false,
    } })).toEqual({ stage: "downloading-gpu", percent: 25 });
    expect(acceleratorSetupStage({ phase: "downloading" })).toEqual({ stage: "downloading-gpu" });
    expect(acceleratorSetupStage({ phase: "installing" })).toEqual({ stage: "installing-gpu" });
    expect(acceleratorSetupStage({ phase: "physical-probe" })).toEqual({ stage: "checking-gpu" });
    expect(acceleratorSetupStage({ phase: "ready" })).toBeUndefined();
    expect(acceleratorSetupStage({ phase: "fallback" })).toBeUndefined();
  });

  it("accepts only known stages and whole percents, with no extra fields", () => {
    for (const stage of DESKTOP_RUNTIME_SETUP_STAGES) expect(parseDesktopRuntimeSetupProgress({ stage })).toEqual({ stage });
    expect(parseDesktopRuntimeSetupProgress({ schema: DESKTOP_RUNTIME_SETUP_PROGRESS_SCHEMA, stage: "verifying", percent: 7 }))
      .toEqual({ stage: "verifying", percent: 7 });
    for (const value of [null, [], "pairing", { stage: "unknown" }, { stage: "pairing", percent: 101 }, { stage: "pairing", percent: 1.5 },
      { stage: "pairing", percent: "5" }, { stage: "pairing", path: "C:/Users" }, { schema: "other/1", stage: "pairing" }])
      expect(parseDesktopRuntimeSetupProgress(value)).toBeNull();
  });
});
