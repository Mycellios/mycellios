import { randomUUID } from "node:crypto";
import type { CoordinatorConfig } from "../core/config.js";
import { resolveSupportAssistantModel, type SupportAssistantSettings } from "../support/assistant.js";
import type { FastifyReply } from "fastify";
import { z } from "zod";
import type { ChatCompletionRequest } from "../contracts/types.js";

export const SUPPORT_OMNIROUTE_MODEL = "antseed/free";
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const chunkSchema = z.object({
  error: z.null().optional(),
  choices: z.array(z.object({
    index: z.literal(0),
    delta: z.object({
      role: z.enum(["assistant", ""]).nullish(),
      content: z.string().nullish(),
      tool_calls: z.array(z.never()).max(0).nullish(),
      function_call: z.null().optional(),
    }),
    finish_reason: z.enum(["stop", "length"]).nullish(),
  })).max(1),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
    total_tokens: z.number().int().nonnegative(),
  }).nullish(),
});

export function createSupportRuntime(
  supportOmniRoute: CoordinatorConfig["supportAssistantOmniRoute"],
  benchmarkableActiveModelIds: () => Promise<string[]>,
  readSettings: () => Promise<SupportAssistantSettings>,
) {
  const supportProvider: "omniroute" | "mycellios-network" = supportOmniRoute ? "omniroute" : "mycellios-network";
  const availableNetworkSupportModels = async (): Promise<string[]> =>
    (await benchmarkableActiveModelIds()).sort((left, right) => left.localeCompare(right));

  const supportRuntimeSettings = <T extends { modelId: string | null }>(settings: T): T =>
    supportOmniRoute ? { ...settings, modelId: SUPPORT_OMNIROUTE_MODEL } : settings;

  const availableSupportAssistantModels = async (): Promise<string[]> => supportOmniRoute
    ? supportOmniRoute.apiKey && supportOmniRoute.origin ? [SUPPORT_OMNIROUTE_MODEL] : []
    : availableNetworkSupportModels();

  const publicSupportAssistantConfig = async () => {
    const settings = supportRuntimeSettings(await readSettings());
    const availableModels = await availableSupportAssistantModels();
    const selectedModel = resolveSupportAssistantModel(settings, availableModels);
    return {
      enabled: settings.enabled,
      available: settings.enabled && selectedModel !== null,
      provider: supportProvider,
      configuredModel: settings.modelId,
      selectedModel,
      availableModels,
      welcomeMessage: settings.welcomeMessage,
      suggestions: settings.suggestions,
      allowDeviceControl: settings.allowDeviceControl,
      updatedAt: settings.updatedAt ? new Date(settings.updatedAt).toISOString() : null,
    };
  };

  return {
    supportProvider, availableNetworkSupportModels, supportRuntimeSettings,
    availableSupportAssistantModels, publicSupportAssistantConfig,
  };
}

export async function streamOmniRouteSupport(
  reply: FastifyReply,
  request: ChatCompletionRequest & { session_id: string; deadline_ms: number },
  apiKey: string,
  origin: string,
): Promise<void> {
  const stream = reply.raw;
  if (stream.destroyed) return;
  const controller = new AbortController();
  const abort = () => controller.abort();
  stream.once("close", abort);

  const id = randomUUID();
  const sessionHeader = encodeURIComponent(request.session_id.toWellFormed());
  const envelope = {
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1_000),
    model: SUPPORT_OMNIROUTE_MODEL,
  };
  const writeChunk = (delta: { role?: "assistant"; content?: string }, finishReason: string | null = null, extra = {}) => {
    stream.write(`data: ${JSON.stringify({
      ...envelope,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...extra,
    })}\n\n`);
  };

  reply.hijack();
  stream.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
    "x-network-request-id": id,
    "x-network-session-id": sessionHeader,
    "x-mycellios-assistant-provider": "omniroute",
    "x-mycellios-assistant-model": SUPPORT_OMNIROUTE_MODEL,
  });
  writeChunk({ role: "assistant" }, null, {
    x_network: { session_id: request.session_id, route_class: "external" },
  });
  const heartbeat = setInterval(() => stream.write(": mycellios-assistant-heartbeat\n\n"), 10_000);
  heartbeat.unref();
  const deadline = setTimeout(abort, request.deadline_ms);
  deadline.unref();

  try {
    const response = await fetch(origin + "/v1/chat/completions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        model: SUPPORT_OMNIROUTE_MODEL,
        messages: request.messages,
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: request.max_tokens,
        temperature: request.temperature,
        top_p: request.top_p,
      }),
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok || !response.headers.get("content-type")?.includes("text/event-stream") || !response.body) {
      throw new Error("support_upstream_unavailable");
    }
    let finishReason: "stop" | "length" | null = null;
    let hasText = false;
    let usage: z.infer<typeof chunkSchema>["usage"];
    for await (const data of supportStreamData(response.body)) {
      if (data === "[DONE]") {
        if (!finishReason || !hasText) break;
        writeChunk({}, finishReason, { usage: usage ?? {} });
        return;
      }
      const chunk = chunkSchema.parse(JSON.parse(data));
      const choice = chunk.choices[0];
      if (choice && finishReason) throw new Error("support_upstream_invalid");
      if (choice?.delta.content) {
        hasText ||= choice.delta.content.trim().length > 0;
        writeChunk({ content: choice.delta.content });
      }
      finishReason = choice?.finish_reason ?? finishReason;
      usage = chunk.usage ?? usage;
    }
    throw new Error("support_upstream_incomplete");
  } catch {
    if (!stream.destroyed) {
      stream.write('data: {"error":{"code":"assistant_model_unavailable","message":"The support assistant model is unavailable right now."}}\n\n');
    }
  } finally {
    clearTimeout(deadline);
    clearInterval(heartbeat);
    abort();
    stream.removeListener("close", abort);
    if (!stream.destroyed) stream.end("data: [DONE]\n\n");
  }
}

async function* supportStreamData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new Error("support_upstream_response_too_large");
      buffer += decoder.decode(value, { stream: true });
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const data = buffer.slice(0, boundary.index).split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        buffer = buffer.slice(boundary.index + boundary[0].length);
        if (data) yield data.trim();
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
