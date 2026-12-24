import { request, type IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { z } from "zod";
import { AdapterError, type AdapterChunk, type AdapterRequest, type InferenceAdapter } from "./base.js";
import { readSseData } from "./sse-data.js";

// First use may include CPU kernel tuning before any response headers arrive.
export const LOCAL_GENERATION_TIMEOUT_MS = 300_000;
const modelId = z.string().min(1).max(512).regex(/^[^\s\p{Cc}]+$/u);
const catalog = z.object({ data: z.array(z.object({ id: modelId }).passthrough()).max(4096) });
const input = z.object({
  model: modelId,
  messages: z.array(z.object({
    role: z.enum(["user", "system", "assistant"]),
    content: z.string().min(1).max(65536),
  })).min(1).max(128),
  max_tokens: z.int().min(1).max(4096).default(256),
  temperature: z.number().min(0).max(2).default(0),
  top_p: z.number().gt(0).max(1).default(1),
});
const eventSchema = z.object({
  model: modelId,
  error: z.never().optional(),
  choices: z.array(z.object({
    index: z.literal(0),
    delta: z.object({
      content: z.string().nullish(),
      tool_calls: z.never().nullish(),
    }),
    finish_reason: z.enum(["stop", "length"]).nullish(),
  })).max(1),
  usage: z.object({ prompt_tokens: z.int().nonnegative(), completion_tokens: z.int().nonnegative() }).nullish(),
});

function failure(code: string) {
  return new AdapterError(`magnitude_${code}`, `magnitude_${code}`, false);
}

// This deliberately has no worker AdapterKind, deployment or lease admission.
export class LocalMagnitude implements Pick<InferenceAdapter, "generate"> {
  constructor(private readonly port = 10100) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw failure("invalid_port");
  }

  private async call(path: string, signal: AbortSignal, body?: string): Promise<IncomingMessage> {
    // A direct socket skips environment proxies and never follows redirects.
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = request({
        host: "127.0.0.1", port: this.port, path, agent: false, signal,
        method: body ? "POST" : "GET",
        headers: body ? { "content-type": "application/json", accept: "text/event-stream" } : {},
      }, resolve);
      req.on("error", () => reject(failure("unavailable")));
      req.end(body);
    });
    if (response.statusCode !== 200) {
      response.destroy();
      throw failure("http_error");
    }
    return response;
  }

  private async readJson(path: string, signal: AbortSignal): Promise<unknown> {
    const response = await this.call(path, signal);
    const parts: Buffer[] = [];
    let bytes = 0;
    for await (const part of response) {
      bytes += part.length;
      if (bytes > 1024 * 1024) throw failure("response_too_large");
      parts.push(part);
    }
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  }

  async inspect(signal: AbortSignal) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    try {
      const health = await this.readJson("/health", deadline);
      if (!z.object({ service: z.literal("magnitude-acn") }).safeParse(health).success) {
        throw failure("unexpected_service");
      }
      const { data } = catalog.parse(await this.readJson("/inference/v1/models", deadline));
      return { health, data };
    } catch (error) {
      if (deadline.aborted) throw failure("aborted");
      if (error instanceof AdapterError) throw error;
      throw failure("invalid_catalog");
    }
  }

  async models(signal: AbortSignal = new AbortController().signal): Promise<string[]> {
    return (await this.inspect(signal)).data.map(({ id }) => id);
  }

  async *generate(job: AdapterRequest, signal: AbortSignal,
    verify?: (snapshot: Awaited<ReturnType<LocalMagnitude["inspect"]>>) => void): AsyncIterable<AdapterChunk> {
    if (job.lease) throw failure("local_only");
    const parsed = input.safeParse(job.request);
    if (!parsed.success) throw failure("invalid_request");
    const body = JSON.stringify({ ...parsed.data, stream: true, stream_options: { include_usage: true } });
    if (Buffer.byteLength(body) > 256 * 1024) throw failure("invalid_request");
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(LOCAL_GENERATION_TIMEOUT_MS)]);
    const snapshot = await this.inspect(deadline);
    verify?.(snapshot);
    if (!snapshot.data.some(m => m.id === parsed.data.model)) throw failure("model_unavailable");

    let response: IncomingMessage | undefined;
    try {
      response = await this.call("/inference/v1/chat/completions", deadline, body);
      if (response.headers["content-type"]?.split(";")[0]?.trim() !== "text/event-stream") {
        throw failure("invalid_stream");
      }
      let terminal = false;
      let usage: z.infer<typeof eventSchema>["usage"];
      let index = 0;
      let visible = false;
      let bytes = 0;
      const stream = Readable.toWeb(response) as ReadableStream<Uint8Array>;
      for await (const payload of readSseData(stream)) {
        bytes += Buffer.byteLength(payload);
        if (bytes > 8 * 1024 * 1024) throw failure("stream_too_large");
        if (payload === "[DONE]") {
          if (!terminal) throw failure("truncated_stream");
          if (!visible) throw failure("empty_output");
          if (usage) {
            yield { index, text: "", metrics: {
              inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens,
            } };
          }
          return;
        }
        const event = eventSchema.parse(JSON.parse(payload));
        if (event.model !== parsed.data.model) throw failure("model_mismatch");
        const choice = event.choices[0];
        if (terminal && choice) throw failure("invalid_stream");
        const text = choice?.delta.content;
        if (text) {
          if (text.trim()) visible = true;
          yield { index: index++, text };
        }
        if (choice?.finish_reason) terminal = true;
        if (event.usage) {
          if (usage || !terminal || event.usage.completion_tokens > parsed.data.max_tokens) throw failure("invalid_stream");
          usage = event.usage;
        }
      }
      throw failure("truncated_stream");
    } catch (error) {
      if (deadline.aborted) throw failure("aborted");
      if (error instanceof AdapterError) throw error;
      throw failure("invalid_stream");
    } finally {
      response?.destroy();
    }
  }
}
