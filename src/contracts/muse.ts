import { z } from "zod";
import { magnitudeProfile, wholeModelDeployment } from "./replica-profile.js";

export const MUSE_MODEL = "mycellios-muse-glimmer-1.5-30b";
export const isMuseModel = (id: string) => id === MUSE_MODEL;
export const museProfile = magnitudeProfile.extend({
  model: z.literal(MUSE_MODEL),
  backend: z.literal("cuda"),
  binarySha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type MuseProfile = z.infer<typeof museProfile>;

export function museDeployment(profile: MuseProfile, nodeId: string, buildSourceId: string, activationId: string) {
  return wholeModelDeployment("muse", profile, nodeId, buildSourceId, activationId);
}

// Keep short turns adaptive. A long prefill shares the request's own deadline.
export function musePrefillTimeout(inputTokens: number, remainingMs: number, configured: boolean) {
  if (inputTokens < 1024) return undefined;
  const ceiling = configured ? Math.max(120_000, Math.floor(remainingMs / 2)) : 120_000;
  return Math.min(ceiling, Math.max(1000, remainingMs - 1000));
}
