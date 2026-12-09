import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { DevelopmentStore } from "./development-store.js";

let root: string, store: DevelopmentStore;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "mc-task-store-"));
  store = new DevelopmentStore(root);
});
afterEach(async () => {
  if (
    path.dirname(root) !== path.resolve(tmpdir()) ||
    !path.basename(root).startsWith("mc-task-store-")
  )
    throw new Error("Unsafe cleanup");
  await rm(root, { recursive: true, force: true });
});
it("serializes simultaneous task writes and isolates account/Space state", async () => {
  await Promise.all(
    Array.from({ length: 10 }, (_, index) =>
      store.mutate("account-a/space-a", (state) => {
        state.agents.push({
          id: randomUUID(),
          name: String(index),
          engine: "codex",
          instructions: "",
        });
      }),
    ),
  );
  expect((await store.read("account-a/space-a")).agents).toHaveLength(10);
  expect((await store.read("account-a/space-a")).revision).toBe(10);
  expect((await store.read("account-b/space-a")).agents).toEqual([]);
  expect((await store.read("account-a/space-b")).agents).toEqual([]);
});
it("retains unreadable state for recovery instead of replacing conversations", async () => {
  await store.mutate("account", () => {});
  const file = path.join(store.directory("account"), "workspace.json");
  await writeFile(file, "broken-but-recoverable");
  await expect(store.mutate("account", () => {})).rejects.toThrow();
  expect(await readFile(file, "utf8")).toBe("broken-but-recoverable");
});
