import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { createOpenAiCompatibleFetch } from "@mycellios/adapters";
import { productBrand } from "@mycellios/contracts";
import { readBoundedJsonResponse } from "@mycellios/core";
import { TRANSCRIPTION_MODEL, MAX_TRANSCRIPTION_RESULT_BYTES, MAX_TRANSCRIPTION_PCM_BYTES,
  TRANSCRIPTION_FRAMED_PCM_MEDIA_TYPE, TRANSCRIPTION_PCM_MEDIA_TYPE, TRANSCRIPTION_PCM_PATH,
  TRANSCRIPTION_PCM_TRAILER_BYTES, transcriptionInputFromFramedPcm, transcriptionInputSchema,
  transcriptionAudio, verifiedTranscriptionEnvelope, type TranscriptionInput } from "../../../../contracts/transcription.js";
import { networkSpeechIdentityIds } from "./network-speech-placement.js";

const unavailable = () => new ORPCError("SERVICE_UNAVAILABLE", { message: "Mycellios network dictation is unavailable. Try again later or choose local dictation.", data: { voiceCode: "NETWORK_VOICE_UNAVAILABLE" } });

export async function renderNetworkTranscription(token: string, input: {
  audio: Uint8Array; language?: string; workerIdentityIds?: readonly string[]; signal?: AbortSignal; pcmUpload?: boolean;
}, transport: typeof fetch = createOpenAiCompatibleFetch()) {
  assertTranscriptionAvailable(input.workerIdentityIds);
  const audio = Buffer.from(input.audio);
  let envelope;
  try {
    envelope = transcriptionInputSchema.parse({ schema: "mycellios-transcription-input/1",
      audio: { format: "wav", sha256: createHash("sha256").update(audio).digest("hex"), data: audio.toString("base64") },
      language: input.language ?? "auto" });
    transcriptionAudio(envelope);
  } catch { throw new ORPCError("BAD_REQUEST", { message: "Use a recording of up to 30 seconds in Spanish or English." }); }
  const signal = AbortSignal.any([AbortSignal.timeout(60_000), ...(input.signal ? [input.signal] : [])]);
  let response: Response;
  try {
    const path = input.pcmUpload ? TRANSCRIPTION_PCM_PATH : "/chat/completions";
    const headers = {
      authorization: `Bearer ${token}`,
      "x-mycellios-funding": "contribution-credits",
      "content-type": input.pcmUpload ? TRANSCRIPTION_PCM_MEDIA_TYPE : "application/json",
      ...(input.pcmUpload ? { "x-transcription-language": envelope.language } : {}),
    };
    response = await transport(`${productBrand.apiBaseUrl}${path}`, {
      method: "POST", redirect: "error", cache: "no-store",
      headers,
      body: input.pcmUpload ? new Uint8Array(audio.subarray(44)) : JSON.stringify({ model: TRANSCRIPTION_MODEL, messages: [{ role: "user", content: JSON.stringify(envelope) }],
        // No placement pin: the coordinator keeps paid dictation on replicas that can settle it (D7).
        max_tokens: 1, deadline_ms: 55_000, stream: false }), signal,
    });
  } catch { throw unavailable(); }
  return readNetworkTranscript(response, envelope, signal);
}

export async function relayNetworkTranscription(token: string, input: {
  body: ReadableStream<Uint8Array>; language?: string; signal: AbortSignal; workerIdentityIds?: readonly string[];
}, transport: typeof fetch = createOpenAiCompatibleFetch()) {
  assertTranscriptionAvailable(input.workerIdentityIds);
  const language = input.language ?? "auto";
  if (!["es", "en", "auto"].includes(language)) {
    throw new ORPCError("BAD_REQUEST", { message: "Use Spanish or English for network dictation." });
  }
  const signal = AbortSignal.any([AbortSignal.timeout(90_000), input.signal]);
  const chunks: Buffer[] = [];
  let size = 0;
  let envelope: TranscriptionInput | undefined;
  let invalid = false;
  const relay = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, output) {
      size += chunk.byteLength;
      if (size > MAX_TRANSCRIPTION_PCM_BYTES + TRANSCRIPTION_PCM_TRAILER_BYTES) {
        invalid = true;
        throw new Error("transcription_upload_too_large");
      }
      chunks.push(Buffer.from(chunk));
      output.enqueue(chunk);
    },
    flush() {
      try {
        envelope = transcriptionInputFromFramedPcm(Buffer.concat(chunks, size), language);
      } catch (error) {
        invalid = true;
        throw error;
      } finally {
        chunks.length = 0;
      }
    },
  });
  let response: Response;
  try {
    response = await transport(`${productBrand.apiBaseUrl}${TRANSCRIPTION_PCM_PATH}`, {
      method: "POST", redirect: "error", cache: "no-store", signal, duplex: "half",
      headers: { authorization: `Bearer ${token}`, "content-type": TRANSCRIPTION_FRAMED_PCM_MEDIA_TYPE,
        "x-mycellios-funding": "contribution-credits", "x-transcription-language": language },
      body: input.body.pipeThrough(relay, { signal }),
    } as RequestInit);
  } catch {
    if (invalid) throw new ORPCError("BAD_REQUEST", { message: "The PCM recording was incomplete or too large." });
    throw unavailable();
  }
  return readNetworkTranscript(response, envelope, signal);
}

function assertTranscriptionAvailable(workerIdentityIds?: readonly string[]) {
  let identities: string[];
  try { identities = networkSpeechIdentityIds(workerIdentityIds?.join(",")); }
  catch { throw unavailable(); }
  if (!identities.length) throw unavailable();
}

async function readNetworkTranscript(response: Response, envelope: TranscriptionInput | undefined, signal: AbortSignal) {
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 402) throw new ORPCError("PAYMENT_REQUIRED", { message: "You do not have enough Mycellios credits for dictation.", data: { voiceCode: "NETWORK_VOICE_CREDITS" } });
    if (response.status === 401 || response.status === 403) throw new ORPCError("FORBIDDEN", { message: "Check your Mycellios connection in Models.", data: { voiceCode: "NETWORK_VOICE_ACCESS_DENIED" } });
    if (response.status === 429) throw new ORPCError("TOO_MANY_REQUESTS", { message: "Mycellios network dictation is busy. Try again later.", data: { voiceCode: "NETWORK_VOICE_BUSY" } });
    throw unavailable();
  }
  try {
    if (!envelope) throw new Error("Incomplete transcription upload");
    const body = await readBoundedJsonResponse<{ choices?: Array<{ finish_reason?: string; message?: { content?: string } }> }>(response, MAX_TRANSCRIPTION_RESULT_BYTES + 4096, signal);
    const choice = body.choices?.[0];
    if (choice?.finish_reason !== "stop" || typeof choice.message?.content !== "string") throw new Error("Incomplete transcript");
    return { text: verifiedTranscriptionEnvelope(choice.message.content, envelope).text };
  } catch { throw new ORPCError("BAD_GATEWAY", { message: "Mycellios returned an invalid transcript." }); }
}
