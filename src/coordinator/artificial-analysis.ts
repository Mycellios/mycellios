import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const endpoint = "https://artificialanalysis.ai/api/v2/language/models/free";
const specialty = z.enum(["intelligence", "coding", "agentic"]);
const score = z.number().finite().nullable();
const model = z.object({
  id: z.string().min(1).max(256),
  slug: z.string().min(1).max(256),
  evaluations: z.object({
    artificial_analysis_intelligence_index: score,
    artificial_analysis_coding_index: score,
    artificial_analysis_agentic_index: score,
  }),
});
const models = z.array(model).nonempty();
const pageSchema = z.object({
  intelligence_index_version: z.number().positive().optional(),
  data: models,
  pagination: z.object({
    page: z.number().int().positive(),
    page_size: z.number().int().positive().max(500),
    total_pages: z.number().int().positive().max(20),
    has_more: z.boolean(),
  }),
});
const snapshot = z.object({ updatedAt: z.number().int(), version: z.number().positive().optional(), data: models });

function publish(path: string, value: unknown) {
  const temporary = path + "." + randomUUID();
  try {
    writeFileSync(temporary, JSON.stringify(value), { flag: "wx", mode: 0o600, flush: true });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

async function readPage(response: Response) {
  if (!response.ok || !response.body) throw new Error();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 2 ** 21) throw new Error();
    chunks.push(chunk);
  }
  return pageSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

// The coordinator leader is the sole writer. Reserve synchronously before the first await.
export async function refreshReference(
  directory: string, key: string,
  get: (url: string, options: RequestInit) => Promise<Response> = fetch,
  now = Date.now(),
) {
  if (!key.trim()) return;
  const marker = join(directory, "attempt.json");
  try {
    const previous = z.number().int().parse(JSON.parse(readFileSync(marker, "utf8")));
    if (now - previous < 86_400_000) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  publish(marker, now);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    const data: z.infer<typeof model>[] = [];
    let version: number | undefined;
    let pages = 1;
    let size = 0;
    for (let n = 1; n <= pages; n++) {
      const response = await get(n === 1 ? endpoint : endpoint + "?page=" + n, {
        headers: { "x-api-key": key }, redirect: "error", signal: controller.signal,
      });
      const { pagination, data: rows, intelligence_index_version: currentVersion } = await readPage(response);
      if (n === 1) {
        version = currentVersion;
        pages = pagination.total_pages;
        size = pagination.page_size;
      }
      if (version !== currentVersion || pagination.page !== n || pagination.total_pages !== pages || pagination.page_size !== size ||
          pagination.has_more !== (n < pages) || rows.length > size || (n < pages && rows.length !== size)) {
        throw new Error();
      }
      data.push(...rows);
    }
    if (new Set(data.map(row => row.id)).size !== data.length) throw new Error();
    publish(join(directory, "models.json"), { updatedAt: now, version, data });
  } catch {
    throw new Error("Reference sync failed");
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

export function rankReference(directory: string, name: string, slugs: string[]) {
  const field = specialty.parse(name);
  const allowed = new Set(z.array(z.string().min(1)).nonempty().parse(slugs));
  const { updatedAt, version, data } = snapshot.parse(JSON.parse(readFileSync(join(directory, "models.json"), "utf8")));
  const ranking = data.flatMap(({ slug, evaluations }) => {
    const value = evaluations[`artificial_analysis_${field}_index`];
    return allowed.has(slug) && value !== null ? [{ slug, score: value }] : [];
  }).sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug));
  return { updatedAt, intelligenceIndexVersion: version, specialty: field, ranking };
}
