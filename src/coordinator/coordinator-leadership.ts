import type { MeshDatabase } from "../storage/database.js";
import type { AdvisorySessionLock } from "../storage/postgres-driver.js";
import { PostgresDriver } from "../storage/postgres-driver.js";
import { schemaLockKey } from "../storage/coordinator-instances.js";

/**
 * Advisory-lock namespace for coordinator leadership. It differs from the transaction
 * serialization lock (`pg_advisory_xact_lock(1297695564, 1)` in postgres-driver.ts) so
 * holding leadership never blocks ordinary writes. The key is derived from the schema so
 * separate deployments sharing one database elect separate leaders.
 */
export const COORDINATOR_LEADER_LOCK_NAMESPACE = 1297695565;
const DEFAULT_RETRY_MS = 3_000;

export interface LeadershipLogger {
  info(message: string): void;
  warn(message: string): void;
}

type LeadershipListener = (leader: boolean) => void | Promise<void>;

/**
 * Exactly one coordinator process per database runs singleton work (orphan recovery,
 * native replica placement, model activation, Supabase flushes). PostgreSQL elects it with
 * a session-level advisory lock on a dedicated connection; followers retry every few
 * seconds and take over when the leader exits or loses its session. SQLite is one local
 * process and is always the leader.
 */
export class CoordinatorLeadership {
  private leader = false;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private closed = false;
  private readonly listeners: LeadershipListener[] = [];
  private notifications: Promise<void> = Promise.resolve();

  private constructor(
    private readonly lock: AdvisorySessionLock | null,
    private readonly logger: LeadershipLogger,
    private readonly retryMs: number,
  ) {
    if (!lock) this.leader = true;
  }

  static forDatabase(database: MeshDatabase, logger: LeadershipLogger, retryMs = DEFAULT_RETRY_MS): CoordinatorLeadership {
    const raw = database.raw;
    if (!(raw instanceof PostgresDriver)) return new CoordinatorLeadership(null, logger, retryMs);
    return new CoordinatorLeadership(
      raw.sessionAdvisoryLock(COORDINATOR_LEADER_LOCK_NAMESPACE, schemaLockKey(raw.schema)),
      logger,
      retryMs,
    );
  }

  /** For tests and embedders that supply their own lock. */
  static withLock(lock: AdvisorySessionLock | null, logger: LeadershipLogger, retryMs = DEFAULT_RETRY_MS): CoordinatorLeadership {
    return new CoordinatorLeadership(lock, logger, retryMs);
  }

  get isLeader(): boolean { return this.leader && !this.closed; }

  /** Listeners run serially after each transition, never concurrently with each other. */
  onChange(listener: LeadershipListener): void { this.listeners.push(listener); }

  /** One acquisition attempt without notifying listeners; used before the coordinator is built. */
  async acquireAtStartup(): Promise<boolean> {
    if (!this.lock || this.closed) return this.isLeader;
    this.leader = await this.lock.tryAcquire();
    return this.leader;
  }

  /** Starts the follower retry / leader verification loop. */
  start(): void {
    if (this.timer || this.closed || !this.lock) return;
    const run = () => {
      if (this.running) return;
      this.running = this.check().catch((error: unknown) => {
        this.logger.warn(`coordinator_leadership_check_failed:${error instanceof Error ? error.message : String(error)}`);
      }).finally(() => { this.running = null; });
    };
    this.timer = setInterval(run, this.retryMs);
    this.timer.unref?.();
    run();
  }

  /** Resolves after pending transitions and their listeners have finished. */
  async settled(): Promise<void> {
    await this.running;
    await this.notifications;
  }

  private async check(): Promise<void> {
    const lock = this.lock!;
    if (this.closed) return;
    if (this.leader) {
      if (await lock.held()) return;
      this.leader = false;
      await lock.release();
      this.logger.warn("coordinator_leadership_lost");
      this.notify(false);
      return;
    }
    if (!(await lock.tryAcquire())) return;
    if (this.closed) { await lock.release(); return; }
    this.leader = true;
    this.logger.info("coordinator_leadership_acquired");
    this.notify(true);
  }

  private notify(leader: boolean): void {
    this.notifications = this.notifications.then(async () => {
      for (const listener of this.listeners) {
        try { await listener(leader); }
        catch (error) {
          this.logger.warn(`coordinator_leadership_listener_failed:${error instanceof Error ? error.message : String(error)}`);
        }
      }
    });
  }

  /** Releases the lock so a follower can take over promptly. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
    await this.notifications;
    this.leader = false;
    await this.lock?.release();
  }
}

/**
 * Runs `start` while this process leads and `stop` when it stops leading. Used for
 * singleton loops such as native replica placement.
 */
export function whileLeader(
  leadership: CoordinatorLeadership,
  start: () => void | Promise<void>,
  stop: () => void | Promise<void>,
): void {
  let active = false;
  const apply = async (leader: boolean) => {
    if (leader && !active) { active = true; await start(); }
    else if (!leader && active) { active = false; await stop(); }
  };
  leadership.onChange(apply);
  void apply(leadership.isLeader).catch(() => undefined);
}
