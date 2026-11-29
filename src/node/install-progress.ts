import { randomBytes } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {
  DESKTOP_RUNTIME_SETUP_PROGRESS_SCHEMA,
  type DesktopRuntimeSetupProgress,
  type DesktopRuntimeSetupStage,
} from "../contracts/desktop-runtime.js";
import type { AcceleratorProgressEvent } from "./accelerator-runtime.js";

/**
 * The elevated installer's stage report for the Desktop that started it. Only the stage and a
 * measured percent are written, never paths, names, identities or pairing data. The file lives
 * beside the pairing file in the desktop user's directory, so each write creates a new file
 * exclusively and renames it into place: an existing file or link there is replaced, never
 * followed. Reporting can never fail or slow the installation itself.
 */
export interface InstallProgressReporter {
  stage(stage: DesktopRuntimeSetupStage, percent?: number): Promise<void>;
}

export function createInstallProgressReporter(path: string | undefined, input: {
  now?: () => number;
  /** Minimum time between two writes that only move the same stage's percent. */
  intervalMs?: number;
} = {}): InstallProgressReporter {
  if (!path || !isAbsolute(path) || /[\0\r\n]/.test(path)) return { stage: async () => undefined };
  const now = input.now ?? Date.now;
  const intervalMs = input.intervalMs ?? 500;
  let last: DesktopRuntimeSetupProgress | undefined;
  let lastAt = 0;
  let writing: Promise<void> = Promise.resolve();
  return {
    stage(stage, percent) {
      const measured = percent === undefined || !Number.isFinite(percent) ? undefined : Math.max(0, Math.min(100, Math.floor(percent)));
      const next: DesktopRuntimeSetupProgress = measured === undefined ? { stage } : { stage, percent: measured };
      if (last && last.stage === next.stage && last.percent === next.percent) return writing;
      // A new stage is always written; percent ticks of one stage are throttled.
      if (last && last.stage === next.stage && now() - lastAt < intervalMs && next.percent !== 100) return writing;
      last = next; lastAt = now();
      writing = writing.then(() => writeProgress(path, next)).catch(() => undefined);
      return writing;
    },
  };
}

async function writeProgress(path: string, progress: DesktopRuntimeSetupProgress): Promise<void> {
  const temporary = `${path}.${process.pid}-${randomBytes(6).toString("hex")}.tmp`;
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    // "wx" never opens an existing file or follows a link planted at the temporary name.
    file = await open(temporary, "wx", 0o644);
    await file.writeFile(`${JSON.stringify({ schema: DESKTOP_RUNTIME_SETUP_PROGRESS_SCHEMA, ...progress })}\n`, "utf8");
    await file.close();
    file = undefined;
    // rename replaces whatever sits at the destination (even a link) instead of writing through it.
    await rename(temporary, path);
  } finally {
    await file?.close().catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

/**
 * Maps one accelerator event to a setup stage. Only a download's byte count is a measured
 * percent; the accelerator's own percent is a fixed step per phase, so it is not shown.
 */
export function acceleratorSetupStage(event: Pick<AcceleratorProgressEvent, "phase" | "download">):
    { stage: DesktopRuntimeSetupStage; percent?: number } | undefined {
  switch (event.phase) {
    case "downloading": {
      const download = event.download;
      const percent = download && download.aggregateTotal > 0
        ? Math.floor(Math.min(1, Math.max(0, download.aggregateDownloaded / download.aggregateTotal)) * 100)
        : undefined;
      return percent === undefined ? { stage: "downloading-gpu" } : { stage: "downloading-gpu", percent };
    }
    case "verifying-package":
    case "copying-base":
    case "installing":
    case "activating":
      return { stage: "installing-gpu" };
    case "ready":
    case "fallback":
    case "blocked":
      return undefined;
    default:
      return { stage: "checking-gpu" };
  }
}
