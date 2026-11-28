import { createHash, randomBytes } from "node:crypto";
import { hostname } from "node:os";
import type { MeshStore } from "./store.js";

/**
 * Additive PostgreSQL migration that lets two coordinator processes overlap during a
 * start-first release. Each process records a heartbeat under a unique boot id and tags
 * the jobs it admits with it, so orphan recovery can fail only the jobs of a process
 * that stopped or stopped heartbeating. Apply it with the migration owner, together with
 * `coordinatorInstancesAccessSql`; the runtime role never runs DDL. Until both exist the
 * coordinator keeps the single-instance behavior (every non-terminal job is failed at
 * startup) and reports `overlapSafe: false` on `/ready`.
 *
 * On a large `jobs` table the owner may build the partial index separately with
 * `CREATE INDEX CONCURRENTLY` before applying this file; `IF NOT EXISTS` then skips it.
 */
export const coordinatorInstancesSchemaSql = `CREATE TABLE IF NOT EXISTS coordinator_instances (
  boot_id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  revision TEXT,
  started_at BIGINT NOT NULL,
  heartbeat_at BIGINT NOT NULL,
  draining_at BIGINT,
  stopped_at BIGINT
);
CREATE INDEX IF NOT EXISTS coordinator_instances_heartbeat ON coordinator_instances(heartbeat_at);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS owner_instance_id TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS owner_boot_id TEXT;
CREATE INDEX IF NOT EXISTS jobs_nonterminal_owner ON jobs(owner_boot_id)
  WHERE status IN ('queued', 'leasing', 'running', 'streaming');`;

/** Runtime-role privileges for the heartbeat table; jobs keeps its existing table grants. */
export function coordinatorInstancesAccessSql(runtimeRole: string): string {
  if (!/^[a-z_][a-z_0-9]*$/.test(runtimeRole)) throw new Error("Invalid coordinator runtime role");
  return `GRANT SELECT, INSERT, UPDATE, DELETE ON coordinator_instances TO "${runtimeRole}";`;
}

export interface CoordinatorInstanceIdentity {
  /** Stable name of the process slot (container hostname by default); informational only. */
  instanceId: string;
  /** Unique per process start; the fencing key for jobs and heartbeats. */
  bootId: string;
  revision: string | null;
}

export interface CoordinatorInstanceOptions {
  /** A boot whose heartbeat is older than this is treated as gone. */
  staleMs?: number | undefined;
  /** Jobs without an owner (admitted before the migration) are recovered once their deadline is this far past. */
  unownedGraceMs?: number;
  now?: () => number;
}

export const DEFAULT_COORDINATOR_INSTANCE_STALE_MS = 30_000;
export const DEFAULT_COORDINATOR_HEARTBEAT_MS = 5_000;
const DEFAULT_UNOWNED_GRACE_MS = 30_000;
const STOPPED_ROW_RETENTION_MS = 7 * 24 * 60 * 60_000;
const MISSING_SCHEMA_CODES = new Set(["42P01", "42703", "42501"]);
const NONTERMINAL = "('queued', 'leasing', 'running', 'streaming')";
// The database clock is shared by every instance, so liveness never depends on host clocks.
const DATABASE_NOW_MS = "CAST(EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS BIGINT)";

export function coordinatorInstanceIdentity(
  configuredInstanceId: string | undefined,
  revision: string | null,
): CoordinatorInstanceIdentity {
  const instanceId = (configuredInstanceId?.trim() || hostname() || "coordinator").slice(0, 128);
  return { instanceId, bootId: `boot_${randomBytes(16).toString("hex")}`, revision };
}

function missingSchema(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && MISSING_SCHEMA_CODES.has(code);
}

/**
 * Heartbeat and job-ownership fencing for overlapping coordinators. SQLite is a single
 * local process and never enables it.
 */
export class CoordinatorInstanceRegistry {
  private available = false;
  private stopped = false;
  readonly staleMs: number;
  private readonly unownedGraceMs: number;
  private readonly now: () => number;

  constructor(
    private readonly store: MeshStore,
    readonly identity: CoordinatorInstanceIdentity,
    options: CoordinatorInstanceOptions = {},
  ) {
    this.staleMs = options.staleMs ?? DEFAULT_COORDINATOR_INSTANCE_STALE_MS;
    this.unownedGraceMs = options.unownedGraceMs ?? DEFAULT_UNOWNED_GRACE_MS;
    this.now = options.now ?? Date.now;
    if (!Number.isSafeInteger(this.staleMs) || this.staleMs < 5_000) throw new Error("coordinator_instance_stale_ms_invalid");
  }

  /** True when the owner SQL exists, so this boot's jobs are fenced from other instances. */
  get fenced(): boolean { return this.available && !this.stopped; }

  /**
   * Registers this boot when the migration owner applied the schema. A missing table,
   * column or privilege leaves the registry unavailable (single-instance behavior).
   */
  async initialize(): Promise<boolean> {
    if (this.store.database.raw.dialect !== "postgres") return false;
    try {
      const columns = await this.store.database.raw.prepare(
        `SELECT COUNT(*) AS present FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'jobs'
           AND column_name IN ('owner_instance_id', 'owner_boot_id')`,
      ).get();
      if (Number(columns?.present ?? 0) !== 2) return false;
      await this.store.database.raw.prepare(
        `INSERT INTO coordinator_instances(boot_id, instance_id, revision, started_at, heartbeat_at)
         VALUES (?, ?, ?, ${DATABASE_NOW_MS}, ${DATABASE_NOW_MS})`,
      ).run(this.identity.bootId, this.identity.instanceId, this.identity.revision);
      this.available = true;
    } catch (error) {
      if (!missingSchema(error)) throw error;
      this.available = false;
    }
    return this.available;
  }

  async heartbeat(draining: boolean): Promise<void> {
    if (!this.fenced) return;
    await this.store.database.raw.prepare(
      `UPDATE coordinator_instances
       SET heartbeat_at = ${DATABASE_NOW_MS},
           draining_at = CASE WHEN ? = 1 THEN COALESCE(draining_at, ${DATABASE_NOW_MS}) ELSE NULL END
       WHERE boot_id = ? AND stopped_at IS NULL`,
    ).run(draining ? 1 : 0, this.identity.bootId);
  }

  /** After this boot stops processing, its leftover jobs become recoverable immediately. */
  async markStopped(): Promise<void> {
    if (!this.fenced) return;
    this.stopped = true;
    await this.store.database.raw.prepare(
      `UPDATE coordinator_instances SET stopped_at = ${DATABASE_NOW_MS} WHERE boot_id = ?`,
    ).run(this.identity.bootId);
  }

  /**
   * Fails the non-terminal jobs of boots that stopped or stopped heartbeating, never this
   * boot's jobs or a live instance's. Unowned jobs (admitted before the migration) are
   * recovered only past their deadline, or at once when `includeUnowned` says no other
   * coordinator could still own them. Returns the failed job ids.
   */
  async recoverOrphanedJobs(includeUnowned: boolean): Promise<string[]> {
    if (!this.fenced) return [];
    const ids = await this.store.failOrphanedJobs({
      bootId: this.identity.bootId,
      liveOwnerSql: `SELECT boot_id FROM coordinator_instances
        WHERE stopped_at IS NULL AND heartbeat_at >= ${DATABASE_NOW_MS} - ?`,
      liveOwnerValues: [this.staleMs],
      includeUnowned,
      unownedDeadlineBefore: this.now() - this.unownedGraceMs,
    });
    await this.store.database.raw.prepare(
      `DELETE FROM coordinator_instances
       WHERE heartbeat_at < ${DATABASE_NOW_MS} - ?
         AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.owner_boot_id = coordinator_instances.boot_id
           AND j.status IN ${NONTERMINAL})`,
    ).run(STOPPED_ROW_RETENTION_MS);
    return ids;
  }
}

/** A stable non-negative 31-bit advisory lock key for one application schema. */
export function schemaLockKey(schema: string): number {
  return createHash("sha256").update(schema).digest().readUInt32BE(0) & 0x7fffffff;
}
