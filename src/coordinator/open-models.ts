import { modelSource, type OpenModel, type OpenModels } from "../contracts/open-models.js";

const authors = ["Qwen", "deepseek-ai", "zai-org", "mistralai", "openai", "google",
  "black-forest-labs", "Wan-AI", "Lightricks", "HuggingFaceTB", "nvidia", "stabilityai"];
const variants = /(?:^|[^a-z0-9])(?:base|adapter[s]?|lora|gguf|awq|gptq|mlx|quantized|bitsandbytes|bnb|decoder|bf16|nvfp4|fp[48]|int[248]|nf4|[248]bit|q[2-8]|test|preview-test)(?:$|[^a-z0-9])/i;

function category(task: unknown): OpenModel["category"] | undefined {
  if (task === "text-generation" || task === "image-text-to-text") return "language";
  if (task === "text-to-image" || task === "image-to-image") return "image";
  if (task === "text-to-video" || task === "image-to-video") return "video";
}

async function releases(author: string, signal: AbortSignal): Promise<OpenModel[]> {
  const query = new URLSearchParams({ author, sort: "createdAt", direction: "-1", limit: "40" });
  for (const field of ["gated", "private", "tags", "createdAt", "pipeline_tag", "disabled"]) query.append("expand", field);
  const response = await fetch(`https://huggingface.co/api/models?${query}`, { signal, redirect: "error" });
  if (!response.ok) throw new Error("Catalog unavailable");
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new Error("Invalid catalog");
  const models: OpenModel[] = [];
  for (const row of rows.slice(0, 40)) {
    if (!row || row.private !== false || row.gated !== false || row.disabled) continue;
    const { id, tags, createdAt }: { id: unknown; tags: unknown; createdAt: unknown } = row;
    const group = category(row.pipeline_tag);
    if (!group || typeof id !== "string" || !modelSource.test(id) || !id.startsWith(author + "/") ||
        typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt)) ||
        Date.parse(createdAt) > Date.now() || Date.now() - Date.parse(createdAt) > 365 * 86_400_000 ||
        !Array.isArray(tags) || !tags.every(tag => typeof tag === "string")) continue;
    const licenses = tags.filter(tag => tag.startsWith("license:"));
    const license = licenses[0]?.slice(8);
    if (licenses.length !== 1 || (license !== "apache-2.0" && license !== "mit")) continue;
    if (variants.test(id) || tags.some(tag => /^(?:peft|quantization|base_model:(?:adapter|finetune|quantized):)/i.test(tag)
        || (!tag.includes(":") && variants.test(tag)))) continue;
    models.push({ id, category: group, createdAt: new Date(createdAt).toISOString(), license });
  }
  return models;
}

async function refresh(): Promise<OpenModel[]> {
  const queue = authors.values();
  const signal = AbortSignal.timeout(10_000);
  const models: OpenModel[] = [];
  let failed = false;
  async function worker() {
    for (const author of queue) {
      try { models.push(...await releases(author, signal)); }
      catch { failed = true; }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  if (!models.length || failed) throw new Error("Incomplete catalog");
  const seen = new Set<string>();
  const remaining = { language: 3, image: 3, video: 3 };
  return models.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
    .filter(({ category, id }) => {
      if (!remaining[category] || seen.has(id.toLowerCase())) return false;
      seen.add(id.toLowerCase());
      remaining[category]--;
      return true;
    });
}

let cache: OpenModels = { updatedAt: null, models: [] };
let retryAt = 0;
let pending: Promise<OpenModels> | undefined;

export async function getOpenModels(): Promise<OpenModels> {
  if (Date.now() < retryAt) return cache;
  return pending ??= refresh().then(models => {
    retryAt = Date.now() + 6 * 60 * 60_000;
    return cache = { updatedAt: new Date().toISOString(), models };
  }).catch(() => {
    retryAt = Date.now() + 5 * 60_000;
    return cache;
  }).finally(() => { pending = undefined; });
}
