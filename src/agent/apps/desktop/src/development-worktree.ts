import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { nativeEnvironment } from "@rakazo/adapters/native-agent-process";
import type {
  DevelopmentReview,
  DevelopmentTask,
} from "../../../packages/contracts/src/development-projects.js";
import { inside } from "./project-run-config.js";

type FileEntry = { path: string; sha256: string; bytes: number };
type Baseline = { version: 1; source: string; workspace: string; files: FileEntry[] };
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const generated = new Set([
  "node_modules",
  "outputs",
  "out",
  "dist",
  "build",
  "release",
  ".git",
  ".next",
  ".cache",
  "__pycache__",
  ".venv",
  "venv",
]);
const excluded = (file: string) =>
  file.split("/").some((part) => generated.has(part) || part.startsWith("local-server")) ||
  (/(^|\/)\.env(?:$|\.)/.test(file) && !/\.(example|sample|template)$/.test(file)) ||
  /\.(pfx|p12|key)$/.test(file);

export async function developmentGit(
  cwd: string,
  args: string[],
  input?: string | Buffer,
  allowDiff = false,
) {
  const child = execFile(
    "git",
    [
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.quotePath=false",
      "-c",
      "core.autocrlf=false",
      "-c",
      "core.longpaths=true",
      ...args,
    ],
    {
      cwd,
      env: nativeEnvironment(),
      windowsHide: true,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      timeout: 30_000,
    },
  );
  if (input !== undefined) {
    child.stdin?.end(input);
  }
  const result = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    let stdout = "",
      stderr = "";
    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 || (allowDiff && code === 1)
        ? resolve({ stdout, stderr })
        : reject(new Error(stderr.trim().slice(0, 2000) || "Git could not complete the operation")),
    );
  });
  return result.stdout;
}

async function entries(root: string): Promise<FileEntry[]> {
  const [cached, others] = await Promise.all([
    developmentGit(root, ["ls-files", "--cached", "-z"]),
    developmentGit(root, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  const tracked = new Set(cached.split("\0").filter(Boolean));
  const names = [
    ...new Set([...tracked, ...others.split("\0").filter((file) => file && !excluded(file))]),
  ].sort();
  if (names.length > 12000)
    throw new Error("The project has too many source files for a local task snapshot");
  const result: FileEntry[] = [];
  let total = 0;
  for (const name of names) {
    const file = name.replaceAll("\\", "/");
    if (
      excluded(file) &&
      /(^|\/)\.env(?:$|\.)/.test(file) &&
      !/\.(example|sample|template)$/.test(file)
    )
      continue;
    if (
      [...file].some((character) => character.charCodeAt(0) < 32) ||
      !inside(root, path.resolve(root, file))
    )
      throw new Error("Unsupported source filename");
    try {
      const target = path.join(root, file),
        info = await lstat(target);
      if (!info.isFile() || info.isSymbolicLink() || !inside(root, await realpath(target)))
        throw new Error(`Source links are not copied: ${file}`);
      total += info.size;
      if (info.size > 16 * 1024 * 1024 || total > 128 * 1024 * 1024)
        throw new Error(
          "The source snapshot exceeds its size limit; exclude generated files first",
        );
      const bytes = await readFile(target);
      result.push({ path: file, sha256: hash(bytes), bytes: bytes.length });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return result;
}

export async function createDevelopmentWorktree(
  source: string,
  storage: string,
  taskId: string,
): Promise<NonNullable<DevelopmentTask["workspace"]>> {
  source = await realpath(source);
  const sourceRoot = await realpath(
    (await developmentGit(source, ["rev-parse", "--show-toplevel"])).trim(),
  );
  const relativeCwd = path.relative(sourceRoot, source);
  const before = await entries(sourceRoot);
  const attempt = randomUUID().slice(0, 8);
  const root = path.join(storage, "worktrees", `${taskId.slice(0, 8)}-${attempt}`);
  const baselineRoot = path.join(storage, "baselines", `${taskId.slice(0, 8)}-${attempt}`);
  const branch = `mycellios/task-${taskId.slice(0, 8)}-${attempt}`;
  let baseCommit: string | null = null;
  try {
    baseCommit = (await developmentGit(sourceRoot, ["rev-parse", "--verify", "HEAD"])).trim();
  } catch {
    /* New project: retain an unborn branch, never create a commit. */
  }
  await mkdir(path.dirname(root), { recursive: true });
  await developmentGit(sourceRoot, [
    "worktree",
    "add",
    "--lock",
    "--reason",
    "Mycellios task; retain until reviewed",
    ...(baseCommit ? [] : ["--orphan"]),
    "-b",
    branch,
    root,
    ...(baseCommit ? [baseCommit] : []),
  ]);
  await mkdir(baselineRoot, { recursive: true, mode: 0o700 });
  // Remove only missing tracked files from this new, app-owned worktree.
  const current = new Set(before.map((file) => file.path));
  for (const file of (await developmentGit(root, ["ls-files", "--cached", "-z"]))
    .split("\0")
    .filter(Boolean)) {
    if (current.has(file)) continue;
    const target = path.resolve(root, file);
    if (!inside(root, target)) throw new Error("Worktree file escaped its root");
    await rm(target, { force: true });
  }
  for (const file of before) {
    for (const destination of [root, baselineRoot]) {
      const target = path.join(destination, file.path);
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(path.join(sourceRoot, file.path), target);
      if (hash(await readFile(target)) !== file.sha256)
        throw new Error(
          "The source changed while preparing the task; retry. The original files were not modified.",
        );
    }
  }
  if (JSON.stringify(await entries(sourceRoot)) !== JSON.stringify(before))
    throw new Error(
      "The source changed while preparing the task; retry. The original files were not modified.",
    );
  const baseline: Baseline = { version: 1, source: sourceRoot, workspace: root, files: before };
  await writeFile(`${baselineRoot}.json`, JSON.stringify(baseline), { flag: "wx", mode: 0o600 });
  await mkdir(path.join(root, relativeCwd), { recursive: true });
  return {
    root,
    cwd: path.join(root, relativeCwd),
    branch,
    baseCommit,
    sourceDirty: (await developmentGit(sourceRoot, ["status", "--porcelain"])).trim().length > 0,
  };
}

async function baselineFor(storage: string, workspace: NonNullable<DevelopmentTask["workspace"]>) {
  const root = await realpath(workspace.root);
  if (!inside(path.join(storage, "worktrees"), root))
    throw new Error("Task worktree escaped its private directory");
  const directory = path.join(storage, "baselines", path.basename(root));
  const baseline = JSON.parse(await readFile(`${directory}.json`, "utf8")) as Baseline;
  if (baseline.version !== 1 || baseline.workspace !== root || !Array.isArray(baseline.files))
    throw new Error("Invalid task baseline");
  return { baseline, directory, root };
}

async function currentHash(file: string) {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 16 * 1024 * 1024)
      return "unsupported";
    return hash(await readFile(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function reviewDevelopmentWorktree(
  storage: string,
  workspace: NonNullable<DevelopmentTask["workspace"]>,
): Promise<DevelopmentReview & { patch: string; source: string }> {
  const { baseline, directory, root } = await baselineFor(storage, workspace);
  const before = new Map(baseline.files.map((file) => [file.path, file.sha256]));
  const now = new Map((await entries(root)).map((file) => [file.path, file.sha256]));
  const changed = [...new Set([...before.keys(), ...now.keys()])]
    .filter((file) => before.get(file) !== now.get(file))
    .sort();
  if (changed.length > 300)
    throw new Error("This task changes too many files to integrate in one review");
  const changes: DevelopmentReview["changes"] = [],
    conflicts: string[] = [];
  let patch = "",
    truncated = false;
  const nullFile = process.platform === "win32" ? "NUL" : "/dev/null";
  for (const file of changed) {
    const oldPath = before.has(file) ? path.join(directory, file) : nullFile;
    const newPath = now.has(file) ? path.join(root, file) : nullFile;
    let diff = await developmentGit(
      root,
      ["diff", "--no-index", "--no-ext-diff", "--binary", "--", oldPath, newPath],
      undefined,
      true,
    );
    const left = JSON.stringify(`a/${file}`),
      right = JSON.stringify(`b/${file}`);
    diff = diff
      .split("\n")
      .map((line) =>
        line.startsWith("diff --git ")
          ? `diff --git ${left} ${right}`
          : line.startsWith("--- ")
            ? `--- ${before.has(file) ? left : "/dev/null"}`
            : line.startsWith("+++ ")
              ? `+++ ${now.has(file) ? right : "/dev/null"}`
              : line,
      )
      .join("\n");
    patch += diff;
    if (patch.length > 4 * 1024 * 1024)
      throw new Error("The task patch is too large for in-app integration");
    if (diff.length > 64000) truncated = true;
    changes.push({
      path: file,
      kind: !before.has(file) ? "added" : !now.has(file) ? "deleted" : "modified",
      diff: diff.slice(0, 64000),
    });
    const original = path.resolve(baseline.source, file);
    if (
      !inside(baseline.source, original) ||
      (await currentHash(original)) !== (before.get(file) ?? null)
    )
      conflicts.push(file);
  }
  if (
    JSON.stringify([...now]) !==
    JSON.stringify((await entries(root)).map((file) => [file.path, file.sha256]))
  )
    throw new Error("The task changed while reviewing. Stop it and review again.");
  return {
    fingerprint: hash(
      JSON.stringify(changed.map((file) => [file, before.get(file), now.get(file)])),
    ),
    changes,
    conflicts,
    truncated,
    patch,
    source: baseline.source,
  };
}

export async function integrateDevelopmentWorktree(
  storage: string,
  workspace: NonNullable<DevelopmentTask["workspace"]>,
  expected: string,
) {
  const review = await reviewDevelopmentWorktree(storage, workspace);
  if (review.fingerprint !== expected)
    throw new Error("The task changed after review. Review it again before applying.");
  if (review.conflicts.length)
    throw new Error(
      `The original project changed in these files: ${review.conflicts.join(", ")}. Keep both versions and resolve them before applying.`,
    );
  if (!review.patch) return review;
  await developmentGit(
    review.source,
    ["apply", "--check", "--whitespace=nowarn", "-"],
    review.patch,
  );
  await developmentGit(review.source, ["apply", "--whitespace=nowarn", "-"], review.patch);
  // Advance only approved files, retaining the original baseline for unrelated edits.
  const { baseline, directory, root } = await baselineFor(storage, workspace);
  const files = new Map(baseline.files.map((file) => [file.path, file]));
  for (const change of review.changes) {
    const source = path.join(root, change.path),
      target = path.join(directory, change.path);
    if (change.kind === "deleted") {
      await rm(target, { force: true });
      files.delete(change.path);
    } else {
      const bytes = await readFile(source);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
      files.set(change.path, { path: change.path, sha256: hash(bytes), bytes: bytes.length });
    }
  }
  baseline.files = [...files.values()];
  const temporary = `${directory}-${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(baseline), { flag: "wx", mode: 0o600 });
  await (await import("node:fs/promises")).rename(temporary, `${directory}.json`);
  return review;
}
