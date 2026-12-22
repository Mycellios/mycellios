import { z } from "zod";

const runtimeStreamIdSchema = z.string().min(1).max(256);
export const directGrantSchema = z.object({
  protocol: z.literal("mycellios-direct/1"),
  connectionId: runtimeStreamIdSchema,
  sourceNodeId: runtimeStreamIdSchema,
  destinationNodeId: runtimeStreamIdSchema,
  targetPort: z.number().int().min(1).max(65_535),
  expiresAt: z.number().int().positive(),
  secret: z.string().length(43).regex(/^[A-Za-z0-9_-]+$/),
}).strict();
export const directCandidateSchema = z.object({
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65_535),
  scope: z.enum(["lan", "configured", "public-mapped"]),
}).strict();

const id = runtimeStreamIdSchema;
const offset = z.number().int().nonnegative().safe();
const identity = { streamId: id, connectionId: id, nextId: id };

/** Logical stream id stays stable. Each replacement uses an independent, single-use grant. */
export const directRotationCommand = z.discriminatedUnion("op", [
  z.object({ ...identity, op: z.literal("offer"), grant: directGrantSchema }).strict(),
  z.object({ ...identity, op: z.literal("connect"), grant: directGrantSchema,
    candidates: z.array(directCandidateSchema).min(1).max(8) }).strict(),
  z.object({ ...identity, op: z.literal("pause") }).strict(),
  z.object({ ...identity, op: z.literal("switch"), expectedRx: offset }).strict(),
  z.object({ ...identity, op: z.literal("resume") }).strict(),
  z.object({ ...identity, op: z.literal("cancel") }).strict(),
]);
export type DirectRotationCommand = z.infer<typeof directRotationCommand>;

export const directRotationReport = z.discriminatedUnion("phase", [
  z.object({ ...identity, phase: z.literal("ready") }).strict(),
  z.object({ ...identity, phase: z.literal("connected") }).strict(),
  z.object({ ...identity, phase: z.literal("paused"), bytesTx: offset }).strict(),
  z.object({ ...identity, phase: z.literal("switched") }).strict(),
  z.object({ ...identity, phase: z.literal("declined") }).strict(),
]);
export type DirectRotationReport = z.infer<typeof directRotationReport>;
