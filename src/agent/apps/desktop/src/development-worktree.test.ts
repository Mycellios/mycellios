import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  createDevelopmentWorktree,
  developmentGit,
  integrateDevelopmentWorktree,
  reviewDevelopmentWorktree,
} from "./development-worktree.js";

let root: string, source: string, storage: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "mc-task-worktree-"));
  source = path.join(root, "source");
  storage = path.join(root, "private");
  await mkdir(source);
  await developmentGit(source, ["init", "--initial-branch=main"]);
});
afterEach(async () => {
  if (
    path.dirname(root) !== path.resolve(tmpdir()) ||
    !path.basename(root).startsWith("mc-task-worktree-")
  )
    throw new Error("Unsafe cleanup");
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
});
async function seed() {
  await writeFile(path.join(source, "file.txt"), "base\n");
  await writeFile(path.join(source, "deleted.txt"), "old\n");
  await developmentGit(source, ["add", "."]);
  await developmentGit(source, [
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-m",
    "fixture",
  ]);
}
it("preserves dirty originals and gives simultaneous tasks independent worktrees", async () => {
  await seed();
  await writeFile(path.join(source, "file.txt"), "local draft\n");
  await writeFile(path.join(source, "new.txt"), "untracked\n");
  await writeFile(path.join(source, ".env"), "SECRET=fixture");
  await rm(path.join(source, "deleted.txt"));
  const original = await developmentGit(source, ["status", "--porcelain"]);
  const first = await createDevelopmentWorktree(source, storage, randomUUID());
  const second = await createDevelopmentWorktree(source, storage, randomUUID());
  expect(first.root).not.toBe(second.root);
  expect(first.branch).not.toBe(second.branch);
  expect(await readFile(path.join(first.root, "file.txt"), "utf8")).toBe("local draft\n");
  expect(await readFile(path.join(first.root, "new.txt"), "utf8")).toBe("untracked\n");
  await expect(readFile(path.join(first.root, ".env"))).rejects.toThrow();
  expect((await reviewDevelopmentWorktree(storage, first)).changes).toEqual([]);
  await writeFile(path.join(first.root, "file.txt"), "task change\n");
  expect(await readFile(path.join(second.root, "file.txt"), "utf8")).toBe("local draft\n");
  expect(await developmentGit(source, ["status", "--porcelain"])).toBe(original);
});
it("applies text, binary, new and deleted files without committing and advances the review baseline", async () => {
  await seed();
  const head = await developmentGit(source, ["rev-parse", "HEAD"]);
  const task = await createDevelopmentWorktree(source, storage, randomUUID());
  await writeFile(path.join(task.root, "file.txt"), "changed\n");
  await rm(path.join(task.root, "deleted.txt"));
  await writeFile(path.join(task.root, "binary.bin"), Buffer.from([0, 1, 2, 255]));
  await writeFile(path.join(task.root, "space name.txt"), "added\n");
  const review = await reviewDevelopmentWorktree(storage, task);
  expect(review.changes).toHaveLength(4);
  expect(review.conflicts).toEqual([]);
  await integrateDevelopmentWorktree(storage, task, review.fingerprint);
  expect(await readFile(path.join(source, "file.txt"), "utf8")).toBe("changed\n");
  expect(await readFile(path.join(source, "binary.bin"))).toEqual(Buffer.from([0, 1, 2, 255]));
  await expect(readFile(path.join(source, "deleted.txt"))).rejects.toThrow();
  expect((await reviewDevelopmentWorktree(storage, task)).changes).toEqual([]);
  expect(await developmentGit(source, ["rev-parse", "HEAD"])).toBe(head);
});
it("blocks overlapping original edits and stale review fingerprints", async () => {
  await seed();
  const task = await createDevelopmentWorktree(source, storage, randomUUID());
  await writeFile(path.join(task.root, "file.txt"), "task\n");
  const review = await reviewDevelopmentWorktree(storage, task);
  await writeFile(path.join(task.root, "file.txt"), "task newer\n");
  await expect(integrateDevelopmentWorktree(storage, task, review.fingerprint)).rejects.toThrow(
    "changed after review",
  );
  await writeFile(path.join(source, "file.txt"), "other agent\n");
  const conflict = await reviewDevelopmentWorktree(storage, task);
  expect(conflict.conflicts).toEqual(["file.txt"]);
  await expect(integrateDevelopmentWorktree(storage, task, conflict.fingerprint)).rejects.toThrow(
    "original project changed",
  );
  expect(await readFile(path.join(source, "file.txt"), "utf8")).toBe("other agent\n");
});
it("supports an empty project without inventing a seed commit", async () => {
  const task = await createDevelopmentWorktree(source, storage, randomUUID());
  expect(task.baseCommit).toBeNull();
  await writeFile(path.join(task.root, "index.html"), "<h1>New project</h1>");
  const review = await reviewDevelopmentWorktree(storage, task);
  await integrateDevelopmentWorktree(storage, task, review.fingerprint);
  expect(await readFile(path.join(source, "index.html"), "utf8")).toContain("New project");
  await expect(developmentGit(source, ["rev-parse", "--verify", "HEAD"])).rejects.toThrow();
});
