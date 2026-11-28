import type { FastifyInstance } from "fastify";

export const DEFAULT_COORDINATOR_DRAIN_TIMEOUT_MS = 120_000;
const DRAIN_POLL_MS = 250;
/** Paths that keep answering while draining: Nucleus reads revision and readiness from them. */
const DRAIN_EXEMPT_PATHS = new Set(["/health", "/ready"]);

export interface CoordinatorDrainWork {
  /** Admitted network jobs still running in this process. */
  jobs: number;
  /** HTTP requests and response streams still open, websockets excluded. */
  requests: number;
  /** Worker and browser contributor connections still attached here. */
  workers: number;
  mobileWorkers: number;
}

export interface CoordinatorDrainHooks {
  work(): CoordinatorDrainWork;
  /** Stop admitting jobs and new contributor connections. */
  closeAdmission(): void | Promise<void>;
  /** Ask idle contributors and idle keep-alive sockets to reconnect elsewhere. */
  releaseIdle(): void | Promise<void>;
  /** Ask every remaining contributor to reconnect elsewhere (after work or the cap). */
  releaseAll(): void | Promise<void>;
}

export interface CoordinatorDrainStatus {
  state: "serving" | "draining" | "drained";
  startedAt: number | null;
  finishedAt: number | null;
  /** True when the cap ended the drain with work still in flight. */
  forced: boolean;
  timeoutMs: number;
  work: CoordinatorDrainWork;
}

/**
 * Start-first release handoff: once started, `/ready` answers 503, new HTTP requests
 * (other than `/health` and `/ready`) get 503 with `Connection: close`, no new job or
 * contributor connection is admitted, in-flight work finishes up to `timeoutMs`, and
 * contributors are asked to reconnect (through the ingress, to the new instance).
 * It never cancels a running job itself; the process exits on the normal SIGTERM path.
 */
export class CoordinatorDrain {
  private stateValue: CoordinatorDrainStatus["state"] = "serving";
  private startedAt: number | null = null;
  private finishedAt: number | null = null;
  private forced = false;
  private openRequests = 0;
  private hooks: CoordinatorDrainHooks | null = null;
  private completion: Promise<CoordinatorDrainStatus> | null = null;
  private stopped = false;

  constructor(readonly timeoutMs = DEFAULT_COORDINATOR_DRAIN_TIMEOUT_MS, private readonly now: () => number = Date.now) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 3_600_000) {
      throw new Error("coordinator_drain_timeout_invalid");
    }
  }

  get draining(): boolean { return this.stateValue !== "serving"; }

  /** Registers the admission gate first, before any authentication or route hook. */
  attachHttpGate(app: FastifyInstance): void {
    app.addHook("onRequest", async (request, reply) => {
      const path = request.url.split("?", 1)[0] ?? request.url;
      if (DRAIN_EXEMPT_PATHS.has(path)) return;
      if (this.draining) {
        return reply.code(503).header("retry-after", "1").header("connection", "close").send({
          error: { code: "coordinator_draining", message: "This coordinator is handing over to another instance; retry the request." },
        });
      }
      if (request.headers.upgrade !== undefined) return;
      this.openRequests += 1;
      let finished = false;
      reply.raw.once("close", () => {
        if (finished) return;
        finished = true;
        this.openRequests = Math.max(0, this.openRequests - 1);
      });
    });
  }

  attach(hooks: CoordinatorDrainHooks): void { this.hooks = hooks; }

  status(): CoordinatorDrainStatus {
    return {
      state: this.stateValue,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      forced: this.forced,
      timeoutMs: this.timeoutMs,
      work: this.work(),
    };
  }

  private work(): CoordinatorDrainWork {
    const work = this.hooks?.work() ?? { jobs: 0, requests: 0, workers: 0, mobileWorkers: 0 };
    return { ...work, requests: this.openRequests };
  }

  /** Idempotent; resolves when drained (all work finished, or the cap was reached). */
  start(): Promise<CoordinatorDrainStatus> {
    if (this.completion) return this.completion;
    this.stateValue = "draining";
    this.startedAt = this.now();
    this.completion = this.run();
    return this.completion;
  }

  private async run(): Promise<CoordinatorDrainStatus> {
    const hooks = this.hooks;
    await hooks?.closeAdmission();
    const deadline = this.startedAt! + this.timeoutMs;
    for (;;) {
      if (this.stopped) break;
      await hooks?.releaseIdle();
      const work = this.work();
      if (work.jobs === 0 && work.requests === 0) break;
      if (this.now() >= deadline) { this.forced = true; break; }
      await new Promise((resolve) => setTimeout(resolve, DRAIN_POLL_MS));
    }
    await hooks?.releaseAll();
    this.stateValue = "drained";
    this.finishedAt = this.now();
    return this.status();
  }

  /** Ends a drain loop early during shutdown. */
  stop(): void { this.stopped = true; }
}
