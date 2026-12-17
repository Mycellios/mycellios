import type { FastifyInstance } from "fastify";
import type { CoordinatorConfig } from "../core/config.js";
import { coalesceAsync, type AsyncTaskScope } from "../core/async-task-scope.js";
import type { MeshDatabase } from "../storage/database.js";
import type { MeshStore } from "../storage/store.js";
import type { SupabasePersistence } from "../storage/supabase-sync.js";
import {
  CoordinatorInstanceRegistry,
  coordinatorInstanceIdentity,
  DEFAULT_COORDINATOR_HEARTBEAT_MS,
} from "../storage/coordinator-instances.js";
import { CoordinatorDrain, DEFAULT_COORDINATOR_DRAIN_TIMEOUT_MS } from "./coordinator-drain.js";
import { CoordinatorLeadership } from "./coordinator-leadership.js";
import type { MeshService } from "./mesh-service.js";
import type { MobileComputeHub } from "./mobile-compute-hub.js";
import type { WorkerHub } from "./worker-hub.js";

export interface CoordinatorHandoffParts {
  background: AsyncTaskScope;
  creditWallet: { expireVoiceHolds(): Promise<number> } | null;
  service: MeshService;
  hub: WorkerHub;
  mobileHub: MobileComputeHub;
  persistence: SupabasePersistence | null;
  apiAccess: { reconcileRestartedZeroTokenUsage(): Promise<number> };
  /** The previous leader's restart recovery, run when this process takes over. */
  takeover(): Promise<void>;
}

/**
 * Lets two coordinators share one database during a start-first release: leadership for
 * singleton work, heartbeat-fenced orphan recovery and the drain (see
 * docs/DEVELOPMENT.md "Overlapping coordinators during a release").
 */
export class CoordinatorHandoff {
  instances!: CoordinatorInstanceRegistry;
  leaderAtStartup = false;
  private voiceTimer?: NodeJS.Timeout;
  private timer: NodeJS.Timeout | null = null;

  private constructor(
    private readonly app: FastifyInstance,
    private readonly database: MeshDatabase,
    private readonly config: CoordinatorConfig,
    private readonly revision: string | null,
    private readonly version: string,
    readonly drain: CoordinatorDrain,
    readonly leadership: CoordinatorLeadership,
  ) {}

  /** Call before any route: the drain gate must precede application hooks and routes. */
  static async start(
    app: FastifyInstance,
    database: MeshDatabase,
    config: CoordinatorConfig,
    revision: string | null,
    version: string,
  ): Promise<CoordinatorHandoff> {
    const drain = new CoordinatorDrain(config.coordinatorDrainTimeoutMs ?? DEFAULT_COORDINATOR_DRAIN_TIMEOUT_MS);
    drain.attachHttpGate(app);
    const leadership = CoordinatorLeadership.forDatabase(database, {
      info: (message) => app.log.info(message),
      warn: (message) => app.log.warn(message),
    });
    const handoff = new CoordinatorHandoff(app, database, config, revision, version, drain, leadership);
    // One attempt before any singleton startup work; followers defer it to takeover.
    handoff.leaderAtStartup = await leadership.acquireAtStartup();
    return handoff;
  }

  /** True once the migration owner applied coordinatorInstancesSchemaSql. */
  get fenced(): boolean { return this.instances?.fenced ?? false; }

  /**
   * Leader and serving: the only state that may run singleton loops or rewrite shared
   * state derived from this process's own worker connections.
   */
  singletonActive(): boolean { return this.leadership.isLeader && !this.drain.draining; }

  async register(store: MeshStore): Promise<void> {
    this.instances = new CoordinatorInstanceRegistry(
      store,
      coordinatorInstanceIdentity(this.config.coordinatorInstanceId, this.revision),
      { staleMs: this.config.coordinatorInstanceStaleMs },
    );
    if (await this.instances.initialize()) {
      store.setJobOwner({ instanceId: this.instances.identity.instanceId, bootId: this.instances.identity.bootId });
    }
    this.app.log.info({ bootId: this.instances.identity.bootId, leader: this.leaderAtStartup, overlapSafe: this.fenced },
      "coordinator instance registered");
  }

  /**
   * Fenced startup recovery: only jobs of stopped or silent boots. No other leader exists
   * yet, so unowned rows (admitted before the migration) are orphans as well.
   */
  async recoverAtStartup(): Promise<void> {
    if (this.fenced && this.leaderAtStartup) await this.instances.recoverOrphanedJobs(true);
  }

  attach(parts: CoordinatorHandoffParts): void {
    const recoverVoice = coalesceAsync(async () => {
      if (!parts.creditWallet || !this.singletonActive()) return;
      const count = await parts.creditWallet.expireVoiceHolds();
      if (count) this.app.log.warn({ count }, "Expired voice holds without a final receipt");
    });
    const scheduleVoiceRecovery = () => parts.background.run("voice-hold-recovery", recoverVoice);
    if (parts.creditWallet) {
      scheduleVoiceRecovery();
      this.voiceTimer = setInterval(scheduleVoiceRecovery, 60_000);
      this.voiceTimer.unref();
    }
    const recoverOrphanedWork = async () => {
      if (!this.fenced) return;
      const recovered = await this.instances.recoverOrphanedJobs(false);
      if (recovered.length === 0) return;
      this.app.log.warn({ jobs: recovered.length }, "failed jobs of a stopped coordinator instance");
      await parts.apiAccess.reconcileRestartedZeroTokenUsage();
    };
    this.timer = setInterval(() => parts.background.run("coordinator:instance", async () => {
      await this.instances.heartbeat(this.drain.draining);
      if (this.leadership.isLeader) await recoverOrphanedWork();
    }, "setInterval"), DEFAULT_COORDINATOR_HEARTBEAT_MS);
    this.timer.unref();
    this.leadership.onChange(async (leader) => {
      parts.persistence?.setFlushEnabled(leader);
      if (!leader) return;
      if (parts.creditWallet) scheduleVoiceRecovery();
      await recoverOrphanedWork();
      if (!this.fenced) await parts.apiAccess.reconcileRestartedZeroTokenUsage();
      await parts.takeover();
    });
    this.drain.attach({
      work: () => ({
        jobs: parts.service.activeWork().jobs,
        requests: 0,
        workers: parts.hub.connectedWorkerIds().size,
        mobileWorkers: parts.mobileHub.connectedCount(),
      }),
      closeAdmission: async () => {
        parts.service.closeAdmission();
        parts.hub.beginHandoff();
        parts.mobileHub.beginHandoff();
        this.app.log.warn({ bootId: this.instances.identity.bootId }, "coordinator drain started");
        await this.instances.heartbeat(true).catch(() => undefined);
      },
      releaseIdle: () => {
        parts.hub.releaseForHandoff(parts.service.activeWork().busyWorkerIds);
        parts.mobileHub.releaseForHandoff();
        this.app.server.closeIdleConnections();
      },
      releaseAll: () => {
        parts.hub.releaseForHandoff(new Set(), true);
        parts.mobileHub.releaseForHandoff(true);
        this.app.server.closeIdleConnections();
        this.app.log.warn({ drain: this.drain.status() }, "coordinator drain finished");
      },
    });
    this.app.get("/ready", async (_request, reply) => {
      const { ready, body } = await this.readiness();
      return reply.code(ready ? 200 : 503).header("cache-control", "no-store").send(body);
    });
    // Followers retry the lock every few seconds; the leader keeps verifying its session.
    this.leadership.start();
  }

  /** Public, content-free state for `/health`. */
  summary() {
    return {
      bootId: this.instances?.identity.bootId ?? null,
      leader: this.leadership.isLeader,
      draining: this.drain.draining,
      overlapSafe: this.fenced,
    };
  }

  /** The `/ready` answer: 200 only while serving with a reachable database. */
  readiness = async (): Promise<{ ready: boolean; body: Record<string, unknown> }> => {
    const base = { revision: this.revision, version: this.version, ...this.summary(), drain: this.drain.status() };
    if (this.drain.draining) return { ready: false, body: { status: "draining", ...base } };
    try {
      await this.database.raw.prepare("SELECT 1 AS ready").get();
    } catch {
      return { ready: false, body: { status: "database_unavailable", ...base } };
    }
    return { ready: true, body: { status: "ready", ...base } };
  };

  /**
   * After this boot stopped processing: mark it stopped (its leftover jobs become the next
   * leader's to recover) and release leadership so a follower takes over promptly.
   */
  async close(): Promise<void> {
    this.drain.stop();
    clearInterval(this.voiceTimer);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const failures: unknown[] = [];
    await this.instances?.markStopped().catch((error: unknown) => { failures.push(error); });
    await this.leadership.close().catch((error: unknown) => { failures.push(error); });
    if (failures.length) throw new AggregateError(failures, "Coordinator handoff shutdown reported failures");
  }
}
