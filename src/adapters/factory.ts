import { TranscriptionAdapter } from "./transcription.js";
import { SpeechReplicaAdapter } from "./speech-replica.js";
import { speechCatalogEntry } from "../contracts/speech-catalog.js";
import { DecisionAdapter, decisionRuntimeToken } from "./decision.js";
import { EmbeddingAdapter } from "./embedding.js";
import { MemoryEmbeddingAdapter } from "./memory-embedding.js";
import { MEMORY_EMBEDDING_MODEL } from "../contracts/memory-embedding.js";
import type { WorkerConfig } from "../contracts/schemas.js";
import type { InferenceAdapter } from "./base.js";
import { MycelliosNativeControlAdapter } from "./mycellios-native-control.js";
import { MycelliosPipelineAdapter } from "./mycellios-pipeline.js";
import { MockAdapter } from "./mock.js";

export function createAdapter(config: WorkerConfig): InferenceAdapter {
  switch (config.adapter.kind) {
    case "decision":
      return new DecisionAdapter({ ...config.adapter, modelDigest: config.deployment.modelDigest!, activationId: config.deployment.activationId!, runtimeToken: decisionRuntimeToken() });
    case "embedding":
      if (config.adapter.model === MEMORY_EMBEDDING_MODEL) {
        return new MemoryEmbeddingAdapter({ ...config.adapter, modelDigest: config.deployment.modelDigest!, activationId: config.deployment.activationId!, execution: config.deployment.execution });
      }
      return new EmbeddingAdapter({ ...config.adapter, modelDigest: config.deployment.modelDigest!, activationId: config.deployment.activationId! });
    case "transcription":
      return new TranscriptionAdapter({ ...config.adapter, modelDigest: config.deployment.modelDigest! });
    case "kokoro":
      return new SpeechReplicaAdapter(speechCatalogEntry(config.adapter.model)!, { ...config.adapter, modelDigest: config.deployment.modelDigest! });
    case "mycellios-native":
      return new MycelliosNativeControlAdapter();
    case "mycellios-pipeline":
      return new MycelliosPipelineAdapter({
        baseUrl: config.adapter.baseUrl,
        model: config.adapter.model,
        modelDigest: config.deployment.modelDigest!,
        activationId: config.deployment.activationId!,
      });
    case "mock":
      if (process.env.NODE_ENV === "production") {
        throw new Error("mock_adapter_is_not_available_in_production");
      }
      return new MockAdapter(config.adapter);
  }
}
