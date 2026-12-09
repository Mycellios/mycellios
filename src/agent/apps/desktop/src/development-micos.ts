import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { BotSchema } from "@rakazo/contracts";
import type {
  DevelopmentMico,
  DevelopmentProject,
  DevelopmentTask,
  DevelopmentTaskMessage,
} from "../../../packages/contracts/src/development-projects.js";
import type { DevelopmentAgentEvent } from "./development-executor.js";

type Request = (
  scope: string,
  method: string,
  input: unknown,
  signal?: AbortSignal,
) => Promise<unknown>;
export interface MicoExecutionInput {
  scope: string;
  project: DevelopmentProject;
  task: DevelopmentTask;
  cwd: string;
  text: string;
  instructions: string;
  background: boolean;
  scheduler?: string;
  validate(): Promise<void>;
  onThread(id: string): Promise<void>;
  onAccepted?(): void;
  onEvent(event: DevelopmentAgentEvent): void;
  message?: DevelopmentTaskMessage;
}
export interface DevelopmentMicos {
  list(scope: string): Promise<DevelopmentMico[]>;
  get(scope: string, id: string): Promise<DevelopmentMico>;
  execute(input: MicoExecutionInput): { complete: Promise<void>; stop(): void | Promise<void> };
}
/** Uses the existing authenticated Mico executor. No local model selection or credential copies. */
export class MicoDevelopmentExecutor implements DevelopmentMicos {
  constructor(
    private readonly request: Request,
    private readonly bind: (
      scope: string,
      threadId: string,
      botId: string,
      cwd: string,
      validate: () => Promise<void>,
      scheduler?: string,
    ) => Promise<() => void>,
  ) {}
  async list(scope: string) {
    const rows = await this.request(scope, "bots/list", undefined);
    if (!Array.isArray(rows)) throw new Error("Invalid Mico list");
    return rows
      .map((row) => BotSchema.parse(row))
      .filter((row) => !row.archivedAt)
      .map(({ id, name, modelId, modelProvider, agentEngine, color }) => ({
        id,
        name,
        modelId,
        modelProvider,
        agentEngine,
        color,
      }));
  }
  async get(scope: string, id: string) {
    const bot = BotSchema.parse(await this.request(scope, "bots/get", { botId: id }));
    if (bot.id !== id) throw new Error("Mico identity changed");
    const { name, modelId, modelProvider, agentEngine, color } = bot;
    return { id, name, modelId, modelProvider, agentEngine, color };
  }
  execute(input: MicoExecutionInput) {
    const controller = new AbortController();
    let target: { botId: string; taskThreadId: string } | undefined, runId: string | undefined;
    let release: (() => void) | undefined;
    const complete = (async () => {
      const botId = input.task.micoId ?? input.project.micoId;
      if (!botId) throw new Error("Assign an existing Mico to this project first.");
      await input.validate();
      await this.get(input.scope, botId);
      controller.signal.throwIfAborted();
      let opened: unknown;
      try {
        opened = await this.request(
          input.scope,
          "development/open",
          { botId, projectKey: input.project.id, taskKey: input.task.id, title: input.task.title },
          controller.signal,
        );
      } catch (error) {
        throw new Error(
          "This server needs the Mico task-conversation API update. Your main chat and local files were not sent. " +
            (error instanceof Error ? error.message : ""),
        );
      }
      const threadId = (opened as { threadId?: unknown })?.threadId;
      if (typeof threadId !== "string" || !threadId || threadId.length > 256)
        throw new Error("Invalid Mico task conversation");
      target = { botId, taskThreadId: threadId };
      await input.onThread(threadId);
      release = await this.bind(
        input.scope,
        threadId,
        botId,
        input.cwd,
        input.validate,
        input.scheduler,
      );
      await input.validate();
      controller.signal.throwIfAborted();
      const accepted = (await this.request(
        input.scope,
        input.background ? "threads/prepareProject" : "threads/send",
        input.background
          ? { ...target, requestId: randomUUID(), prompt: `${input.instructions}\n\n${input.text}` }
          : {
              ...target,
              text: input.text,
              taskInstructions: input.instructions,
              ...(input.message?.queueOnlyWhenIdle ? { queueOnlyWhenIdle: true } : {}),
              clientNonce: input.message?.clientNonce ?? randomUUID(),
              ...(input.message?.artifactIds?.length
                ? { artifactIds: input.message.artifactIds }
                : {}),
              ...(input.message?.replyToMessageId
                ? { replyToMessageId: input.message.replyToMessageId }
                : {}),
              ...(input.message?.replyQuote ? { replyQuote: input.message.replyQuote } : {}),
            },
        controller.signal,
      )) as { runId: string };
      runId = accepted.runId;
      if (typeof runId !== "string" || !runId) throw new Error("The Mico did not confirm this send.");
      input.onAccepted?.();
      if (typeof runId !== "string") throw new Error("Invalid Mico run receipt");
      let previous = "";
      while (true) {
        await input.validate();
        controller.signal.throwIfAborted();
        const state = (await this.request(
          input.scope,
          "development/status",
          { ...target, runId },
          controller.signal,
        )) as { status: string; detail: string; error: string | null };
        if (typeof state.detail !== "string" || state.detail.length > 128000)
          throw new Error("Invalid Mico run output");
        if (state.detail.startsWith(previous)) {
          const delta = state.detail.slice(previous.length);
          if (delta) input.onEvent({ type: "text", text: delta });
        }
        previous = state.detail;
        if (state.status === "completed") return;
        if (state.status === "failed" || state.status === "cancelled")
          throw new Error(state.error || "The Mico task stopped");
        if (state.status === "waiting_input")
          input.onEvent({
            type: "activity",
            text: "The Mico needs your answer in this task conversation.",
          });
        await delay(1500, undefined, { signal: controller.signal });
      }
    })().finally(() => release?.());
    return {
      complete,
      stop: async () => {
        if (target && runId)
          await this.request(
            input.scope,
            input.background ? "threads/stopProjectPreparation" : "threads/stop",
            input.background ? { ...target, runId } : target,
          );
        controller.abort();
      },
    };
  }
}
