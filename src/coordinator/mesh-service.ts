import { isMuseModel, musePrefillTimeout } from "../contracts/muse.js";
import { isWholeAdapter, verifiedReplica } from "../contracts/whole-model-replica.js";
import { isTranscriptionModel, isTranscriptionDeployment, parseTranscriptionRequest, verifiedTranscriptionEnvelope } from "../contracts/transcription.js";
import { isSpeechDeployment } from "../contracts/speech.js";
import { DECISION_DEADLINE_MS, DECISION_MODEL, isDecisionDeployment, parseDecisionRequest, verifiedDecisionEnvelope } from "../contracts/decision.js";
import { EMBEDDING_MODEL, isEmbeddingDeployment, parseEmbeddingRequest, verifiedEmbeddingEnvelope } from "../contracts/embedding.js";
import { estimatedMemoryEmbeddingTokens, isMemoryEmbeddingDeployment, MEMORY_EMBEDDING_MODEL, MEMORY_EMBEDDING_PIECE_OVERHEAD_MS, memoryEmbeddingPriorTokensPerSecond, parseMemoryEmbeddingRequest, verifiedMemoryEmbeddingEnvelope } from "../contracts/memory-embedding.js";
import { MemoryEmbeddingSplitRun, type MemoryEmbeddingSplitHost, type SplitReplica } from "./memory-embedding-split.js";
import { ownerScopedWorkerIds, requiresOwnerScopedPlacement } from "./memory-embedding-owner-scope.js";
import { replicaOutputByteLimit, validateSpeechCompletion } from "./speech-completion.js";
import { EventEmitter } from "node:events";
import type {
  ChatCompletionRequest,
  CompletionResult,
  ExecutionRouteDecisionRecord,
  JobPayload,
  NetworkExecutionTrace,
  ScheduledRoute,
  TokenEvent,
  WorkerEnvelope,
} from "../contracts/types.js";
import { AsyncQueue } from "../core/async-queue.js";
import { newId } from "../core/ids.js";
import { modelRequestTimeout } from "../core/model-request-deadline.js";
import { estimateInputTokens, inputHashForRequest } from "../core/request.js";
import { sha256CanonicalEvidence } from "../core/json.js";
import { Scheduler } from "../scheduler/scheduler.js";
import { predictedServiceMs } from "../scheduler/measured-service-rates.js";
import type { MeshStore, StoredJob } from "../storage/store.js";
import type { WorkerHub } from "./worker-hub.js";
import { WorkerRequestView } from "./worker-request-view.js";
import { LeaseRejectionMonitor, type LeaseRejectionAnomaly } from "./lease-rejection-monitor.js";
import { DispersionGroups, workerDispersionKeys } from "./dispersion-groups.js";
import { sealLeaseRequest } from "../transport/sealed-lease.js";
import type { RuntimeTransportSnapshot } from "./worker-hub.js";
import {
  buildNetworkExecutionTrace,
  networkTraceBoundaryKeys,
} from "../telemetry/network-execution-trace.js";

export type JobStreamEvent =
  | { type: "accepted"; jobId: string; sessionId: string; route: ScheduledRoute }
  | {
      type: "progress";
      phase: "waiting_first_token" | "recovering";
      message: string;
      attempt: number;
      workerId?: string;
      nodeId?: string;
      recoveryMode?: "prompt-replay" | "deterministic-prefix-replay";
    }
  | { type: "token"; token: TokenEvent }
  /** `pieces`: the validated piece results of a split memory embedding request. */
  | { type: "completed"; result: CompletionResult; pieces?: CompletionResult[] }
  | { type: "failed"; code: string; message: string };

export interface JobHandle {
  jobId: string;
  sessionId: string;
  events: AsyncIterable<JobStreamEvent>;
}

interface RuntimeJob {
  request: ChatCompletionRequest;
  /** Contribution-funded: only routes whose execution settlement can verify. */
  requireSettlementEvidence: boolean;
  /** Contribution-funded memory embeddings: settlement verifies GPU stages only. */
  requireGpuStages: boolean;
  /** Owner-scoped model: only nodes actively owned by this account may serve it. */
  ownerAccountId: string | null;
  route: ScheduledRoute;
  routePlan: ScheduledRoute[];
  routeDecision: ExecutionRouteDecisionRecord;
  routeIndex: number;
  promptCheckpoint: PromptCheckpoint;
  queue: AsyncQueue<JobStreamEvent>;
  output: string;
  outputTokens: string[];
  outputBytes: number;
  nextTokenIndex: number;
  replayPrefix: { tokens: string[]; nextIndex: number } | null;
  recoveryMode: "none" | "prompt-replay" | "deterministic-prefix-replay";
  replayedTokenEvents: number;
  timeout: NodeJS.Timeout;
  leaseTimer: NodeJS.Timeout | null;
  firstTokenTimer: NodeJS.Timeout | null;
  attempt: number;
  attemptStartedAt: number;
  attemptTransportStart: RuntimeTransportSnapshot[];
  attemptBoundaryKeys: Set<string>;
}

interface TransportUsageInterval {
  jobId: string;
  startedAt: number;
  endedAt: number;
  boundaryKeys: Set<string>;
}

interface PromptCheckpoint {
  request: ChatCompletionRequest;
  requestHash: string;
  inputTokens: number;
}

const PRETOKEN_DEGRADATION_CODES = new Set([
  "adapter_error",
  "first_token_timeout",
  "pipeline_stage_disconnected",
  "worker_disconnected",
  "worker_unreachable",
  "lease_accept_timeout",
]);

export interface MeshServiceOptions {
  firstTokenTimeoutMs?: number;
  modelRequestTimeoutsMs?: Readonly<Record<string, number>> | undefined;
  /** Hold workers that reject an anomalous share of offers after reading them. */
  leaseRejectionHold?: boolean | undefined;
  /**
   * Single-instance restart recovery: fail every non-terminal job at construction.
   * Overlapping PostgreSQL coordinators disable it and use fenced recovery instead
   * (CoordinatorInstanceRegistry), which never touches a live instance's jobs.
   */
  recoverOrphanedJobsOnStart?: boolean | undefined;
}

interface MeshServiceEvents {
  degraded: [{ jobId: string; model: string; code: string; workerId: string | null }];
  healthy: [{ jobId: string; model: string; workerId: string | null }];
  /** Every admitted request, served or not; drives native replica placement. `ownerAccountId` is set for owner-scoped models. */
  demand: [{ model: string; served: boolean; ownerAccountId?: string | null }];
  /** A worker rejected an anomalous share of offers it had already read. */
  lease_rejection_anomaly: [LeaseRejectionAnomaly];
}

export class MeshService extends EventEmitter<MeshServiceEvents> {
  private eventTail: Promise<void> = Promise.resolve();
  private readonly eventErrors: unknown[] = [];

  private enqueueEvent(action: () => Promise<void>): Promise<void> {
    this.eventTail = this.eventTail.then(action).catch(error => {
      this.eventErrors.push(error);
      console.error("mycellios_runtime_event_failed", error);
    });
    return this.eventTail;
  }

  async drainEvents(): Promise<void> {
    // Include events enqueued while the previous event was finishing.
    let tail: Promise<void>;
    do { tail = this.eventTail; await tail; } while (tail !== this.eventTail);
    if (this.eventErrors.length) throw this.eventErrors.shift();
  }

  private readonly runtimes = new Map<string, RuntimeJob>();
  private readonly splitRuns = new Map<string, MemoryEmbeddingSplitRun>();
  private readonly activeSessions = new Map<string, string>();
  // Nodes see a per-worker session pseudonym, never the client's session id.
  private readonly workerRequestView = new WorkerRequestView();
  private readonly leaseRejections: LeaseRejectionMonitor;
  // Pieces of one recording never reach the same node, owner or network.
  private readonly dispersion = new DispersionGroups();
  private readonly recentTransportUsage: TransportUsageInterval[] = [];

  private admissionClosed = false;

  static async create(store: MeshStore, scheduler: Scheduler, hub: WorkerHub, requestTimeoutMs: number, options: MeshServiceOptions = {}): Promise<MeshService> {
    const service = new MeshService(store, scheduler, hub, requestTimeoutMs, options);
    if (options.recoverOrphanedJobsOnStart !== false) await service.recoverOrphanedJobs();
    return service;
  }

  /** Release handoff: refuse new requests; admitted jobs keep running to completion. */
  closeAdmission(): void { this.admissionClosed = true; }

  /** Jobs still running in this process and the workers they occupy. */
  activeWork(): { jobs: number; busyWorkerIds: Set<string> } {
    const busyWorkerIds = new Set<string>();
    for (const runtime of this.runtimes.values()) {
      for (const stage of runtime.route.stages) busyWorkerIds.add(stage.workerId);
    }
    return { jobs: Math.max(this.runtimes.size, this.activeSessions.size) + this.splitRuns.size, busyWorkerIds };
  }

  private constructor(
    readonly store: MeshStore,
    readonly scheduler: Scheduler,
    readonly hub: WorkerHub,
    private readonly requestTimeoutMs: number,
    private readonly options: MeshServiceOptions = {},
  ) {
    super();
    this.leaseRejections = new LeaseRejectionMonitor({ enforce: options.leaseRejectionHold === true });
    if (typeof hub.subscribeWorkerEvents === "function") {
      hub.subscribeWorkerEvents({
        envelope: envelope => this.enqueueEvent(() => this.handleWorkerEnvelope(envelope)),
        disconnect: workerId => this.enqueueEvent(() => this.handleWorkerDisconnect(workerId)),
      });
    } else {
      // Lightweight test hubs expose EventEmitter without production transport.
      hub.on("envelope", envelope => { void this.enqueueEvent(() => this.handleWorkerEnvelope(envelope)); });
      hub.on("disconnect", workerId => { void this.enqueueEvent(() => this.handleWorkerDisconnect(workerId)); });
    }
  }

  async submit(
    request: ChatCompletionRequest,
    requestedSessionId?: string,
    idempotencyKey?: string,
    operatorReleaseRevision?: string,
    submitOptions: {
      requireSettlementEvidence?: boolean;
      /** Non-streaming API requests may spread memory embeddings across idle replicas. */
      splitMemoryEmbedding?: boolean;
      /** Internal: one piece of a split request, pinned to these workers. */
      memoryEmbeddingPiece?: { workerIds: ReadonlySet<string> };
      /** Authenticated caller account; owner-scoped models run only on its own nodes. */
      ownerAccountId?: string | null;
    } = {},
  ): Promise<JobHandle> {
    if (isMuseModel(request.model) && (!submitOptions.requireSettlementEvidence || !submitOptions.ownerAccountId)) {
      throw new MeshServiceError("contribution_funding_required", "Muse requires account Credits.", 402);
    }
    if (operatorReleaseRevision && !/^[a-f0-9]{40}$/.test(operatorReleaseRevision)) throw new Error("Invalid operator release revision");
    if (this.admissionClosed) {
      throw new MeshServiceError("coordinator_draining", "This coordinator is handing over to another instance; retry the request.", 503);
    }
    const sessionId = requestedSessionId ?? request.session_id ?? newId("ses");
    const activeJobId = this.activeSessions.get(sessionId);
    if (activeJobId) {
      throw new MeshServiceError(
        "session_busy",
        `Session already has an active request: ${activeJobId}`,
        409,
      );
    }
    const stableRequest = cloneRequest(request);
    // The internal qualification probe is the only identity-pinned request; it carries a fixed public canary.
    const qualificationProbe = stableRequest.privacy?.boundary === "pinned-edges" && (stableRequest.privacy.pinned_identity_ids?.length ?? 0) > 0;
    // Private memory text runs only on the caller's own nodes (memory-embedding-owner-scope.ts).
    const ownerAccountId = requiresOwnerScopedPlacement(stableRequest.model) && !qualificationProbe ? submitOptions.ownerAccountId ?? null : null;
    if (requiresOwnerScopedPlacement(stableRequest.model) && !qualificationProbe && !ownerAccountId) {
      throw new MeshServiceError("memory_embedding_owner_required", "Memory embeddings run only on nodes owned by the requesting account", 403);
    }
    const jobId = newId("job");
    // Reserve synchronously before the first database wait.
    this.activeSessions.set(sessionId, jobId);
    try {
    const idempotencyRequestHash = idempotencyKey ? inputHashForRequest(stableRequest) : null;
    if (idempotencyKey) {
      const existing = (await this.store.getIdempotentJob(idempotencyKey));
      if (existing) {
        const code = existing.requestHash === idempotencyRequestHash
          ? "idempotency_replayed"
          : "idempotency_key_reused";
        throw new MeshServiceError(
          code,
          `Idempotency key is already bound to job ${existing.jobId}`,
          409,
        );
      }
    }
    const queue = new AsyncQueue<JobStreamEvent>();
    // Atomic long-context embeddings have their own bounded execution budget.
    // Preserve the caller's shorter deadline and all other models' timeouts.
    const deadlineCeiling = stableRequest.model === DECISION_MODEL ? DECISION_DEADLINE_MS : (stableRequest.model === EMBEDDING_MODEL || stableRequest.model === MEMORY_EMBEDDING_MODEL) ? 300_000 : modelRequestTimeout(stableRequest.model, this.options.modelRequestTimeoutsMs, this.requestTimeoutMs);
    const deadlineMs = Math.min(request.deadline_ms ?? deadlineCeiling, deadlineCeiling);
    const deadlineAt = Date.now() + deadlineMs;
    (await this.store.database.transaction(async () => {
      // Only the authenticated native qualification path supplies this permit.
      // PostgreSQL clears it at this transaction's end; public requests cannot set it.
      if (operatorReleaseRevision && this.store.database.raw.dialect === "postgres") {
        await this.store.database.raw.prepare("SELECT set_config('mycellios.release_admission_revision', ?, true)").get(operatorReleaseRevision);
      }
      (await this.store.createJob({
        id: jobId,
        sessionId,
        model: stableRequest.model,
        workloadClass: stableRequest.workload_class ?? "interactive",
        deadlineAt,
      }));
      if (idempotencyKey) {
        (await this.store.bindIdempotencyKey(idempotencyKey, idempotencyRequestHash!, jobId));
      }
    }));

    const pinnedPiece = submitOptions.memoryEmbeddingPiece?.workerIds;
    const eligible = await this.eligibleWorkerIds(ownerAccountId);
    const connected = pinnedPiece ? new Set([...eligible].filter((workerId) => pinnedPiece.has(workerId))) : eligible;
    // Memory vectors are only taken from replicas with fresh native
    // qualification. The qualification probe itself is the one internal,
    // identity-pinned request that may reach a replica before that evidence.
    const requireQualifiedReplica = stableRequest.model === MEMORY_EMBEDDING_MODEL && !qualificationProbe;
    const requireSettlementEvidence = submitOptions.requireSettlementEvidence === true || requireQualifiedReplica;
    const requireGpuStages = submitOptions.requireSettlementEvidence === true && stableRequest.model === MEMORY_EMBEDDING_MODEL;
    if (submitOptions.splitMemoryEmbedding === true && requireQualifiedReplica && !requireGpuStages && !operatorReleaseRevision
      && !stableRequest.stream && !stableRequest.dispersion && !pinnedPiece) {
      const split = await MemoryEmbeddingSplitRun.start(this.splitHost(ownerAccountId), { jobId, sessionId, request: stableRequest, deadlineAt },
        (event) => { queue.push(event); if (event.type !== "accepted") queue.close(); }, async (run) => {
          this.splitRuns.set(jobId, run);
          (await this.store.setJobStatus(jobId, "running"));
        });
      if (split) {
        this.emit("demand", { model: stableRequest.model, served: true, ownerAccountId });
        return { jobId, sessionId, events: queue };
      }
    }
    const planRoute = async (allowed: ReadonlySet<string>, settle = requireSettlementEvidence) => {
      const options = routeOptionsForRequest(stableRequest, allowed, settle, settle && requireGpuStages);
      const plan = (await this.scheduler.selectRoutePlan(stableRequest, sessionId, {
        ...options,
        allowPipeline: false,
        maxStandbyRoutes: isTranscriptionModel(stableRequest.model) ? 0 : 2,
      }));
      return { options, plan };
    };
    const group = stableRequest.dispersion?.group;
    const { options: routeOptions, plan: routePlan } = group
      ? await this.dispersion.exclusive(group, async () => {
        const allowed = await this.dispersionAllowedWorkers(group, jobId, connected);
        const planned = await planRoute(allowed);
        if (planned.plan) {
          for (const stage of planned.plan.primary.stages) {
            this.dispersion.reserve(group, jobId, await this.dispersionKeys(stage.workerId));
          }
        } else if (allowed.size < connected.size && (await planRoute(connected)).plan) {
          (await this.store.setJobStatus(jobId, "failed", "dispersion_exhausted"));
          throw new MeshServiceError("dispersion_exhausted",
            "Every node able to serve this piece already received another piece of the same recording", 503);
        }
        return planned;
      })
      : await planRoute(connected);
    if (!routePlan && requireQualifiedReplica && submitOptions.requireSettlementEvidence !== true && (await planRoute(connected, false)).plan) {
      // Unqualified replicas still count as demand, so they stay loaded until qualified.
      if (!pinnedPiece) this.emit("demand", { model: stableRequest.model, served: false, ownerAccountId });
      (await this.store.setJobStatus(jobId, "failed", "native_qualification_unavailable"));
      throw new MeshServiceError("native_qualification_unavailable",
        "A replica is connected but has no current native qualification for this model", 503);
    }
    if (!routePlan && requireSettlementEvidence && (await planRoute(connected, false)).plan) {
      // A replica exists but none can settle a paid request (its native
      // qualification lapsed). Refuse before running it: running would only
      // end in the same 502 after spending the node's time.
      (await this.store.setJobStatus(jobId, "failed", "settlement_evidence_unavailable"));
      throw new MeshServiceError("settlement_evidence_unavailable",
        "No replica that can settle contribution-funded work is available right now", 502);
    }
    if (!pinnedPiece) this.emit("demand", { model: stableRequest.model, served: routePlan !== null, ownerAccountId });
    if (!routePlan) {
      (await this.store.setJobStatus(jobId, "failed", "no_capacity"));
      const decision = (await this.scheduler.selectExecutionRouteDecision(stableRequest, sessionId, {
        ...routeOptions,
        allowPipeline: false,
      }));
      const privacyFailure = privacyFailureFor(decision.reasons);
      if (privacyFailure) {
        (await this.store.setJobStatus(jobId, "failed", privacyFailure.code));
        throw new MeshServiceError(privacyFailure.code, privacyFailure.message, 503);
      }
      throw new MeshServiceError(
        "no_capacity",
        `No healthy replica is currently available for ${stableRequest.model}`,
        503,
      );
    }
    const route = routePlan.primary;

    const timeout = setTimeout(
      () => this.enqueueEvent(async () => (await this.failRuntime(jobId, "deadline_exceeded", "The distributed request timed out"))),
      deadlineMs,
    );
    const attemptStartedAt = Date.now();
    const runtime: RuntimeJob = {
      request: stableRequest,
      requireSettlementEvidence,
      requireGpuStages,
      ownerAccountId,
      route,
      routePlan: [routePlan.primary, ...routePlan.standbys],
      routeDecision: structuredClone(routePlan.decision),
      routeIndex: 0,
      promptCheckpoint: createPromptCheckpoint(stableRequest),
      queue,
      output: "",
      outputTokens: [],
      outputBytes: 0,
      nextTokenIndex: 0,
      replayPrefix: null,
      recoveryMode: "none",
      replayedTokenEvents: 0,
      timeout,
      leaseTimer: null,
      firstTokenTimer: null,
      attempt: 1,
      attemptStartedAt,
      attemptTransportStart: this.captureRuntimeTransportSnapshot(),
      attemptBoundaryKeys: networkTraceBoundaryKeys(
        route,
        (await this.store.listWorkers()),
      ),
    };
    this.runtimes.set(jobId, runtime);
    this.activeSessions.set(sessionId, jobId);
    queue.push({ type: "accepted", jobId, sessionId, route });
    (await this.dispatch(jobId, runtime));

    return { jobId, sessionId, events: queue };
    } finally {
      if (!this.runtimes.has(jobId) && !this.splitRuns.has(jobId) && this.activeSessions.get(sessionId) === jobId) {
        this.activeSessions.delete(sessionId);
      }
    }
  }

  /**
   * Cancels an orphaned request only when a reconnect repeats the exact same
   * immutable prompt in the same session. A genuinely different concurrent
   * message keeps the normal session_busy protection.
   */
  async cancelMatchingActiveSession(
    request: ChatCompletionRequest,
    requestedSessionId?: string,
  ): Promise<string | null> {
    const sessionId = requestedSessionId ?? request.session_id;
    if (!sessionId) return null;
    const activeJobId = this.activeSessions.get(sessionId);
    if (!activeJobId) return null;
    const runtime = this.runtimes.get(activeJobId);
    if (!runtime) return null;
    if (inputHashForRequest(cloneRequest(request)) !== runtime.promptCheckpoint.requestHash) {
      return null;
    }
    return (await this.cancel(activeJobId)) ? activeJobId : null;
  }

  async hasCapacity(request: ChatCompletionRequest, requestedSessionId?: string, ownerAccountId?: string | null): Promise<boolean> {
    const sessionId = requestedSessionId ?? request.session_id ?? newId("capacity");
    const scope = requiresOwnerScopedPlacement(request.model) ? ownerAccountId ?? null : null;
    // An admission hint only: without the caller's account, submit() decides and refuses it.
    if (requiresOwnerScopedPlacement(request.model) && !scope) return true;
    return (await this.scheduler.selectRoutePlan(cloneRequest(request), sessionId, {
      ...routeOptionsForRequest(request, await this.eligibleWorkerIds(scope)),
      allowPipeline: false,
      maxStandbyRoutes: isTranscriptionModel(request.model) ? 0 : 2,
    })) !== null;
  }

  async cancel(jobId: string): Promise<boolean> {
    const split = this.splitRuns.get(jobId);
    if (split) {
      await split.cancel();
      return true;
    }
    const job = (await this.store.getJob(jobId));
    if (!job) return false;
    const runtime = this.runtimes.get(jobId);
    if (!runtime) return false;
    if (job.workerId) this.hub.send(job.workerId, "task.cancel", { jobId });
    (await this.store.setJobStatus(jobId, "cancelled", "cancelled_by_client"));
    // The nodes keep what they have read of a stopped chat, so its next message should go to them.
    // It is only a preference: the request ends also without it.
    if (runtime.nextTokenIndex > 0) await this.store.saveSession(job.sessionId, job.model, runtime.route).catch(() => undefined);
    runtime.queue.push({ type: "failed", code: "cancelled", message: "Request cancelled" });
    (await this.finishRuntime(jobId));
    return true;
  }

  /** Split memory embedding runs use ordinary, worker-pinned jobs for their pieces, on the caller's own nodes. */
  private splitHost(ownerAccountId: string | null): MemoryEmbeddingSplitHost { return {
    idleReplicas: async (request, excludeWorkerIds) => {
      const excluded = new Set(excludeWorkerIds);
      const options = { ...routeOptionsForRequest(request, await this.eligibleWorkerIds(ownerAccountId), true), allowPipeline: false };
      const replicas: SplitReplica[] = [];
      for (let inspected = 0; inspected < 256; inspected++) {
        const route = await this.scheduler.selectRoute(request, "memory-embedding-split", { ...options, excludeWorkerIds: excluded });
        const stage = route?.stages.length === 1 ? route.stages[0] : undefined;
        if (!route || !stage) break;
        excluded.add(stage.workerId);
        const deployment = (await this.store.getWorker(stage.workerId))?.capabilities.deployments.find((d) => d.deploymentId === stage.deploymentId);
        const prior = deployment && isMemoryEmbeddingDeployment(deployment) ? memoryEmbeddingPriorTokensPerSecond(deployment.execution) : null;
        if (prior === null) continue;
        replicas.push({ route, workerId: stage.workerId, deploymentId: stage.deploymentId,
          tokensPerSecond: this.scheduler.serviceRates.throughputTokensPerSecond(stage.workerId, stage.deploymentId) ?? prior });
      }
      return replicas;
    },
    submitPiece: async (request, workerId) => await this.submit(request, newId("ses"), undefined, undefined,
      { memoryEmbeddingPiece: { workerIds: new Set([workerId]) }, ownerAccountId }),
    cancel: async (jobId) => await this.cancel(jobId),
    completeParent: async (jobId, metrics) => { await this.store.completeJob(jobId, metrics); },
    failParent: async (jobId, status, code) => { await this.store.setJobStatus(jobId, status, code); },
    finished: (jobId, sessionId) => {
      this.splitRuns.delete(jobId);
      if (this.activeSessions.get(sessionId) === jobId) this.activeSessions.delete(sessionId);
    },
  }; }

  /** Connected workers that are not held back for rejecting offers they read. */
  private offerableWorkerIds(): ReadonlySet<string> {
    return this.leaseRejections.offerable(this.hub.connectedWorkerIds());
  }

  /** Offerable workers, narrowed to the caller's own nodes for an owner-scoped request. */
  private async eligibleWorkerIds(ownerAccountId: string | null): Promise<ReadonlySet<string>> {
    const offerable = this.offerableWorkerIds();
    return ownerAccountId === null ? offerable : await ownerScopedWorkerIds(this.store, offerable, ownerAccountId);
  }

  private async dispersionKeys(workerId: string): Promise<string[]> {
    const worker = await this.store.getWorker(workerId);
    if (!worker) return [`worker:${workerId}`];
    const ownership = worker.identityKind === "device" && worker.identityId
      ? await this.store.database.getNodeOwnership("device", worker.identityId)
      : null;
    return workerDispersionKeys(worker, {
      ownerAccountId: ownership?.status === "active" ? ownership.accountId : null,
      networkAddress: this.hub.workerNetworkAddress?.(workerId) ?? null,
    });
  }

  /** Connected workers that share nothing with the pieces already placed. */
  private async dispersionAllowedWorkers(group: string, jobId: string, connected: ReadonlySet<string>): Promise<ReadonlySet<string>> {
    const allowed = new Set<string>();
    for (const workerId of connected) {
      if (!this.dispersion.conflicts(group, jobId, await this.dispersionKeys(workerId))) allowed.add(workerId);
    }
    return allowed;
  }

  private async dispatch(jobId: string, runtime: RuntimeJob, promote = false): Promise<void> {
    if (
      inputHashForRequest(runtime.promptCheckpoint.request) !==
      runtime.promptCheckpoint.requestHash
    ) {
      (await this.failRuntime(
        jobId,
        "prompt_checkpoint_corrupt",
        "The immutable prompt checkpoint failed its integrity check",
      ));
      return;
    }
    const stage = runtime.route.stages[0];
    if (!stage) {
      (await this.failRuntime(jobId, "empty_route", "Scheduler produced an empty route"));
      return;
    }
    // Planning is not an admission grant. Recheck the immutable request and
    // exact route against current owner/capacity/evidence before offering work.
    const queued = await this.store.getJob(jobId);
    if (!queued || queued.deadlineAt <= Date.now()) {
      await this.failRuntime(jobId, "deadline_exceeded", "The request expired before dispatch");
      return;
    }
    if (!(await this.scheduler.isRouteCurrentlyEligible(runtime.request, queued.sessionId, runtime.route, {
      ...routeOptionsForRequest(runtime.request, await this.eligibleWorkerIds(runtime.ownerAccountId), runtime.requireSettlementEvidence, runtime.requireGpuStages), allowPipeline: false,
    }))) {
      await this.retryOrFail(jobId, "route_no_longer_eligible", "The planned route is no longer eligible");
      return;
    }
    const leaseId = newId("lea");
    const deadlineAt = promote
      ? await this.store.promoteJobRoute(jobId, runtime.route, leaseId)
      : await this.store.setJobRoute(jobId, runtime.route, leaseId);
    if (deadlineAt === null) return;
    const plain: JobPayload = {
      jobId,
      leaseId,
      modelDigest: stage.modelDigest,
      deadlineAt,
      request: this.workerRequestView.build(runtime.promptCheckpoint.request, stage.workerId),
    };
    const group = runtime.request.dispersion?.group;
    if (group) {
      // A standby may have received another piece since it was planned.
      const keys = await this.dispersionKeys(stage.workerId);
      if (this.dispersion.conflicts(group, jobId, keys)) {
        await this.retryOrFail(jobId, "dispersion_conflict", "The planned node already received another piece of this recording");
        return;
      }
      this.dispersion.reserve(group, jobId, keys);
    }
    // A worker that announced a sealing key receives only ciphertext
    // (specs/node-owner-privacy, D4); older workers keep the plaintext offer.
    const sealingKey = this.hub.workerSealingKey?.(stage.workerId) ?? null;
    const { request: offeredRequest, ...binding } = plain;
    const payload = sealingKey
      ? { ...binding, sealed: sealLeaseRequest(offeredRequest, sealingKey, binding) }
      : plain;
    if (!this.hub.send(stage.workerId, "lease.offer", payload)) {
      (await this.retryOrFail(jobId, "worker_unreachable"));
      return;
    }
    this.leaseRejections.offered(stage.workerId);
    if (runtime.leaseTimer) clearTimeout(runtime.leaseTimer);
    runtime.leaseTimer = setTimeout(() => this.enqueueEvent(async () => (await this.retryOrFail(jobId, "lease_accept_timeout"))), 3_000);
  }

  private async handleWorkerEnvelope(envelope: WorkerEnvelope): Promise<void> {
    switch (envelope.type) {
      case "lease.accept":
        (await this.onLeaseAccepted(envelope));
        break;
      case "lease.reject":
        (await this.onLeaseRejected(envelope));
        break;
      case "task.token":
        (await this.onToken(envelope));
        break;
      case "task.complete":
        (await this.onComplete(envelope));
        break;
      case "task.fail":
        (await this.onFailure(envelope));
        break;
    }
  }

  private async onLeaseAccepted(envelope: WorkerEnvelope): Promise<void> {
    const payload = envelope.payload as { jobId: string; leaseId: string };
    const job = (await this.validJobEnvelope(envelope.workerId, payload.jobId, payload.leaseId));
    if (job) {
      const runtime = this.runtimes.get(job.id);
      if (runtime?.leaseTimer) clearTimeout(runtime.leaseTimer);
      if (runtime) runtime.leaseTimer = null;
      (await this.store.setJobStatus(job.id, "running"));
      if (runtime) {
        if (runtime.firstTokenTimer) clearTimeout(runtime.firstTokenTimer);
        const firstTokenTimeoutMs = await this.firstTokenTimeoutFor(job.deadlineAt, runtime);
        runtime.queue.push({
          type: "progress",
          phase: "waiting_first_token",
          message: "Route accepted. Waiting for the first model token.",
          attempt: runtime.attempt,
          workerId: envelope.workerId,
        });
        runtime.firstTokenTimer = setTimeout(() => this.enqueueEvent(async () => {
          const active = this.runtimes.get(job.id);
          if (!active || (active.nextTokenIndex > 0 && !active.replayPrefix)) return;
          (await this.retryOrFail(
            job.id,
            "first_token_timeout",
            `The selected route produced no first token within ${firstTokenTimeoutMs} ms`,
          ));
        }), firstTokenTimeoutMs);
      }
    }
  }

  private async onLeaseRejected(envelope: WorkerEnvelope): Promise<void> {
    const payload = envelope.payload as { jobId: string; leaseId: string; reason?: string };
    const job = await this.validJobEnvelope(envelope.workerId, payload.jobId, payload.leaseId);
    if (!job) return;
    const anomaly = this.leaseRejections.rejected(envelope.workerId, payload.reason ?? "lease_rejected", job.deadlineAt <= Date.now());
    if (anomaly) this.emit("lease_rejection_anomaly", anomaly);
    (await this.retryOrFail(payload.jobId, payload.reason ?? "lease_rejected"));
  }

  private async onToken(envelope: WorkerEnvelope): Promise<void> {
    const payload = envelope.payload as {
      jobId: string;
      leaseId: string;
      index: number;
      text: string;
    };
    const job = (await this.validJobEnvelope(envelope.workerId, payload.jobId, payload.leaseId));
    const runtime = this.runtimes.get(payload.jobId);
    if (!job || !runtime) return;
    if (runtime.leaseTimer) clearTimeout(runtime.leaseTimer);
    runtime.leaseTimer = null;
    if (runtime.firstTokenTimer) clearTimeout(runtime.firstTokenTimer);
    runtime.firstTokenTimer = null;
    if (runtime.replayPrefix) {
      const expected = runtime.replayPrefix.tokens[runtime.replayPrefix.nextIndex];
      if (payload.index !== runtime.replayPrefix.nextIndex || payload.text !== expected) {
        (await this.failRuntime(
          payload.jobId,
          "replay_prefix_mismatch",
          "The exact-revision standby diverged while replaying the committed output prefix",
        ));
        return;
      }
      runtime.replayPrefix.nextIndex += 1;
      if (runtime.replayPrefix.nextIndex === runtime.replayPrefix.tokens.length) {
        runtime.replayPrefix = null;
      }
      return;
    }
    const chunkBytes = Buffer.byteLength(payload.text, "utf8");
    const deployment = (await this.store.getWorker(envelope.workerId))?.capabilities.deployments.find((d) => d.deploymentId === job.deploymentId);
    const maxOutputBytes = replicaOutputByteLimit(deployment, runtime.request.max_tokens);
    if (
      payload.index !== runtime.nextTokenIndex ||
      typeof payload.text !== "string" ||
      chunkBytes > 65_536 ||
      runtime.outputBytes + chunkBytes > maxOutputBytes
    ) {
      (await this.failRuntime(payload.jobId, "invalid_stream", "Worker sent an invalid token sequence"));
      return;
    }
    runtime.nextTokenIndex += 1;
    runtime.output += payload.text;
    runtime.outputTokens.push(payload.text);
    runtime.outputBytes += chunkBytes;
    if (runtime.nextTokenIndex === 1) (await this.store.setJobStatus(payload.jobId, "streaming"));
    runtime.queue.push({ type: "token", token: { index: payload.index, text: payload.text } });
  }

  private async onComplete(envelope: WorkerEnvelope): Promise<void> {
    const result = envelope.payload as CompletionResult;
    const job = (await this.validJobEnvelope(
      envelope.workerId,
      result.jobId,
      result.leaseId,
    ));
    const runtime = this.runtimes.get(result.jobId);
    if (!job || !runtime) return;
    if (runtime.replayPrefix) {
      (await this.failRuntime(
        job.id,
        "replay_prefix_incomplete",
        "The exact-revision standby completed before reproducing the committed output prefix",
      ));
      return;
    }
    const validation = (await this.validateCompletion(job, runtime, result));
    if (!validation.ok) {
      (await this.failRuntime(job.id, "invalid_completion", validation.reason));
      return;
    }
    const observedUntil = Date.now();
    await this.recordServiceObservation(runtime, result.metrics.outputTokens, observedUntil);
    const endTransports = this.captureRuntimeTransportSnapshot();
    const contendedBoundaryKeys = this.contendedBoundaryKeys(
      job.id,
      runtime.attemptStartedAt,
      observedUntil,
      runtime.attemptBoundaryKeys,
    );
    const networkTrace = (await this.buildCompletionNetworkTrace(
      job.id,
      runtime,
      observedUntil,
      endTransports,
      contendedBoundaryKeys,
    ));
    (await this.store.database.transaction(async () => {
      (await this.store.completeJob(job.id, result.metrics));
      (await this.store.saveSession(job.sessionId, job.model, runtime.route));
    }));
    runtime.queue.push({
      type: "completed",
      result: { ...result, text: runtime.output, networkTrace, recovery: {
        mode: runtime.recoveryMode,
        attempts: runtime.attempt,
        replayedTokenEvents: runtime.replayedTokenEvents,
      }, privacy: executionPrivacyTrace(runtime.request) },
    });
    this.emit("healthy", {
      jobId: job.id,
      model: job.model,
      workerId: job.workerId,
    });
    (await this.finishRuntime(job.id));
  }

  /**
   * Compares the attempt's real duration with what the node's own claims
   * predicted, so overstated claims stop winning offers. The node's output
   * token count is capped by the bytes the coordinator actually received, so
   * claiming more output cannot make it look faster.
   */
  private async recordServiceObservation(runtime: RuntimeJob, reportedOutputTokens: number, observedUntil: number): Promise<void> {
    const stage = runtime.route.stages.length === 1 ? runtime.route.stages[0] : undefined;
    if (!stage) return;
    const deployment = (await this.store.getWorker(stage.workerId))?.capabilities.deployments
      .find((candidate) => candidate.deploymentId === stage.deploymentId);
    if (!deployment) return;
    if (isMemoryEmbeddingDeployment(deployment)) {
      // Coordinator-measured input speed sizes the next split pieces.
      const tokens = parseMemoryEmbeddingRequest(runtime.request).input.reduce((sum, text) => sum + estimatedMemoryEmbeddingTokens(text), 0);
      this.scheduler.serviceRates.recordThroughput({ workerId: stage.workerId, deploymentId: stage.deploymentId, tokens,
        observedMs: observedUntil - runtime.attemptStartedAt, overheadMs: MEMORY_EMBEDDING_PIECE_OVERHEAD_MS });
    }
    const receivedBytes = Buffer.byteLength(runtime.output, "utf8");
    const outputTokens = Math.max(1, Math.min(reportedOutputTokens, Math.ceil(receivedBytes / 2), runtime.request.max_tokens ?? 256));
    this.scheduler.serviceRates.record({
      workerId: stage.workerId,
      deploymentId: stage.deploymentId,
      observedMs: observedUntil - runtime.attemptStartedAt,
      predictedMs: predictedServiceMs(deployment, outputTokens, !isDecisionDeployment(deployment)),
    });
  }

  private async onFailure(envelope: WorkerEnvelope): Promise<void> {
    const payload = envelope.payload as {
      jobId: string;
      leaseId: string;
      code?: string;
      message?: string;
    };
    if (!(await this.validJobEnvelope(envelope.workerId, payload.jobId, payload.leaseId))) return;
    const runtime = this.runtimes.get(payload.jobId);
    (await this.retryOrFail(payload.jobId, payload.code ?? "worker_failed", payload.message));
  }

  private async handleWorkerDisconnect(workerId: string): Promise<void> {
    const handledJobs = new Set<string>();
    for (const job of (await this.store.listActiveJobsForWorker(workerId))) {
      handledJobs.add(job.id);
      const runtime = this.runtimes.get(job.id);
      if (runtime) (await this.retryOrFail(job.id, "worker_disconnected", "Worker disconnected after streaming began"));
    }
    const disconnectedWorker = (await this.store.getWorker(workerId));
    const disconnectedNodeId = disconnectedWorker?.capabilities.distributedExecutor?.nodeId;
    if (!disconnectedNodeId) return;
    for (const [jobId, runtime] of this.runtimes) {
      if (handledJobs.has(jobId)) continue;
      const job = (await this.store.getJob(jobId));
      if (!job?.workerId || !job.deploymentId) continue;
      const routeWorker = (await this.store.getWorker(job.workerId));
      const deployment = routeWorker?.capabilities.deployments.find(
        (candidate) => candidate.deploymentId === job.deploymentId,
      );
      const affectedStage = deployment?.execution?.stages?.find(
        (stage) => stage.nodeId === disconnectedNodeId,
      );
      if (!affectedStage) continue;
      const message = `${affectedStage.deviceName} (${disconnectedNodeId}) disconnected from the distributed pipeline`;
      runtime.queue.push({
        type: "progress",
        phase: "recovering",
        message,
        attempt: runtime.attempt,
        workerId,
        nodeId: disconnectedNodeId,
      });
      (await this.retryOrFail(jobId, "pipeline_stage_disconnected", message));
    }
  }

  private async retryOrFail(jobId: string, reason: string, failureMessage?: string): Promise<void> {
    const job = (await this.store.getJob(jobId));
    const runtime = this.runtimes.get(jobId);
    if (!job || !runtime) return;
    if (runtime.leaseTimer) clearTimeout(runtime.leaseTimer);
    runtime.leaseTimer = null;
    if (runtime.firstTokenTimer) clearTimeout(runtime.firstTokenTimer);
    runtime.firstTokenTimer = null;
    const replayingCommittedPrefix = runtime.nextTokenIndex > 0;
    if (replayingCommittedPrefix && !Number.isSafeInteger(runtime.request.seed)) {
      (await this.failRuntime(
        jobId,
        reason,
        "Streaming already began and exact replay requires an explicit deterministic seed",
      ));
      return;
    }
    const previousWorkerId = job.workerId;
    if (previousWorkerId) this.hub.send(previousWorkerId, "task.cancel", { jobId });
    this.recordTransportUsage(jobId, runtime, Date.now());
    while (runtime.routeIndex + 1 < runtime.routePlan.length) {
      runtime.routeIndex += 1;
      const route = runtime.routePlan[runtime.routeIndex]!;
      if (!route.stages.every((stage) => this.hub.isConnected(stage.workerId))) continue;
      if (!(await this.scheduler.isRouteCurrentlyEligible(
        runtime.request,
        job.sessionId,
        route,
        { ...routeOptionsForRequest(runtime.request, await this.eligibleWorkerIds(runtime.ownerAccountId), runtime.requireSettlementEvidence, runtime.requireGpuStages), allowPipeline: false },
      ))) continue;
      runtime.route = route;
      runtime.replayPrefix = replayingCommittedPrefix
        ? { tokens: [...runtime.outputTokens], nextIndex: 0 }
        : null;
      runtime.recoveryMode = replayingCommittedPrefix
        ? "deterministic-prefix-replay"
        : "prompt-replay";
      if (replayingCommittedPrefix) runtime.replayedTokenEvents += runtime.outputTokens.length;
      selectFallbackDecision(runtime.routeDecision, route);
      runtime.attempt += 1;
      runtime.attemptStartedAt = Date.now();
      runtime.attemptTransportStart = this.captureRuntimeTransportSnapshot();
      runtime.attemptBoundaryKeys = networkTraceBoundaryKeys(
        route,
        (await this.store.listWorkers()),
      );
      runtime.queue.push({
        type: "progress",
        phase: "recovering",
        message: replayingCommittedPrefix
          ? `Replaying ${runtime.outputTokens.length} committed token event(s) on an exact-revision standby; duplicate output is suppressed.`
          : "The route failed before token zero. Retrying on an exact-model standby.",
        attempt: runtime.attempt,
        recoveryMode: replayingCommittedPrefix
          ? "deterministic-prefix-replay"
          : "prompt-replay",
        ...(previousWorkerId ? { workerId: previousWorkerId } : {}),
      });
      (await this.dispatch(jobId, runtime, true));
      return;
    }
    (await this.failRuntime(
      jobId,
      reason,
      failureMessage ?? (replayingCommittedPrefix
        ? "No exact-model preplanned standby remains for deterministic prefix replay"
        : "No exact-model preplanned standby remains for prompt recomputation"),
    ));
  }

  private async failRuntime(jobId: string, code: string, message = code): Promise<void> {
    const job = (await this.store.getJob(jobId));
    const runtime = this.runtimes.get(jobId);
    if (!job || !runtime) return;
    if (job.workerId) this.hub.send(job.workerId, "task.cancel", { jobId });
    (await this.store.setJobStatus(jobId, code === "deadline_exceeded" ? "expired" : "failed", code));
    runtime.queue.push({ type: "failed", code, message });
    if (runtime.nextTokenIndex === 0 && PRETOKEN_DEGRADATION_CODES.has(code)) {
      this.emit("degraded", {
        jobId,
        model: job.model,
        code,
        workerId: job.workerId,
      });
    }
    (await this.finishRuntime(jobId));
  }

  private async finishRuntime(jobId: string): Promise<void> {
    const runtime = this.runtimes.get(jobId);
    if (!runtime) return;
    clearTimeout(runtime.timeout);
    if (runtime.leaseTimer) clearTimeout(runtime.leaseTimer);
    if (runtime.firstTokenTimer) clearTimeout(runtime.firstTokenTimer);
    this.recordTransportUsage(jobId, runtime, Date.now());
    const job = (await this.store.getJob(jobId));
    if (job) {
      if (this.activeSessions.get(job.sessionId) === jobId) {
        this.activeSessions.delete(job.sessionId);
      }
    }
    runtime.queue.close();
    this.runtimes.delete(jobId);
  }

  private captureRuntimeTransportSnapshot(): RuntimeTransportSnapshot[] {
    const snapshot = (
      this.hub as WorkerHub & {
        runtimeTransportSnapshot?: () => RuntimeTransportSnapshot[];
      }
    ).runtimeTransportSnapshot;
    if (typeof snapshot !== "function") return [];
    try {
      return snapshot.call(this.hub).map((item) => ({ ...item }));
    } catch {
      // Transport telemetry must never turn a valid inference into a failure.
      return [];
    }
  }

  private async buildCompletionNetworkTrace(
    jobId: string,
    runtime: RuntimeJob,
    observedUntil: number,
    endTransports: readonly RuntimeTransportSnapshot[],
    contendedBoundaryKeys: ReadonlySet<string>,
  ): Promise<NetworkExecutionTrace> {
    const shared = {
      jobId,
      attempt: runtime.attempt,
      route: runtime.route,
      routeDecision: runtime.routeDecision,
      observedFrom: runtime.attemptStartedAt,
      observedUntil,
    };
    try {
      return buildNetworkExecutionTrace({
        ...shared,
        workers: (await this.store.listWorkers()),
        startTransports: runtime.attemptTransportStart,
        endTransports,
        contendedBoundaryKeys,
      });
    } catch {
      // Preserve a strictly valid route-selection trace while refusing to
      // expose malformed stage or transport observations as measurements.
      return buildNetworkExecutionTrace({
        ...shared,
        workers: [],
        startTransports: [],
        endTransports: [],
      });
    }
  }

  private contendedBoundaryKeys(
    jobId: string,
    startedAt: number,
    endedAt: number,
    boundaryKeys: ReadonlySet<string>,
  ): Set<string> {
    const contended = new Set<string>();
    const consider = (
      otherJobId: string,
      otherStartedAt: number,
      otherEndedAt: number,
      otherBoundaryKeys: ReadonlySet<string>,
    ): void => {
      if (
        otherJobId === jobId
        || otherStartedAt > endedAt
        || otherEndedAt < startedAt
      ) return;
      for (const key of boundaryKeys) {
        if (otherBoundaryKeys.has(key)) contended.add(key);
      }
    };
    for (const [otherJobId, runtime] of this.runtimes) {
      consider(
        otherJobId,
        runtime.attemptStartedAt,
        Date.now(),
        runtime.attemptBoundaryKeys,
      );
    }
    for (const interval of this.recentTransportUsage) {
      consider(
        interval.jobId,
        interval.startedAt,
        interval.endedAt,
        interval.boundaryKeys,
      );
    }
    return contended;
  }

  private recordTransportUsage(
    jobId: string,
    runtime: RuntimeJob,
    endedAt: number,
  ): void {
    if (runtime.attemptBoundaryKeys.size === 0) return;
    this.recentTransportUsage.unshift({
      jobId,
      startedAt: runtime.attemptStartedAt,
      endedAt,
      boundaryKeys: new Set(runtime.attemptBoundaryKeys),
    });
    const cutoff = Date.now() - 60 * 60 * 1_000;
    while (
      this.recentTransportUsage.length > 0
      && (
        this.recentTransportUsage.length > 1_024
        || this.recentTransportUsage.at(-1)!.endedAt < cutoff
      )
    ) {
      this.recentTransportUsage.pop();
    }
  }

  private async validJobEnvelope(workerId: string, jobId: string, leaseId: string): Promise<StoredJob | null> {
    const job = (await this.store.getJob(jobId));
    if (!job || job.workerId !== workerId || job.leaseId !== leaseId) return null;
    if (["completed", "failed", "cancelled", "expired"].includes(job.status)) return null;
    return job;
  }

  private async firstTokenTimeoutFor(deadlineAt: number, runtime: RuntimeJob): Promise<number> {
    if (this.options.firstTokenTimeoutMs !== undefined) {
      return Math.max(10, Math.round(this.options.firstTokenTimeoutMs));
    }
    const routeStage = runtime.route.stages[0];
    const routeWorker = routeStage ? (await this.store.getWorker(routeStage.workerId)) : null;
    const deployment = routeWorker?.capabilities.deployments.find(
      (candidate) => candidate.deploymentId === routeStage?.deploymentId,
    );
    const expectedTtftMs = deployment?.ttftMs ?? 2_500;
    const adaptiveTimeoutMs = Math.max(15_000, expectedTtftMs * 6 + 2_000);
    const remainingMs = Math.max(1_000, deadlineAt - Date.now() - 1_000);
    // An embedding is an atomic vector batch, not incremental text. Do not
    // apply the text decoder's 15-second first-token estimate to its full job.
    if (isDecisionDeployment(deployment)) return Math.max(1_000, Math.min(DECISION_DEADLINE_MS, remainingMs));
    if (isEmbeddingDeployment(deployment) || isMemoryEmbeddingDeployment(deployment)) return Math.max(1_000, Math.min(300_000, remainingMs));
    const inputTokens = runtime.promptCheckpoint.inputTokens;
    const configured = modelRequestTimeout(runtime.request.model, this.options.modelRequestTimeoutsMs, 0) > 0;
    const museWait = deployment?.adapter === "muse" ? musePrefillTimeout(inputTokens, deadlineAt - Date.now(), configured) : undefined;
    if (museWait !== undefined) return museWait;
    if (configured || (deployment?.internalPipeline && inputTokens >= 4_096)) {
      // Only an operator budget can extend a slow native prefill. Leave half
      // the remaining request time for decoding when extending the 120s cap.
      const extend = configured && deployment?.internalPipeline && inputTokens >= 1_024;
      const limitMs = extend ? Math.max(120_000, Math.floor((deadlineAt - Date.now()) / 2)) : 120_000;
      return Math.min(limitMs, remainingMs);
    }
    return Math.max(1_000, Math.min(30_000, adaptiveTimeoutMs, remainingMs));
  }

  private async validateCompletion(
    job: StoredJob,
    runtime: RuntimeJob,
    result: CompletionResult,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const worker = job.workerId ? (await this.store.getWorker(job.workerId)) : null;
    const deployment = worker?.capabilities.deployments.find(
      (candidate) => candidate.deploymentId === job.deploymentId,
    );
    if (!worker || !deployment) return { ok: false, reason: "Worker deployment disappeared" };
    if (deployment.modelDigest !== job.modelDigest) {
      return { ok: false, reason: "Model digest mismatch" };
    }
    if (isWholeAdapter(deployment.adapter) && (!result.text.trim() || result.metrics.outputTokens < 1
      || result.metrics.inputTokens + result.metrics.outputTokens > deployment.contextLimit
      || !verifiedReplica(worker, deployment, this.hub.currentWorkerSessionId(worker.id), Date.now(), runtime.requireSettlementEvidence))) {
      return { ok: false, reason: "Whole-model execution is unverified" };
    }
    const expectedInput = runtime.promptCheckpoint.inputTokens;
    const promptBytes = runtime.promptCheckpoint.request.messages.reduce(
      (sum, message) => sum + Buffer.byteLength(`${message.role}\n${message.content}`, "utf8"),
      0,
    );
    // The coordinator's characters/4 estimate is useful for scheduling, but
    // it is not an exact tokenizer. Real chat templates add control tokens and
    // byte-level tokenizers can legitimately diverge by far more than 10%.
    // Keep the trust boundary by bounding the worker report against both the
    // request bytes and the deployment's certified context window.
    const plausibleInputMaximum = Math.min(
      deployment.contextLimit,
      Math.max(
        64,
        expectedInput * 8,
        promptBytes * 2 + 256 + runtime.promptCheckpoint.request.messages.length * 64,
      ),
    );
    if (result.metrics.inputTokens < 1 || result.metrics.inputTokens > plausibleInputMaximum) {
      return { ok: false, reason: "Implausible input token count" };
    }
    if (isTranscriptionDeployment(deployment)) {
      try {
        const envelope = verifiedTranscriptionEnvelope(runtime.output, parseTranscriptionRequest(runtime.request), deployment.model);
        if (result.text !== runtime.output || result.finishReason !== "stop" || result.metrics.outputTokens !== 0 || result.metrics.inputTokens !== envelope.usage.input_tokens) throw new Error("transcription_billing_mismatch");
        return { ok: true };
      } catch { return { ok: false, reason: "Transcription integrity validation failed" }; }
    }
    if (isSpeechDeployment(deployment)) return validateSpeechCompletion(runtime.request, result, runtime.output);
    if (isDecisionDeployment(deployment)) {
      try {
        const envelope = verifiedDecisionEnvelope(runtime.output, parseDecisionRequest(runtime.request));
        if (result.text !== runtime.output || result.finishReason !== "stop" || result.metrics.outputTokens !== 0
          || result.metrics.inputTokens !== envelope.usage.prompt_tokens) throw new Error("decision_billing_mismatch");
        return { ok: true };
      } catch { return { ok: false, reason: "Decision integrity validation failed" }; }
    }
    if (isEmbeddingDeployment(deployment)) {
      try {
        const envelope = verifiedEmbeddingEnvelope(runtime.output, parseEmbeddingRequest(runtime.request));
        if (result.text !== runtime.output || result.finishReason !== "stop" || result.metrics.outputTokens !== 0 || result.metrics.inputTokens !== envelope.result.usage.prompt_tokens) throw new Error("embedding_billing_mismatch");
        return { ok: true };
      } catch { return { ok: false, reason: "Embedding integrity validation failed" }; }
    }
    if (isMemoryEmbeddingDeployment(deployment)) {
      try {
        const envelope = verifiedMemoryEmbeddingEnvelope(runtime.output, parseMemoryEmbeddingRequest(runtime.request));
        if (result.text !== runtime.output || result.finishReason !== "stop" || result.metrics.outputTokens !== 0 || result.metrics.inputTokens !== envelope.result.usage.prompt_tokens) throw new Error("memory_embedding_billing_mismatch");
        return { ok: true };
      } catch { return { ok: false, reason: "Memory embedding integrity validation failed" }; }
    }
    const maximumOutputTokens = runtime.request.max_tokens ?? 256;
    const outputBytes = Buffer.byteLength(runtime.output, "utf8");
    // Output text length is not a tokenizer. Byte-level tokens, Unicode and
    // model-specific vocabularies can differ dramatically from characters/4,
    // especially for tiny/random validation models. Keep the trust boundary
    // against the caller's token ceiling and the actual emitted bytes instead.
    if (
      result.metrics.outputTokens < 0 ||
      result.metrics.outputTokens > maximumOutputTokens ||
      (runtime.output.length > 0 && result.metrics.outputTokens === 0) ||
      result.metrics.outputTokens > outputBytes + 16
    ) {
      return { ok: false, reason: "Implausible output token count" };
    }
    if (result.text !== runtime.output) return { ok: false, reason: "Completion body mismatch" };
    if (outputBytes > maximumOutputTokens * 32) {
      return { ok: false, reason: "Completion exceeds the configured expansion limit" };
    }
    return { ok: true };
  }

  private async recoverOrphanedJobs(): Promise<void> {
    for (const job of (await this.store.listNonterminalJobs())) {
      (await this.store.setJobStatus(job.id, "failed", "coordinator_restarted"));
    }
  }
}

function routeOptionsForRequest(request: ChatCompletionRequest, connectedWorkerIds: ReadonlySet<string>, requireSettlementEvidence = false, requireGpuStages = false) {
  const pinned = request.privacy?.boundary === "pinned-edges"
    ? new Set(request.privacy.pinned_identity_ids ?? [])
    : undefined;
  return {
    connectedWorkerIds,
    routePolicy: {
      requireTrustedBoundaryIdentity: true,
      requireTrustedIdentity: request.privacy?.trust === "trusted-only",
      ...(pinned ? { pinnedBoundaryIdentityIds: pinned } : {}),
      ...(requireSettlementEvidence ? { requireSettlementEvidence } : {}),
      ...(requireGpuStages ? { requireGpuStages } : {}),
    },
  };
}

function privacyFailureFor(reasons: readonly string[]): { code: string; message: string } | null {
  if (reasons.includes("candidate_boundary_pin_rejected")) return {
    code: "boundary_pin_unavailable",
    message: "No route keeps every sensitive edge on an explicitly pinned trusted identity",
  };
  if (reasons.includes("candidate_trust_rejected")) return {
    code: "trusted_route_unavailable",
    message: "No route satisfies the request's trusted-only policy",
  };
  if (reasons.includes("candidate_boundary_trust_rejected")) return {
    code: "trusted_boundary_unavailable",
    message: "No route keeps the sensitive input and output boundaries on trusted identities",
  };
  return null;
}

function executionPrivacyTrace(request: ChatCompletionRequest) {
  return {
    trust: request.privacy?.trust ?? "default",
    boundary: request.privacy?.boundary ?? "trusted-edges",
    pinnedIdentityHashes: [...new Set(request.privacy?.pinned_identity_ids ?? [])]
      .map((id) => sha256CanonicalEvidence({ kind: "worker-identity", id }))
      .sort(),
  } as const;
}

export class MeshServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "MeshServiceError";
  }
}

function selectFallbackDecision(
  decision: ExecutionRouteDecisionRecord,
  route: ScheduledRoute,
): void {
  const candidateId = route.stages
    .map((stage) => `${stage.workerId}:${stage.deploymentId}:${stage.modelDigest}:${stage.stageIndex}`)
    .join("|");
  const fallback = decision.fallbacks.find((candidate) => candidate.candidateId === candidateId);
  if (!fallback) return;
  decision.selected = { ...fallback, reason: "selected_fallback_after_failure" };
  decision.selectedKind = fallback.kind;
  decision.fallbacks = decision.fallbacks.filter(
    (candidate) => candidate.candidateId !== candidateId,
  );
  decision.reasons = ["selected_fallback_after_failure"];
}

function generationOnlyRequest(request: ChatCompletionRequest): ChatCompletionRequest {
  return {
    model: request.model,
    messages: request.messages.map((message) => ({ ...message })),
    ...(request.session_id === undefined ? {} : { session_id: request.session_id }),
    ...(request.max_tokens === undefined ? {} : { max_tokens: request.max_tokens }),
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
    ...(request.top_p === undefined ? {} : { top_p: request.top_p }),
    ...(request.seed === undefined ? {} : { seed: request.seed }),
    ...(request.language === undefined ? {} : { language: request.language }),
    ...(request.voice === undefined ? {} : { voice: request.voice }),
    ...(request.speed === undefined ? {} : { speed: request.speed }),
    ...(request.privacy === undefined ? {} : { privacy: {
      ...request.privacy,
      ...(request.privacy.pinned_identity_ids
        ? { pinned_identity_ids: [...request.privacy.pinned_identity_ids] }
        : {}),
    } }),
  };
}

function cloneRequest(request: ChatCompletionRequest): ChatCompletionRequest {
  return {
    ...request,
    messages: request.messages.map((message) => ({ ...message })),
  };
}

function createPromptCheckpoint(request: ChatCompletionRequest): PromptCheckpoint {
  const checkpointRequest = generationOnlyRequest(request);
  return {
    request: checkpointRequest,
    requestHash: inputHashForRequest(checkpointRequest),
    inputTokens: estimateInputTokens(checkpointRequest),
  };
}
