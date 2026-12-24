import { embeddingDigestFor } from "../contracts/embedding.js";
import { isSpeechModel } from "../contracts/speech.js";
import type { PublicModel } from "../contracts/public-models.js";
import type { ManagedMedia } from "./managed-media.js";
import type { mycelliosModelCatalog } from "./model-credit-pricing.js";

type Catalog = Awaited<ReturnType<typeof mycelliosModelCatalog>>;
type Media = ReturnType<ManagedMedia["catalog"]>[number] & { requiresFirstFrame?: boolean };

/** Allowlist fields. Never publish upstream inventory, credentials, hosts or worker counts. */
export function publicModels(catalog: Catalog, media: Media[]): PublicModel[] {
  const canLink = (id: string) => /^[a-zA-Z0-9][a-zA-Z0-9._+:/@-]{0,199}$/.test(id);
  const result = new Map<string, PublicModel>();
  for (const row of catalog.data) {
    if (embeddingDigestFor(row.id) || !row.creditEligible || !row.pricing || ("available" in row && !row.available)
      || ("experimental" in row && row.experimental) || /^agent-credit-lab-/i.test(row.id)
      || ("modality" in row && row.processing === "external" && row.modality !== "text")) continue;
    const kind = isSpeechModel(row.id) ? "speech" : row.task ?? "chat";
    if (kind !== "chat" && kind !== "speech" && kind !== "transcription") continue;
    const price = row.pricing;
    const request = "request" in price ? price.request : undefined;
    if (![price.input, price.output, request ?? "0"].every(value => /^(0|[1-9]\d{0,8})(\.\d{1,18})?$/.test(value))) continue;
    const context = "context_length" in row ? row.context_length : undefined;
    result.set(row.id, {
      id: row.id, name: "name" in row ? row.name : row.id,
      source: row.processing === "network" ? "network" : "external", kind,
      launch: canLink(row.id) && kind === "chat" && (context === undefined || context >= 8192)
        && !("supports_tools" in row && row.supports_tools === false) ? "chat" : "api",
      ...(context ? { context } : {}),
      price: { input: price.input, output: price.output, ...(request ? { request } : {}), maximum: price.estimate === "maximum" },
    });
  }
  for (const row of media) {
    const kind = row.modality;
    if (kind !== "image" && kind !== "video" && kind !== "speech" && kind !== "transcription") continue;
    if (!Number.isSafeInteger(row.maximumCreditsMicrounits) || row.maximumCreditsMicrounits < 0) continue;
    result.set(row.id, {
      id: row.id, name: row.name, source: "external", kind, launch: !canLink(row.id) || row.requiresFirstFrame ? "api" : "studio",
      ...(row.durations.length ? { durations: row.durations } : {}),
      price: { maximumMicrounits: row.maximumCreditsMicrounits },
    });
  }
  return [...result.values()];
}

/** Collapse concurrent refreshes, including when no routes are serving. Never reuse a failed read. */
export function cachedPublicModels(read: () => Promise<PublicModel[]>) {
  let current: Promise<PublicModel[]> | undefined;
  let expires = 0;
  return () => {
    if (!current || Date.now() >= expires) {
      expires = Infinity;
      current = read().then(models => {
        expires = Date.now() + 15_000;
        return models;
      }, error => {
        current = undefined;
        throw error;
      });
    }
    return current;
  };
}

// Wait for expired prices before caching the public list. Native prices must
// still be available when a remote catalog stalls or rejects a refresh.
export async function freshPublicCatalog<T>(provider: { ensureFresh(): Promise<void>; catalog(): T[] }): Promise<T[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      provider.ensureFresh().then(() => provider.catalog()),
      new Promise<T[]>(resolve => { timer = setTimeout(() => resolve([]), 3000); }),
    ]);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
