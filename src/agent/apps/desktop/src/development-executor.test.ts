import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { developmentAgentArguments, runDevelopmentAgent } from "./development-executor.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "mc-executor-test-"));
});
afterEach(async () => {
  if (
    path.dirname(root) !== path.resolve(tmpdir()) ||
    !path.basename(root).startsWith("mc-executor-test-")
  )
    throw new Error("Unsafe cleanup");
  await rm(root, { recursive: true, force: true });
});
it("routes native model tools through the task workspace and requires terminal completion", async () => {
  await writeFile(path.join(root, "fixture.txt"), "native fixture");
  const onEvent = vi.fn(),
    validate = vi.fn(async () => {});
  const run = runDevelopmentAgent({
    engine: "codex",
    cwd: root,
    prompt: "read fixture",
    validate,
    onEvent,
    command: { command: "/codex" },
    runtimeFactory: () => ({
      describe: vi.fn() as any,
      abort: vi.fn(),
      async *run(request) {
        const file = (await request.executeTool!(
          "read_file",
          { path: "fixture.txt" },
          "test",
        )) as any;
        expect(file.content).toBe("native fixture");
        yield { type: "text", text: "Read the task fixture" };
        yield { type: "done" };
      },
    }),
  });
  await run.complete;
  expect(onEvent).toHaveBeenCalledWith({ type: "text", text: "Read the task fixture" });
  expect(validate).toHaveBeenCalled();
});
it("does not report a partial native turn as completed", async () => {
  const run = runDevelopmentAgent({
    engine: "codex",
    cwd: root,
    prompt: "read",
    onEvent: vi.fn(),
    command: { command: "/codex" },
    runtimeFactory: () => ({
      describe: vi.fn() as any,
      abort: vi.fn(),
      async *run() {
        yield { type: "text", text: "partial" };
      },
    }),
  });
  await expect(run.complete).rejects.toThrow("before completing");
});
it("uses project-local model selection and explicitly disables inherited external tools", () => {
  const args = developmentAgentArguments("codex", "account-model", ["computer_use", "private-app"]);
  expect(args).toContain('model="account-model"');
  expect(args).toContain("mcp_servers.computer_use.enabled=false");
  expect(args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
  expect(() => developmentAgentArguments("codex", undefined, ["bad.name"])).toThrow();
});
