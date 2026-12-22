/** Advertised by executors that understand sealed per-sequence budgets and stage-only GGUF views. */
export const LLAMA_CPP_STAGE_BUILDS = ["llama.cpp-b12613-win-vulkan-x64", "llama.cpp-b12613-ubuntu-x64"] as const;
export type LlamaCppStageBuild = typeof LLAMA_CPP_STAGE_BUILDS[number];
/** The authority builder must certify the archive the native installer actually verifies. */
export const LLAMA_CPP_ARCHIVE_SHA256: Readonly<Record<LlamaCppStageBuild, string>> = {
  "llama.cpp-b12613-win-vulkan-x64": "56f1fca056efc933a39226fa767328a0082ebd42ec3c4d2e0193a37ac44abdee",
  "llama.cpp-b12613-ubuntu-x64": "1a1af0cb6dc2af9779e10085266de44084288d58a2917e14b64400c436fb124a",
};
