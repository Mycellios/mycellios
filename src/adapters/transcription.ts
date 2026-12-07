import { speechCatalogEntry } from "../contracts/speech-catalog.js";
import { SpeechReplicaAdapter } from "./speech-replica.js";

/** Pinned transcription models on the shared speech adapter. */
export class TranscriptionAdapter extends SpeechReplicaAdapter {
  constructor(options: { baseUrl: string; model: string; modelDigest: string }) {
    const entry = speechCatalogEntry(options.model);
    if (entry?.task !== "transcribe") throw new Error("transcription_model_mismatch");
    super(entry, options);
  }
}
