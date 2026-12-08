import type { FastifyInstance } from "fastify";
import { KOKORO_MODEL, ZONOS_MODEL } from "../contracts/speech.js";
import { isTranscriptionModel } from "../contracts/transcription.js";

export function registerSpanishSpeechDiscovery(app: FastifyInstance, qualified: () => Promise<boolean>, priced: (model: typeof ZONOS_MODEL) => Promise<unknown>) {
  app.get("/public/v1/spanish-speech-model", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return { model: await qualified() && await priced(ZONOS_MODEL) ? ZONOS_MODEL : KOKORO_MODEL };
  });
}

export function missingSpeechFunding(model: string, funding: unknown) {
  if (funding === "contribution-credits") return undefined;
  if (isTranscriptionModel(model)) return { code: "transcription_funding_required", message: "Network dictation requires explicit contribution-credit funding." };
  if (model === ZONOS_MODEL) return { code: "speech_funding_required", message: "ZONOS requires explicit contribution-credit funding." };
  return undefined;
}
