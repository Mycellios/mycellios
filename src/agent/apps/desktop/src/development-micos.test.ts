import { expect, it, vi } from "vitest";
import { MicoDevelopmentExecutor, type MicoExecutionInput } from "./development-micos.js";

const bot = {
  id: "mico",
  spaceId: "space",
  name: "Existing Mico",
  title: "",
  description: "",
  instructions: "original instructions",
  color: "forest",
  notifyOnFinish: false,
  pinned: false,
  sectionId: null,
  archivedAt: null,
  unread: false,
  parentBotId: null,
  memoryScope: null,
  threadId: "main-thread",
  preview: "",
  status: "idle",
  computerMode: "team",
  updatedAt: "2026-11-03T00:00:00Z",
  createdAt: "2026-11-03T00:00:00Z",
  voiceId: null,
  autoSpeak: false,
  modelProvider: "original-provider",
  modelId: "original-model",
  thinkingLevel: null,
  teamChatAmbientEnabled: false,
  teamChatRules: "",
  webhookConfigured: false,
  spawnKey: null,
};
function input(): MicoExecutionInput {
  return {
    scope: "owner/space",
    project: { id: "project", micoId: "mico" } as never,
    task: { id: "task", title: "Change", micoId: "mico" } as never,
    cwd: "/worktree",
    text: "Change the heading",
    instructions: "Project instructions",
    background: false,
    validate: vi.fn(async () => {}),
    onThread: vi.fn(async () => {}),
    onEvent: vi.fn(),
  };
}
it("uses the existing Mico and an independent thread without replacing its model or sending setup into main chat", async () => {
  const request = vi.fn(async (_scope: string, method: string, _input: unknown) => {
    if (method === "bots/get") return bot;
    if (method === "development/open") return { threadId: "task-thread" };
    if (method === "threads/send") return { runId: "run" };
    if (method === "development/status")
      return { status: "completed", detail: "Done", error: null };
    throw new Error(`Unexpected endpoint ${method}`);
  });
  const release = vi.fn(),
    bind = vi.fn(async () => release),
    options = input();
  options.message = {
    taskId: "task",
    text: options.text,
    clientNonce: "original-send",
    artifactIds: ["task-artifact"],
    replyToMessageId: "task-question",
    replyQuote: "Selected text",
  };
  await new MicoDevelopmentExecutor(request, bind).execute(options).complete;
  expect(request.mock.calls.map((call) => call[1])).toEqual([
    "bots/get",
    "development/open",
    "threads/send",
    "development/status",
  ]);
  expect(request.mock.calls[2][2]).toMatchObject({
    botId: "mico",
    taskThreadId: "task-thread",
    text: "Change the heading",
    taskInstructions: "Project instructions",
    clientNonce: "original-send",
    artifactIds: ["task-artifact"],
    replyToMessageId: "task-question",
    replyQuote: "Selected text",
  });
  expect(request.mock.calls[2][2]).not.toHaveProperty("modelId");
  expect(bind).toHaveBeenCalledWith(
    options.scope,
    "task-thread",
    "mico",
    "/worktree",
    options.validate,
    undefined,
  );
  expect(release).toHaveBeenCalledOnce();
  expect(options.onEvent).toHaveBeenCalledWith({ type: "text", text: "Done" });
});
it("refuses an older API without sending to the main chat or starting a local model", async () => {
  const request = vi.fn(async (_scope: string, method: string) => {
      if (method === "bots/get") return bot;
      throw new Error("not supported");
    }),
    bind = vi.fn();
  await expect(
    new MicoDevelopmentExecutor(request, bind).execute(input()).complete,
  ).rejects.toThrow("API update");
  expect(request).toHaveBeenCalledTimes(2);
  expect(bind).not.toHaveBeenCalled();
});
it("keeps Play preparation in the task's auxiliary run", async () => {
  const request = vi.fn(async (_scope: string, method: string) => {
    if (method === "bots/get") return bot;
    if (method === "development/open") return { threadId: "task-thread" };
    if (method === "threads/prepareProject") return { runId: "setup" };
    if (method === "development/status")
      return { status: "completed", detail: "Prepared", error: null };
    throw new Error("Wrong endpoint");
  });
  await new MicoDevelopmentExecutor(request, async () => () => {}).execute({
    ...input(),
    background: true,
  }).complete;
  expect(request.mock.calls.map((call) => call[1])).not.toContain("threads/send");
});
it("does not bind another Mico returned by a stale identity response", async () => {
  const bind = vi.fn();
  await expect(
    new MicoDevelopmentExecutor(async () => ({ ...bot, id: "other" }), bind).execute(input())
      .complete,
  ).rejects.toThrow("identity changed");
  expect(bind).not.toHaveBeenCalled();
});
it("keeps the task binding and reports a failed cancellation so Stop can be retried", async () => {
  let refuseStop = true;
  const request = vi.fn(async (_scope: string, method: string) => {
    if (method === "bots/get") return bot;
    if (method === "development/open") return { threadId: "task-thread" };
    if (method === "threads/send") return { runId: "task-run" };
    if (method === "development/status") return { status: "running", detail: "", error: null };
    if (method === "threads/stop") {
      if (refuseStop) throw new Error("temporarily disconnected");
      return { ok: true };
    }
    throw new Error(method);
  });
  const release = vi.fn();
  const execution = new MicoDevelopmentExecutor(request, async () => release).execute(input());
  const completed = execution.complete.catch((error) => error);
  await vi.waitFor(() =>
    expect(request.mock.calls.some((call) => call[1] === "development/status")).toBe(true),
  );
  await expect(execution.stop()).rejects.toThrow("temporarily disconnected");
  expect(release).not.toHaveBeenCalled();
  refuseStop = false;
  await execution.stop();
  await completed;
  expect(release).toHaveBeenCalledOnce();
});
