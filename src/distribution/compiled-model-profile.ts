import type { DistributedModelProfile } from "./types.js";

export const MODEL_PROFILE_SCHEMA = "gdlp-model-profile/1";

export interface CompiledModelProfile {
  schema: typeof MODEL_PROFILE_SCHEMA;
  source: {
    model: string;
    revision: string | null;
    snapshotCommit: string | null;
    snapshotIdentityUint64Hex: string;
    artifactIdentity: string;
    canonicalSource: string;
    canonicalRevision: string | null;
    format: string;
    gguf?: { tensorManifestId: string; sha256: string; sizeBytes: number };
  };
  inspection: { architecture: string | null; calibrationRequired: boolean };
  compatibility: {
    selectiveSafetensors: boolean;
    requiresAdapter: boolean;
    adapterId: string | null;
    reasons: string[];
  };
  model: DistributedModelProfile;
  [key: string]: unknown;
}
