import type { TranscriptionModel } from "../contracts/transcription.js";
import { speechCatalogEntry } from "../contracts/speech-catalog.js";
import { SpeechReplicaAdapter } from "./speech-replica.js";

/** Whisper transcription: the catalog's `transcribe` entry on the shared speech adapter. */
export class TranscriptionAdapter extends SpeechReplicaAdapter {
  constructor(options: { baseUrl: string; model: TranscriptionModel; modelDigest: string }) {
    super(speechCatalogEntry(options.model)!, options);
  }
}