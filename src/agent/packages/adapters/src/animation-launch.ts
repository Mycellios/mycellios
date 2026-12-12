import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  type AppLaunchChoice,
  ATTACHMENT_MAX_BYTES,
  type LaunchValues,
  type MessageBlock,
  MessageBlock as MessageBlockSchema,
  isAuto,
} from "@mycellios/contracts";
import type { PrismaClient } from "@mycellios/db";
import { attachWorkspaceFileToThread } from "./thread-artifacts.js";
import type { ArtifactStore } from "@mycellios/adapter-kit";

/** The model tool that turns an approved animation card into a video made on this computer. */
export const RENDER_ANIMATION_TOOL = "render_animation";

/**
 * The local animation engine (`scripts/animation-video`) is not part of this workspace: it needs
 * headless Chromium, ffmpeg and the pinned local voice. It exists only where an operator points
 * this variable at a checkout that has them; otherwise cards stay demos and the tool is hidden.
 */
export function animationEngineDir(env: Record<string, string | undefined> = process.env): string | null {
  const dir = env.MYCELLIOS_ANIMATION_ENGINE_DIR?.trim();
  if (!dir || !path.isAbsolute(dir) || !existsSync(path.join(dir, "render.mjs"))) return null;
  return dir;
}

export interface AnimationEngine {
  renderAnimation(
    plan: unknown,
    options: { outFile: string; workDir: string; signal?: AbortSignal; maxBytes?: number; log?: (line: string) => void },
  ): Promise<{ file: string; bytes: number; sha256: string; seconds: number; scenes: number; speedUp: number }>;
  AnimationError: new (code: string, message: string) => Error & { code: string };
}

export async function loadAnimationEngine(dir: string): Promise<AnimationEngine> {
  return (await import(pathToFileURL(path.join(dir, "render.mjs")).href)) as AnimationEngine;
}

// The engine's looks (scripts/animation-video/looks.mjs); a test keeps this list and the card in step.
export const ENGINE_STYLES = ["2d", "3d", "cartoon", "noir", "synthwave", "galaxy", "glass", "paper", "popart", "vhs", "forest", "rednoir"];
/** A card label such as "Pop art" or "Red noir" to the engine id ("popart", "rednoir"). */
const styleId = (label: string) => label.toLowerCase().replace(/[\s_-]+/g, "");

/**
 * The engine's plan: the settings come only from what the person approved on the card; the model
 * supplies the story and, only when they chose Automatic, the style. The engine validates it again.
 */
export function planFromApproval(
  approved: AppLaunchChoice,
  args: Record<string, unknown>,
): { ok: true; plan: Record<string, unknown> } | { ok: false; error: string } {
  const values: LaunchValues = approved.values;
  const chosen = typeof values.style === "string" ? styleId(values.style) : undefined;
  const proposed = typeof args.style === "string" ? styleId(args.style) : undefined;
  const style = chosen ?? (isAuto(values.style) ? proposed : undefined);
  if (!style || !ENGINE_STYLES.includes(style))
    return { ok: false, error: `Choose a style: ${ENGINE_STYLES.join(", ")}.` };
  if (!Array.isArray(args.scenes)) return { ok: false, error: "scenes must be a list of { title, narration, art? }." };
  const scenes = args.scenes.map((scene) => {
    const entry = scene !== null && typeof scene === "object" ? (scene as Record<string, unknown>) : {};
    // The picture is optional; the engine checks it against its own allowlist.
    return { title: entry.title, narration: entry.narration, ...(entry.art !== undefined ? { art: entry.art } : {}) };
  });
  return {
    ok: true,
    plan: {
      style,
      format: values.format,
      seconds: values.seconds,
      voice: typeof values.voice === "string" ? values.voice.toLowerCase() : undefined,
      music: values.music,
      subtitles: values.subtitles,
      finish: values.finish,
      scenes,
    },
  };
}

/** The newest approved launch card this run asked for, or null. */
export async function approvedLaunchOfRun(
  prisma: PrismaClient,
  where: { threadId: string; runId: string },
): Promise<{ appId: string; digest: string; choice: AppLaunchChoice; engine?: "local-animation" } | null> {
  const messages = await prisma.message.findMany({
    where: { threadId: where.threadId, runId: where.runId, role: "bot" },
    orderBy: { seq: "desc" },
    take: 50,
    select: { blocks: true },
  });
  for (const message of messages) {
    const parsed = MessageBlockSchema.array().safeParse(message.blocks);
    if (!parsed.success) continue;
    for (const block of parsed.data) {
      if (block.kind === "ask" && block.appLaunch?.approved)
        return {
          appId: block.appLaunch.appId,
          digest: block.appLaunch.digest,
          choice: block.appLaunch.approved,
          ...(block.appLaunch.engine ? { engine: block.appLaunch.engine } : {}),
        };
    }
  }
  return null;
}

/** One render per run: a looping model must not keep a computer busy. */
const rendered = new Set<string>();

export async function renderApprovedAnimation(input: {
  prisma: PrismaClient;
  artifacts: ArtifactStore;
  maxUploadSizeBytes?: number;
  spaceId: string;
  userId: string;
  botId: string;
  groupId?: string;
  threadId: string;
  runId: string;
  executionId: string;
  args: Record<string, unknown>;
  signal?: AbortSignal;
  currentDigest: string | null;
}): Promise<{ error: string } | { ok: true; artifactId: string; seconds: number; bytes: number; block: Extract<MessageBlock, { kind: "image" | "file" }> }> {
  const dir = animationEngineDir();
  if (!dir) return { error: "The local animation engine is not available on this computer." };
  const approval = await approvedLaunchOfRun(input.prisma, input);
  if (!approval || approval.engine !== "local-animation")
    return { error: "There is no approved animation card in this request. Offer the app first and wait for the approval." };
  if (input.currentDigest === null || approval.digest !== input.currentDigest)
    return { error: "The approved card is out of date. Offer the app again." };
  if (rendered.has(input.runId)) return { error: "This request already made its video." };
  const planned = planFromApproval(approval.choice, input.args);
  if (!planned.ok) return { error: planned.error };
  rendered.add(input.runId);
  if (rendered.size > 500) rendered.delete(rendered.values().next().value as string);
  const engine = await loadAnimationEngine(dir);
  const work = await mkdtemp(path.join(os.tmpdir(), "mycellios-animation-"));
  try {
    const maxBytes = Math.min((input.maxUploadSizeBytes ?? ATTACHMENT_MAX_BYTES) - 64 * 1024, 9 * 1024 * 1024);
    const out = path.join(work, "video.mp4");
    const result = await engine.renderAnimation(planned.plan, { outFile: out, workDir: path.join(work, "stage"), signal: input.signal, maxBytes });
    const attached = await attachWorkspaceFileToThread(
      { prisma: input.prisma, artifacts: input.artifacts, maxUploadSizeBytes: input.maxUploadSizeBytes },
      {
        spaceId: input.spaceId, userId: input.userId, botId: input.botId, groupId: input.groupId, runId: input.runId,
        filePath: "video.mp4", bytes: await readFile(out), operationId: input.executionId, name: "video.mp4",
      },
    );
    return { ok: true, artifactId: attached.artifactId, seconds: result.seconds, bytes: result.bytes, block: attached.block };
  } catch (error) {
    // Let the person ask again: a failed render is not a finished one.
    rendered.delete(input.runId);
    const code = (error as { code?: string }).code;
    return { error: code ? `${code}: ${(error as Error).message}` : "The video could not be made on this computer." };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
