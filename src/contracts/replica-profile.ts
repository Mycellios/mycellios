import { z } from "zod";
import { sha256CanonicalEvidence } from "../core/json.js";
import type { ModelDeployment } from "./types.js";

export const isMagnitudeModel = (id: string) => id.startsWith("mycellios-magnitude-");
const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
export const magnitudeProfile = z.object({
  model: z.string().regex(/^mycellios-magnitude-[a-z0-9][a-z0-9._-]{0,106}$/),
  modelDigest: digest,
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  backend: z.enum(["cpu", "cuda"]),
  deviceName: z.string().trim().min(1).max(256),
  precision: z.string().regex(/^[a-z0-9_]{1,32}$/),
  layers: z.int().positive().max(4096),
  contextLimit: z.int().min(128).max(1_048_576),
  memoryMiB: z.int().positive().max(1_048_576),
}).strict();
export type MagnitudeProfile = z.infer<typeof magnitudeProfile>;

export function wholeModelDeployment(adapter: "magnitude" | "muse", profile: MagnitudeProfile, nodeId: string, buildSourceId: string,
  activationId: string): ModelDeployment {
  const { backend, deviceName, precision, model, modelDigest, contextLimit } = profile;
  const deviceType = backend === "cpu" ? "cpu" as const : "gpu" as const;
  const device = { backend, deviceName, precision, deviceType, fallback: false };
  return {
    deploymentId: sha256CanonicalEvidence({ profile, nodeId, buildSourceId, activationId }),
    model, modelDigest, activationId, contextLimit, mode: "replica", adapter,
    peakVramMb: profile.memoryMiB, maxConcurrency: 1, freeSlots: 1, dataLocality: "local",
    verificationState: "pending", throughputSource: "default", tokensPerSecond: 1, ttftMs: 60_000,
    execution: { ...device, stages: [{ ...device, nodeId, stageIndex: 0, layerStart: 0, layerEnd: profile.layers }] },
  };
}

export function magnitudeDeployment(profile: MagnitudeProfile, nodeId: string, buildSourceId: string, activationId: string) {
  return wholeModelDeployment("magnitude", profile, nodeId, buildSourceId, activationId);
}
