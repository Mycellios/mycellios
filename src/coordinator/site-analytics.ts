import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { MeshDatabase } from "../storage/database.js";
import { siteAnalyticsSchemaSql } from "../storage/site-analytics-schema.js";
import { edgeCountry } from "./worker-edge-country.js";

/** PostgreSQL codes for a table that is missing or not readable by the runtime role. */
const MISSING_TABLE_CODES = new Set(["42P01", "42501"]);
const PATH_PATTERN = /^\/[A-Za-z0-9\-._~/]{0,199}$/;
const BOT_PATTERN = /bot|crawl|spider|slurp|preview|headless|lighthouse|monitor/i;
export const PRESENCE_INTERVAL_MS = 10 * 60_000; // sampled with the network telemetry
const MAX_REPORT_DAYS = 3660;

export function analyticsDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** Accepts only a clean site path; queries and fragments are dropped before storage. */
export function visitPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const path = value.split(/[?#]/, 1)[0]!.replace(/\/+$/, "") || "/";
  return PATH_PATTERN.test(path) ? path : null;
}

export interface ConnectedWorkerPresence { id: string; country: string | null }

/**
 * Cookie-free page views, daily unique visitors and per-day machine presence, kept without a
 * retention limit. Reports are private to the operator token.
 */
export class SiteAnalytics {
  private ready = false;

  constructor(private readonly database: MeshDatabase, private readonly now: () => number = Date.now) {}

  get available(): boolean { return this.ready; }

  async initialize(): Promise<boolean> {
    if (this.database.raw.dialect === "postgres") {
      try {
        await this.database.raw.prepare("SELECT day FROM network_worker_presence_daily LIMIT 1").all();
        await this.database.raw.prepare("SELECT day FROM site_page_views_daily LIMIT 1").all();
        this.ready = true;
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        if (typeof code !== "string" || !MISSING_TABLE_CODES.has(code)) throw error;
        this.ready = false;
      }
      return this.ready;
    }
    await this.database.raw.exec(siteAnalyticsSchemaSql);
    this.ready = true;
    return true;
  }

  private async salt(day: string): Promise<string> {
    const raw = this.database.raw;
    await raw.prepare("INSERT INTO site_analytics_salts(day, salt) VALUES (?, ?) ON CONFLICT(day) DO NOTHING")
      .run(day, randomBytes(32).toString("hex"));
    // Older salts are deleted so a stored hash can never be linked to an address again.
    const twoDaysAgo = analyticsDay(this.now() - 2 * 86_400_000);
    await raw.prepare("DELETE FROM site_analytics_salts WHERE day < ?").run(twoDaysAgo);
    const row = (await raw.prepare("SELECT salt FROM site_analytics_salts WHERE day = ?").get(day)) as { salt: string } | undefined;
    return row?.salt ?? "";
  }

  async recordVisit(input: { path: string; address: string | null; userAgent: string; country: string | null }): Promise<void> {
    if (!this.ready || BOT_PATTERN.test(input.userAgent)) return;
    const raw = this.database.raw, day = analyticsDay(this.now());
    await raw.prepare(`INSERT INTO site_page_views_daily(day, path, views) VALUES (?, ?, 1)
      ON CONFLICT(day, path) DO UPDATE SET views = site_page_views_daily.views + 1`).run(day, input.path);
    await raw.prepare(`INSERT INTO site_visit_countries_daily(day, country, views) VALUES (?, ?, 1)
      ON CONFLICT(day, country) DO UPDATE SET views = site_visit_countries_daily.views + 1`).run(day, input.country ?? "??");
    if (input.address) {
      const visitor = createHash("sha256").update(`${await this.salt(day)}\n${input.address}\n${input.userAgent}`).digest("hex").slice(0, 32);
      await raw.prepare("INSERT INTO site_visitors_daily(day, visitor) VALUES (?, ?) ON CONFLICT(day, visitor) DO NOTHING").run(day, visitor);
    }
  }

  async recordPresence(workers: ConnectedWorkerPresence[]): Promise<void> {
    if (!this.ready) return;
    const now = this.now(), day = analyticsDay(now);
    for (const worker of workers) {
      await this.database.raw.prepare(`INSERT INTO network_worker_presence_daily(day, worker_id, country, first_seen, last_seen, samples)
        VALUES (?, ?, ?, ?, ?, 1)
        ON CONFLICT(day, worker_id) DO UPDATE SET last_seen = excluded.last_seen,
          samples = network_worker_presence_daily.samples + 1,
          country = COALESCE(excluded.country, network_worker_presence_daily.country)`)
        .run(day, worker.id, worker.country, now, now);
    }
  }

  async report(days: number) {
    if (!this.ready) return { available: false as const };
    const raw = this.database.raw, since = analyticsDay(this.now() - (Math.min(Math.max(days, 1), MAX_REPORT_DAYS) - 1) * 86_400_000);
    const rows = async <T>(sql: string) => (await raw.prepare(sql).all(since)) as T[];
    const visits = await rows<{ day: string; views: number }>("SELECT day, SUM(views) AS views FROM site_page_views_daily WHERE day >= ? GROUP BY day ORDER BY day");
    const visitors = await rows<{ day: string; visitors: number }>("SELECT day, COUNT(*) AS visitors FROM site_visitors_daily WHERE day >= ? GROUP BY day ORDER BY day");
    const pages = await rows<{ path: string; views: number }>("SELECT path, SUM(views) AS views FROM site_page_views_daily WHERE day >= ? GROUP BY path ORDER BY views DESC LIMIT 50");
    const countries = await rows<{ country: string; views: number }>("SELECT country, SUM(views) AS views FROM site_visit_countries_daily WHERE day >= ? GROUP BY country ORDER BY views DESC LIMIT 50");
    const machines = await rows<{ day: string; machines: number; samples: number }>("SELECT day, COUNT(*) AS machines, SUM(samples) AS samples FROM network_worker_presence_daily WHERE day >= ? GROUP BY day ORDER BY day");
    const machineCountries = await rows<{ country: string | null; machines: number }>("SELECT country, COUNT(DISTINCT worker_id) AS machines FROM network_worker_presence_daily WHERE day >= ? GROUP BY country ORDER BY machines DESC");
    const distinct = (await raw.prepare("SELECT COUNT(DISTINCT worker_id) AS machines FROM network_worker_presence_daily WHERE day >= ?").get(since)) as { machines: number } | undefined;
    const visitorDays = new Map(visitors.map((row) => [row.day, Number(row.visitors)]));
    return {
      available: true as const,
      since,
      visits: visits.map((row) => ({ day: row.day, views: Number(row.views), visitors: visitorDays.get(row.day) ?? 0 })),
      pages: pages.map((row) => ({ path: row.path, views: Number(row.views) })),
      countries: countries.map((row) => ({ country: row.country, views: Number(row.views) })),
      machines: {
        distinct: Number(distinct?.machines ?? 0),
        daily: machines.map((row) => ({ day: row.day, machines: Number(row.machines), connectedHours: Math.round(Number(row.samples) * PRESENCE_INTERVAL_MS / 36_000) / 100 })),
        countries: machineCountries.map((row) => ({ country: row.country ?? "??", machines: Number(row.machines) })),
      },
    };
  }
}

function tokenMatches(value: unknown, expected: string | undefined): boolean {
  if (typeof value !== "string" || !expected) return false;
  const a = Buffer.from(value), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Public cookie-free visit beacon and the operator-only report. */
export function registerSiteAnalyticsRoutes(app: FastifyInstance, options: {
  analytics: SiteAnalytics;
  adminToken: string | undefined;
  clientAddress: (request: FastifyRequest) => string | null;
}): void {
  app.post("/public/v1/visit", async (request, reply) => {
    const path = visitPath((request.body as { path?: unknown } | null)?.path);
    if (!path) return reply.code(400).send({ error: { code: "invalid_path" } });
    try {
      await options.analytics.recordVisit({
        path,
        address: options.clientAddress(request),
        userAgent: String(request.headers["user-agent"] ?? "").slice(0, 300),
        country: edgeCountry(request.headers["cf-ipcountry"]),
      });
    } catch (error) {
      request.log.warn({ code: "site_visit_unrecorded", error: error instanceof Error ? error.message : String(error) }, "site visit not recorded");
    }
    return reply.code(204).send();
  });
  app.get("/internal/v1/analytics", async (request, reply) => {
    if (!tokenMatches(request.headers["x-mycellios-admin-token"], options.adminToken)) {
      return reply.code(404).send({ error: { code: "not_found" } });
    }
    const days = Number((request.query as { days?: unknown }).days ?? 30);
    return options.analytics.report(Number.isFinite(days) ? Math.floor(days) : 30);
  });
}
