import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { setTimeout } from "node:timers/promises";
import {
  TRANSCRIPTION_MODEL,
  transcriptionAudio,
  transcriptionInputSchema,
  transcriptionWorkerAdapterSchema,
  verifiedTranscriptionEnvelope,
} from "../src/contracts/transcription.js";

// Run only against an isolated, qualified node with the loopback probe enabled.
const [baseUrl, file] = process.argv.slice(2);
if (!baseUrl || !file) throw new Error("Usage: probe-whisper-stream <loopback URL> <canonical 16 kHz mono PCM WAV>");
const config = transcriptionWorkerAdapterSchema.parse({
  kind: "transcription", model: TRANSCRIPTION_MODEL, baseUrl,
});
const wav = await readFile(file);
const input = transcriptionInputSchema.parse({
  schema: "mycellios-transcription-input/1",
  language: "es",
  audio: { format: "wav", data: wav.toString("base64"), sha256: createHash("sha256").update(wav).digest("hex") },
});
const pcm = transcriptionAudio(input).subarray(44);
const base = new URL(`models/${TRANSCRIPTION_MODEL}/`, config.baseUrl);

async function trial(stream: boolean) {
  const signal = AbortSignal.timeout(45_000);
  let inputEnded = performance.now();
  async function* replay() {
    const start = performance.now();
    for (let offset = 0; offset < pcm.length; offset += 8000) {
      const end = Math.min(offset + 8000, pcm.length);
      await setTimeout(Math.max(0, start + end / 32 - performance.now()), undefined, { signal });
      if (end === pcm.length) inputEnded = performance.now();
      yield pcm.subarray(offset, end);
    }
  }
  const headers: Record<string, string> = stream
    ? { "Content-Type": "application/octet-stream", "X-Transcription-Language": "es" }
    : { "Content-Type": "application/json" };
  const response = await fetch(new URL(stream ? "transcribe-probe" : "transcribe", base), {
    method: "POST", headers, signal, redirect: "error",
    body: stream ? Readable.toWeb(Readable.from(replay())) : JSON.stringify(input),
    duplex: "half",
  } as RequestInit);
  if (!response.ok) throw new Error(`Whisper probe HTTP ${response.status}`);
  const payload: { content: string } = await response.json();
  const transcript = verifiedTranscriptionEnvelope(payload.content, input).text;
  return { afterInputMs: Math.round(performance.now() - inputEnded), transcript };
}

const baseline = await trial(false);
const streaming = await trial(true);
console.log(JSON.stringify({
  batchAfterInputMs: baseline.afterInputMs,
  probeAfterInputMs: streaming.afterInputMs,
  sameTranscript: baseline.transcript === streaming.transcript,
}));
