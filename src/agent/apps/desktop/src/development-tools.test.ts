import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createDevelopmentTools } from "./development-tools.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "mc-project-tools-"));
});
afterEach(async () => {
  if (
    path.dirname(root) !== path.resolve(tmpdir()) ||
    !path.basename(root).startsWith("mc-project-tools-")
  )
    throw new Error("Unsafe cleanup");
  await rm(root, { recursive: true, force: true });
});
it("rejects escaping paths and checks source hashes before replacing files", async () => {
  const tools = createDevelopmentTools({ root, cwd: root, validate: async () => {} });
  await writeFile(path.join(root, "file.txt"), "original");
  await expect(tools.execute("read_file", { path: "../outside.txt" })).rejects.toThrow("worktree");
  const original = (await tools.execute("read_file", { path: "file.txt" })) as { sha256: string };
  await writeFile(path.join(root, "file.txt"), "concurrent edit");
  await expect(
    tools.execute("write_file", {
      path: "file.txt",
      content: "overwrite",
      expectedSha256: original.sha256,
    }),
  ).rejects.toThrow("changed");
  expect(await readFile(path.join(root, "file.txt"), "utf8")).toBe("concurrent edit");
  const latest = (await tools.execute("read_file", { path: "file.txt" })) as { sha256: string };
  await tools.execute("write_file", {
    path: "file.txt",
    content: "reviewed change",
    expectedSha256: latest.sha256,
  });
  expect(await readFile(path.join(root, "file.txt"), "utf8")).toBe("reviewed change");
});
it("creates nested source files and denies tools after consent revocation or Stop", async () => {
  let allowed = true;
  const tools = createDevelopmentTools({
    root,
    cwd: root,
    validate: async () => {
      if (!allowed) throw new Error("Revoked");
    },
  });
  await tools.execute("write_file", { path: "src/new.ts", content: "export const ready = true;" });
  expect(await readFile(path.join(root, "src/new.ts"), "utf8")).toContain("ready");
  allowed = false;
  await expect(tools.execute("read_file", { path: "src/new.ts" })).rejects.toThrow("Revoked");
  tools.stop();
  allowed = true;
  await expect(tools.execute("read_file", { path: "src/new.ts" })).rejects.toThrow("stopped");
});
