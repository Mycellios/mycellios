import { request as httpRequest } from "node:http";
import { Readable } from "node:stream";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { AdapterChunk } from "./base.js";
import { readSseData } from "./sse-data.js";
import type { MuseProfile } from "../contracts/muse.js";

const input = z.object({
  messages: z.array(z.object({
    role: z.enum(["user", "system", "assistant"]), content: z.string().min(1).max(2_097_152),
  })).min(1).max(512),
  max_tokens: z.int().min(1).max(32768).default(256),
  temperature: z.number().min(0).max(2).default(0),
  top_p: z.number().gt(0).max(1).default(1),
  seed: z.int().optional(),
});
const eventSchema = z.object({
  model: z.literal("muse"), error: z.never().optional(),
  choices: z.array(z.object({
    index: z.literal(0),
    delta: z.object({ content: z.string().nullish(), tool_calls: z.never().nullish() }),
    finish_reason: z.enum(["stop", "length"]).nullish(),
  })).max(1),
  usage: z.object({ prompt_tokens: z.int().positive(), completion_tokens: z.int().positive() }).nullish(),
});

function fail(): never { throw new Error("muse_local_unavailable"); }

export async function* museChunks(stream: ReadableStream<Uint8Array>, maxTokens: number): AsyncGenerator<AdapterChunk> {
  let terminal: "stop" | "length" | undefined;
  let usage: z.infer<typeof eventSchema>["usage"];
  let index = 0;
  let visible = false;
  let bytes = 0;
  for await (const payload of readSseData(stream)) {
    bytes += Buffer.byteLength(payload);
    if (bytes > 8 * 1024 * 1024) fail();
    if (payload === "[DONE]") {
      if (!terminal || !visible || !usage) fail();
      yield { index, text: "", finishReason: terminal,
        metrics: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens } };
      return;
    }
    const event = eventSchema.parse(JSON.parse(payload));
    const choice = event.choices[0];
    if (terminal && choice) fail();
    const text = choice?.delta.content;
    if (text) {
      if (text.trim()) visible = true;
      yield { index: index++, text };
    }
    if (choice?.finish_reason) terminal = choice.finish_reason;
    if (event.usage) {
      if (usage || !terminal || event.usage.completion_tokens > maxTokens) fail();
      usage = event.usage;
    }
  }
  fail();
}

// The node starts its own pinned process. Never attach to a provider URL, an
// existing standalone instance or a load balancer shared by several GPUs.
export function launchMuse(config: { profile: MuseProfile; binaryPath: string; ggufPath: string; port: number }) {
  const { binaryPath, ggufPath, port, profile } = config;
  const key = randomBytes(32).toString("hex");
  const base = "http://127.0.0.1:" + port;
  const child = spawn(binaryPath, [
    "-m", ggufPath, "--alias", "muse", "--host", "127.0.0.1", "--port", String(port),
    "--device", "CUDA0", "-ngl", "all", "-np", "1", "-c", String(profile.contextLimit),
    "-ctk", "q8_0", "-ctv", "q8_0", "-fa", "on", "--cache-ram", "0",
    "--no-context-shift", "--jinja", "--no-webui", "--no-warmup",
  ], { stdio: ["ignore", "ignore", "pipe"], env: {
    PATH: process.env.PATH, LD_LIBRARY_PATH: [dirname(binaryPath), process.env.LD_LIBRARY_PATH].filter(Boolean).join(":"),
    LLAMA_API_KEY: key, ...(process.env.CUDA_VISIBLE_DEVICES ? { CUDA_VISIBLE_DEVICES: process.env.CUDA_VISIBLE_DEVICES } : {}),
  } });
  let alive = true;
  let offloaded = false;
  let tail = "";
  child.stderr.on("data", (chunk: Buffer) => {
    if (offloaded) return;
    // Consume stderr without recording prompts. CPU fallback is ineligible.
    const lines = (tail + chunk.toString()).split(/[\r\n]/);
    tail = lines.pop()!.slice(-512);
    for (const line of lines) {
      const match = /offloaded (\d+)\/(\d+) layers to GPU/.exec(line);
      if (match && match[1] === match[2] && Number(match[1]) >= profile.layers) offloaded = true;
    }
  });
  const closed = new Promise<void>(resolve => child.once("close", () => { alive = false; resolve(); }));
  child.once("exit", () => { alive = false; });
  child.once("error", () => { alive = false; });
  const request = async (path: string, signal: AbortSignal, body?: unknown) => {
    if (!alive || !offloaded) fail();
    const response = await fetch(base + path, {
      signal, redirect: "error", headers: { authorization: "Bearer " + key, "content-type": "application/json" },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
    if (!response.ok || !alive) { await response.body?.cancel(); fail(); }
    return response;
  };
  async function ready(signal: AbortSignal) {
    if (!alive || !offloaded) return false;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
    const props = await (await request("/props", deadline)).json();
    const models = await (await request("/v1/models", deadline)).json();
    const anonymous = await fetch(base + "/v1/models", { signal: deadline, redirect: "error" });
    await anonymous.body?.cancel();
    return alive && anonymous.status === 401 &&
      z.object({ total_slots: z.literal(1), default_generation_settings: z.object({ n_ctx: z.literal(profile.contextLimit) }) }).safeParse(props).success &&
      z.object({ data: z.array(z.object({ id: z.literal("muse") })).length(1) }).safeParse(models).success;
  }
  return {
    closed, ready,
    async wait(signal: AbortSignal) {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
      while (alive && !deadline.aborted) {
        if (await ready(deadline).catch(() => false)) return;
        await delay(1000, undefined, { signal: deadline });
      }
      fail();
    },
    async *generate(data: unknown, signal: AbortSignal) {
      const body = { ...input.parse(data), model: "muse", stream: true, cache_prompt: false,
        stream_options: { include_usage: true }, chat_template_kwargs: { enable_thinking: false } };
      if (Buffer.byteLength(JSON.stringify(body)) > 4 * 1024 * 1024) fail();
      const { prompt } = z.object({ prompt: z.string() }).parse(await (await request("/apply-template", signal, body)).json());
      const { tokens } = z.object({ tokens: z.array(z.int()).min(1) }).parse(await (await request("/tokenize", signal,
        { content: prompt, parse_special: true, add_special: true })).json());
      if (tokens.length + body.max_tokens > profile.contextLimit) fail();
      // A cold prefill can exceed fetch's independent 300 s header and body
      // timers. The node lease bounds both phases, including a stalled stream.
      if (!alive || !offloaded) fail();
      const response = await new Promise<ReadableStream<Uint8Array>>((resolve, reject) => {
        const req = httpRequest(base + "/v1/chat/completions", {
          method: "POST", signal, agent: false,
          headers: { authorization: "Bearer " + key, "content-type": "application/json" },
        }, res => {
          if (!alive || res.statusCode !== 200 || res.headers["content-type"]?.split(";")[0] !== "text/event-stream") {
            res.destroy();
            reject(new Error("muse_local_unavailable"));
            return;
          }
          resolve(Readable.toWeb(res) as ReadableStream<Uint8Array>);
        });
        req.on("error", reject);
        req.end(JSON.stringify(body));
      });
      yield* museChunks(response, body.max_tokens);
    },
    async stop() {
      if (alive) child.kill();
      const timer = setTimeout(() => { if (alive) child.kill("SIGKILL"); }, 5000);
      await closed;
      clearTimeout(timer);
    },
  };
}
