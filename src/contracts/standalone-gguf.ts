import { z } from "zod";

export const contextMargin = 1024;
export const maxResponseTokens = 32768;
// Shared by managed pre-admission and the worker's measured token gate.
export const museCapacity = { shortTokens: 16384, bulk: 4, total: 6, ordinary: 2 } as const;
export const profiles = {
  muse: { slots: 12, context: 573440, kv: "q8_0" },
  "qwen4-35b-a3b": { slots: 1, context: 262144, kv: "q4_0" },
} as const;
export function contextFor(model: Model, vision: boolean) {
  return model === "muse" && vision ? 524288 : profiles[model].context;
}
export const modelId = z.enum(["muse", "qwen4-35b-a3b"]);
export type Model = z.infer<typeof modelId>;
export const digest = z.string().regex(/^[a-f0-9]{64}$/);
const file = z.strictObject({ path: z.string().startsWith("/"), sha256: digest });
export const manifest = z.strictObject({
  muse: z.strictObject({ binary: file, weights: file, draft: file, projector: file.optional(), port: z.int().min(1024).max(65535),
    // Fork-specific DFlash2 options, including the position of the pinned draft.
    dflash2: z.array(z.string()).refine(args => args.includes("{draft}") && args.some(s => /dflash/i.test(s))),
    prefix: z.enum(["", "/inference"]) }),
  "qwen4-35b-a3b": z.strictObject({ binary: file, shards: z.array(file).min(2), port: z.int().min(1024).max(65535) }).optional(),
});
export const reconnectGraceMs = 120_000;
export function proof(nonce: string, sha: string, session?: string) {
  if (session) return Buffer.from(JSON.stringify(["mycellios.gguf.resume.v1", nonce, sha, session]));
  return Buffer.from(JSON.stringify(["mycellios.gguf.v1", nonce, sha]));
}
// Inline bytes only. Never let the inference host resolve an attachment URL.
function validImage(url: string) {
  const kind = url.startsWith("data:image/png;base64,") ? "png"
    : url.startsWith("data:image/jpeg;base64,") ? "jpeg" : undefined;
  if (!kind || url.length > 4 * 1024 * 1024) return false;
  const raw = url.slice(url.indexOf(",") + 1);
  const bytes = Buffer.from(raw, "base64");
  if (bytes.length < 24 || bytes.toString("base64") !== raw) return false;
  const fits = (w: number, h: number) => w > 0 && h > 0 && w <= 4096 && h <= 4096 && w * h <= 9_000_000;
  if (kind === "png") return bytes.subarray(0, 16).toString("hex") === "89504e470d0a1a0a0000000d49484452"
    && fits(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  if (bytes.readUInt16BE(0) !== 0xffd8) return false;
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return false;
    const marker = bytes[at + 1]!;
    const size = bytes.readUInt16BE(at + 2);
    if (size < 2 || at + size + 2 > bytes.length || marker === 0xda || marker === 0xd9) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) return size >= 8 && fits(bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5));
    at += size + 2;
  }
  return false;
}

const part = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string() }),
  z.strictObject({ type: z.literal("image_url"), image_url: z.strictObject({
    url: z.string().refine(validImage), detail: z.enum(["auto", "low", "high"]).optional(),
  }) }),
]);
export function imageCount(messages: { content?: string | null | undefined | z.infer<typeof part>[] }[]) {
  return messages.reduce((sum, m) => sum + (Array.isArray(m.content)
    ? m.content.filter(p => p.type === "image_url").length : 0), 0);
}
const chatWith = (visual: Model) => z.strictObject({
  model: modelId, messages: z.array(z.object({
    role: z.enum(["system", "developer", "user", "assistant", "tool"]),
    content: z.union([z.string(), z.array(part).min(1)]).nullable().optional(),
  }).passthrough()).min(1),
  max_tokens: z.int().min(1).max(maxResponseTokens).optional(), max_completion_tokens: z.int().min(1).max(maxResponseTokens).optional(),
  n: z.literal(1).optional(), cache_prompt: z.literal(false).optional(),
  tools: z.array(z.unknown()).optional(), tool_choice: z.unknown().optional(),
  stream: z.boolean().optional(), stream_options: z.unknown().optional(),
  temperature: z.number().optional(), top_p: z.number().optional(), top_k: z.int().optional(),
  reasoning_effort: z.string().optional(), stop: z.union([z.string(), z.array(z.string())]).optional(),
}).refine(body => imageCount(body.messages) <= 4 && body.messages.every(m => !Array.isArray(m.content)
  || (body.model === visual && m.role === "user" && imageCount([m]) > 0)))
.transform(({ max_completion_tokens, ...body }) => ({
  ...body, max_tokens: max_completion_tokens ?? body.max_tokens ?? 4096, cache_prompt: false,
}));
export const chat = chatWith("muse");
// Only the dedicated Salad server loads the Qwen4 projector.
export const qwenVisionChat = chatWith("qwen4-35b-a3b");
export const operation = z.enum(["chat", "apply-template", "tokenize", "props"]);
export const command = z.discriminatedUnion("type", [
  z.object({ type: z.literal("challenge"), nonce: digest, resume: z.literal(true).optional() }),
  z.object({ type: z.literal("resume"), jobs: z.array(z.object({ id: z.uuid(), received: z.int().nonnegative() })).max(48) }),
  z.object({ type: z.literal("ack"), id: z.uuid() }),
  z.object({ type: z.literal("cancel"), id: z.uuid() }),
  z.object({ type: z.literal("run"), id: z.uuid(), owner: digest, conversation: digest.optional(), model: modelId, op: operation, body: z.unknown() }),
]);
export const event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("register"), signature: z.string(), session: digest.optional() }),
  z.object({ type: z.literal("health"), models: z.array(modelId), conversationCache: z.literal(true).optional(), vision: z.literal(true).optional() }),
  z.object({ type: z.literal("data"), id: z.uuid(), data: z.string() }),
  z.object({ type: z.literal("end"), id: z.uuid(), status: z.int().min(200).max(599) }),
]);
