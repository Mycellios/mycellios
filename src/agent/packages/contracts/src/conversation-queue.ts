import { z } from "zod";

export const queuedPayload = z
  .object({
    text: z.string().max(16000).optional(),
    clientNonce: z.string().min(1).max(200),
    artifactIds: z.array(z.string().min(1).max(256)).max(10).optional(),
    mentions: z
      .array(
        z.union([
          z.string(),
          z.object({ kind: z.enum(["bot", "group", "routine", "connector"]), id: z.string() }),
        ]),
      )
      .max(64)
      .optional(),
    replyToMessageId: z.string().optional(),
    replyQuote: z.string().max(12000).optional(),
  })
  .strict()
  .refine(
    (value) => Boolean(value.text?.trim() || value.artifactIds?.length),
    "Write a message or attach a file.",
  );
export type QueuePayload = z.infer<typeof queuedPayload>;
export const conversationQueueState = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  paused: z.boolean(),
  entries: z
    .array(
      z.object({
        id: z.string(),
        payload: queuedPayload,
        status: z.enum(["pending", "editing", "dispatching", "uncertain"]),
        draft: z.string().max(16000).optional(),
        editor: z.string().optional(),
        createdAt: z.string(),
      }),
    )
    .max(100),
});
export type ConversationQueueState = z.infer<typeof conversationQueueState>;
