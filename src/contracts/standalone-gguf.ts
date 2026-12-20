import { z } from "zod";

export const contextMargin = 1024;
export const maxResponseTokens = 32768;
export const profiles = {
  muse: { slots: 12, context: 573440, kv: "q8_0" },
  "qwen4-35b-a3b": { slots: 1, context: 262144, kv: "q4_0" },
} as const;
export const modelId = z.enum(["muse", "qwen4-35b-a3b"]);
export type Model = z.infer<typeof modelId>;
export const digest = z.string().regex(/^[a-f0-9]{64}$/);
const file = z.strictObject({ path: z.string().startsWith("/"), sha256: digest });
export const manifest = z.strictObject({
  muse: z.strictObject({ binary: file, weights: file, draft: file, port: z.int().min(1024).max(65535),
    // Fork-specific DFlash2 options, including the position of the pinned draft.
    dflash2: z.array(z.string()).refine(args => args.includes("{draft}") && args.some(s => /dflash/i.test(s))),
    prefix: z.enum(["", "/inference"]) }),
  "qwen4-35b-a3b": z.strictObject({ binary: file, shards: z.array(file).min(2), port: z.int().min(1024).max(65535) }),
});
export function proof(nonce: string, sha: string) {
  return Buffer.from(JSON.stringify(["mycellios.gguf.v1", nonce, sha]));
}
export const chat = z.strictObject({
  model: modelId, messages: z.array(z.object({
    role: z.enum(["system", "developer", "user", "assistant", "tool"]),
    content: z.string().nullable().optional(),
  }).passthrough()).min(1),
  max_tokens: z.int().min(1).max(maxResponseTokens).optional(), max_completion_tokens: z.int().min(1).max(maxResponseTokens).optional(),
  n: z.literal(1).optional(), cache_prompt: z.literal(false).optional(),
  tools: z.array(z.unknown()).optional(), tool_choice: z.unknown().optional(),
  stream: z.boolean().optional(), stream_options: z.unknown().optional(),
  temperature: z.number().optional(), top_p: z.number().optional(), top_k: z.int().optional(),
  reasoning_effort: z.string().optional(), stop: z.union([z.string(), z.array(z.string())]).optional(),
}).transform(({ max_completion_tokens, ...body }) => ({
  ...body, max_tokens: max_completion_tokens ?? body.max_tokens ?? 4096, cache_prompt: false,
}));
export const operation = z.enum(["chat", "apply-template", "tokenize", "props"]);
export const command = z.discriminatedUnion("type", [
  z.object({ type: z.literal("challenge"), nonce: digest }),
  z.object({ type: z.literal("cancel"), id: z.uuid() }),
  z.object({ type: z.literal("run"), id: z.uuid(), owner: digest, conversation: digest.optional(), model: modelId, op: operation, body: z.unknown() }),
]);
export const event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("register"), signature: z.string() }),
  z.object({ type: z.literal("health"), models: z.array(modelId), conversationCache: z.literal(true).optional() }),
  z.object({ type: z.literal("data"), id: z.uuid(), data: z.string() }),
  z.object({ type: z.literal("end"), id: z.uuid(), status: z.int().min(200).max(599) }),
]);
