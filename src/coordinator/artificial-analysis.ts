import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

const freeEndpoint = "https://artificialanalysis.ai/api/v2/language/models/free";
const proEndpoint = "https://artificialanalysis.ai/api/v2/language/models";
export const referenceSpecialties = [
  "intelligence", "finance_and_accounting", "strategy_and_ops", "legal",
  "healthcare_and_medical", "engineering", "economics", "coding", "agentic",
] as const;
const specialty = z.enum(referenceSpecialties);
const score = z.number().finite().nullable();
const benchmarkScore = z.number().min(0).max(1).nullable().optional();
const model = z.object({
  id: z.string().min(1).max(256),
  slug: z.string().min(1).max(256),
  evaluations: z.object({
    artificial_analysis_intelligence_index: score,
    artificial_analysis_finance_and_accounting_index: score,
    artificial_analysis_strategy_and_ops_index: score,
    artificial_analysis_legal_index: score,
    artificial_analysis_healthcare_and_medical_index: score,
    artificial_analysis_engineering_index: score,
    artificial_analysis_economics_index: score,
    frontiercode_v2_0: benchmarkScore,
    automationbench_aa: benchmarkScore,
  }),
});
const benchmarkSpecialties = {
  coding: { field: "frontiercode_v2_0", benchmark: "FrontierCode 2.0" },
  agentic: { field: "automationbench_aa", benchmark: "AutomationBench-AA" },
} as const;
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
  { get = fetch, now = Date.now(), shutdown, pro }: {
    get?: (url: string, options: RequestInit) => Promise<Response>;
    now?: number;
    shutdown?: AbortSignal;
    pro?: boolean;
  } = {},
) {
  if (!key.trim() || shutdown?.aborted) return;
  const endpoint = (pro ?? process.env.ARTIFICIAL_ANALYSIS_PRO?.trim() === "true")
    ? proEndpoint : freeEndpoint;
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
  const signal = shutdown ? AbortSignal.any([shutdown, controller.signal]) : controller.signal;
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    const data: z.infer<typeof model>[] = [];
    let version: number | undefined;
    let pages = 1;
    let size = 0;
    for (let n = 1; n <= pages; n++) {
      const response = await get(n === 1 ? endpoint : endpoint + "?page=" + n, {
        headers: { "x-api-key": key }, redirect: "error", signal,
      });
      const { pagination, data: rows, intelligence_index_version: currentVersion } = await readPage(response);
      signal.throwIfAborted();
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
  const metric = field === "coding" || field === "agentic"
    ? benchmarkSpecialties[field]
    : { field: `artificial_analysis_${field}_index` as const, benchmark: undefined };
  const ranking = data.flatMap(({ slug, evaluations }) => {
    const value = evaluations[metric.field];
    return allowed.has(slug) && value != null ? [{ slug, score: value }] : [];
  }).sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug));
  return { updatedAt, intelligenceIndexVersion: version, specialty: field, ...(metric.benchmark && { benchmark: metric.benchmark }), ranking };
}

export function startReferenceSync(options: {
  databasePath: string;
  active: () => boolean;
  run: (task: () => Promise<void>) => void;
  warn: () => void;
}) {
  const key = process.env.ARTIFICIAL_ANALYSIS_API_KEY?.trim();
  if (!key || options.databasePath === ":memory:") return () => {};
  const directory = join(dirname(options.databasePath), "artificial-analysis");
  const shutdown = new AbortController();
  const sync = () => {
    if (!options.active()) return;
    options.run(async () => {
      try {
        await refreshReference(directory, key, { shutdown: shutdown.signal });
      } catch {
        if (!shutdown.signal.aborted) options.warn();
      }
    });
  };
  sync();
  const timer = setInterval(sync, 300_000).unref();
  return () => {
    clearInterval(timer);
    shutdown.abort();
  };
}
