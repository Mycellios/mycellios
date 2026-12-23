import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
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
  coding: { field: "frontiercode_v2_0", benchmark: "FrontierCode 2.0", route: "frontiercode-2-0" },
  agentic: { field: "automationbench_aa", benchmark: "AutomationBench-AA", route: "automationbench-aa" },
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

async function readBody(response: Response) {
  if (!response.ok || !response.body) throw new Error();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 2 ** 21) throw new Error();
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}

const webModels = z.array(model.pick({ id: true, slug: true }).extend({
  score: z.number().finite().min(0).max(1),
})).nonempty();

function evaluationRows(html: string, route: string) {
  // Next.js may split a single record across scripts. Decode only JSON text frames.
  const fragments: string[] = [];
  for (const [, frame] of html.matchAll(/<script\b[^>]*>self\.__next_f\.push\((\[1,[^<]*)\)<\/script>/g)) {
    fragments.push(z.tuple([z.literal(1), z.string()]).parse(JSON.parse(frame!))[1]);
  }
  const records = fragments.join("").split("\n");
  const roots = records.filter(line => line.startsWith("0:"));
  const lists = records.filter(line => line.includes('"initialModels":'));
  if (roots.length !== 1 || lists.length !== 1) throw new Error();
  z.object({
    c: z.tuple([z.literal(""), z.literal("en"), z.literal("evaluations"), z.literal(route)]),
  }).parse(JSON.parse(roots[0]!.slice(2)));

  // Validate the complete record, including the sibling list after the scores.
  const record = lists[0]!;
  if (!/^[a-f0-9]+:/.test(record) || record.split('"initialModels":').length !== 2) throw new Error();
  const candidates: unknown[] = [];
  JSON.parse(record.slice(record.indexOf(":") + 1), function (key, value: unknown) {
    if (key === "initialModels") {
      const keys = Object.keys(this);
      if (keys[keys.indexOf(key) + 1] !== "defaultSlugs" || !Array.isArray(this.defaultSlugs)) throw new Error();
      candidates.push(value);
    }
    return value;
  });
  if (candidates.length !== 1) throw new Error();
  const rows = webModels.parse(candidates[0]);
  if (new Set(rows.map(row => row.id)).size !== rows.length ||
      new Set(rows.map(row => row.slug)).size !== rows.length) throw new Error();
  return rows;
}

// The coordinator leader is the sole writer. Reserve synchronously before the first await.
export async function refreshReference(
  directory: string, key: string,
  { get = fetch, now = Date.now(), shutdown, pro, active = () => true }: {
    get?: (url: string, options: RequestInit) => Promise<Response>;
    now?: number;
    shutdown?: AbortSignal;
    pro?: boolean;
    active?: () => boolean;
  } = {},
) {
  if (!key.trim() || shutdown?.aborted) return;
  const endpoint = (pro ?? process.env.ARTIFICIAL_ANALYSIS_PRO?.trim() === "true")
    ? proEndpoint : freeEndpoint;
  const web = endpoint === freeEndpoint && process.env.ARTIFICIAL_ANALYSIS_WEB?.trim() === "true";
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
      const { pagination, data: rows, intelligence_index_version: currentVersion } = pageSchema.parse(JSON.parse(await readBody(response)));
      signal.throwIfAborted();
      if (!active()) return;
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
    const byId = new Map(data.map(row => [row.id, row]));
    if (byId.size !== data.length) throw new Error();
    if (web) {
      for (const { route, field } of Object.values(benchmarkSpecialties)) {
        const response = await get("https://artificialanalysis.ai/evaluations/" + route, {
          credentials: "omit", redirect: "error", signal,
        });
        const rows = evaluationRows(await readBody(response), route);
        signal.throwIfAborted();
        if (!active()) return;
        let matched = false;
        for (const row of rows) {
          const target = byId.get(row.id);
          if (target?.slug !== row.slug) continue;
          target.evaluations[field] = row.score;
          matched = true;
        }
        if (!matched) throw new Error();
      }
    }
    publish(join(directory, "models.json"), { updatedAt: now, version, data });
  } catch {
    throw new Error("Reference sync failed");
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

function readSnapshot(directory: string) {
  return snapshot.parse(JSON.parse(readFileSync(join(directory, "models.json"), "utf8")));
}

function rank({ updatedAt, version, data }: z.infer<typeof snapshot>, field: z.infer<typeof specialty>, allowed?: Set<string>) {
  const metric = field === "coding" || field === "agentic"
    ? benchmarkSpecialties[field]
    : { field: `artificial_analysis_${field}_index` as const, benchmark: undefined };
  const ranking = data.flatMap(({ slug, evaluations }) => {
    const value = evaluations[metric.field];
    return (!allowed || allowed.has(slug)) && value != null ? [{ slug, score: value }] : [];
  }).sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug));
  return { updatedAt, intelligenceIndexVersion: version, specialty: field, ...(metric.benchmark && { benchmark: metric.benchmark }), ranking };
}

export function rankReference(directory: string, name: string, slugs: string[]) {
  const allowed = new Set(z.array(z.string().min(1)).nonempty().parse(slugs));
  return rank(readSnapshot(directory), specialty.parse(name), allowed);
}

const rankedSlugs = z.array(model.shape.slug).nonempty();
const rankingsFile = z.object({
  version: z.literal(1),
  generatedAt: z.number().int().positive(),
  sourceUpdatedAt: z.number().int().positive(),
  rankings: z.object({ coding: rankedSlugs, agentic: rankedSlugs, intelligence: rankedSlugs }).strict(),
}).strict();

function publishRankings(directory: string, path: string) {
  if (!isAbsolute(path) || ["models.json", "attempt.json"].some(file => resolve(directory, file) === resolve(path))) {
    throw new Error("Invalid ranking destination");
  }
  const source = readSnapshot(directory);
  const now = Date.now();
  if (source.updatedAt > now || new Set(source.data.map(row => row.id)).size !== source.data.length ||
      new Set(source.data.map(row => row.slug)).size !== source.data.length) throw new Error("Invalid reference");
  try {
    const previous = rankingsFile.parse(JSON.parse(readFileSync(path, "utf8")));
    if (previous.sourceUpdatedAt > source.updatedAt ||
        (previous.sourceUpdatedAt === source.updatedAt && now - previous.generatedAt < 43_200_000)) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError || error instanceof z.ZodError)) throw error;
  }
  const slugs = (field: "coding" | "agentic" | "intelligence") => rank(source, field).ranking.map(row => row.slug);
  const value = rankingsFile.parse({
    version: 1, generatedAt: now, sourceUpdatedAt: source.updatedAt,
    rankings: { coding: slugs("coding"), agentic: slugs("agentic"), intelligence: slugs("intelligence") },
  });
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  publish(path, value);
}

export function startReferenceSync(options: {
  databasePath: string;
  active: () => boolean;
  run: (task: () => Promise<void>) => void;
  warn: () => void;
}) {
  const key = process.env.ARTIFICIAL_ANALYSIS_API_KEY?.trim();
  const path = process.env.MYCELLIOS_MODEL_RANKINGS_PATH?.trim();
  if ((!key && !path) || options.databasePath === ":memory:") return () => {};
  const directory = join(dirname(options.databasePath), "artificial-analysis");
  const shutdown = new AbortController();
  const active = () => !shutdown.signal.aborted && options.active();
  const sync = () => {
    if (!active()) return;
    options.run(async () => {
      try {
        if (!active()) return;
        if (key) await refreshReference(directory, key, { shutdown: shutdown.signal, active });
        if (path && active()) publishRankings(directory, path);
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
