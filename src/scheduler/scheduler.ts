import { isWholeAdapter, isWholeModel, replicaApproval, verifiedReplica } from "../contracts/whole-model-replica.js";
import { isFreshHostMemory } from "../contracts/host-memory.js";
import { isSpeechDeployment, ZONOS_MODEL } from "../contracts/speech.js";
import { randomInt } from "node:crypto";
import { MeasuredServiceRates } from "./measured-service-rates.js";
import { flatMapAsync, mapAsync, filterAsync, everyAsync, someAsync } from "../core/async-collections.js";
import type {
  ChatCompletionRequest,
  ExecutionRouteDecisionRecord,
  ModelDeployment,
  RouteStage,
  ScheduledRoute,
  ScheduledRoutePlan,
} from "../contracts/types.js";
import { estimateInputTokens } from "../core/request.js";
import { modelRequestTimeout } from "../core/model-request-deadline.js";
import { NANO_TRANSCRIPTION_MODEL, isTranscriptionDeployment } from "../contracts/transcription.js";
import { isDecisionDeployment } from "../contracts/decision.js";
import { safeVramBudget } from "../core/tiers.js";
import type { MeshStore, StoredWorker } from "../storage/store.js";
import {
  selectPreferredRuntimeLinkObservation,
  type RuntimeLinkObservation,
} from "../contracts/runtime-link-observations.js";
import { DEPLOYMENT_CANARY_MAXIMUM_AGE_MS, deploymentMetricsFromCanaryEvidence } from "../contracts/deployment-canary.js";
import {
  decideExecutionRoute,
  type ExecutionRouteCandidate,
  type ExecutionRouteDecision,
  type ExecutionRouteReasonCode,
} from "../distribution/execution-route-policy.js";

export interface SchedulerOptions {
  connectedWorkerIds?: ReadonlySet<string>;
  excludeWorkerIds?: ReadonlySet<string>;
  now?: number;
  allowPipeline?: boolean;
  /** Worker colocated with the request origin, when the caller can prove it. */
  originWorkerId?: string;
  routePolicy?: {
    requireTrustedIdentity?: boolean;
    requireTrustedBoundaryIdentity?: boolean;
    pinnedBoundaryIdentityIds?: ReadonlySet<string>;
    residencyRegion?: string;
    excludedFailureDomainIds?: ReadonlySet<string>;
    maxNormalizedCost?: number;
    /**
     * The request is paid with contribution credits, so it must run where
     * settlement can verify it: native replicas need fresh, session-bound
     * qualification evidence (the same binding verifiedContributionCanary checks).
     */
    requireSettlementEvidence?: boolean;
    /**
     * Every stage of the deployment runs on a GPU. Economic settlement only
     * verifies GPU stages, so contribution-funded memory embeddings skip the
     * qualified CPU replicas that unfunded requests may use.
     */
    requireGpuStages?: boolean;
  };
}

export interface RoutePlanOptions extends SchedulerOptions {
  maxStandbyRoutes?: number;
}

export interface SchedulerEvidenceOptions {
  currentWorkerSessionId?: (id: string) => string | null;
  /**
   * Current observations for the exact worker-to-worker data path. Production
   * enables strict mode so coordinator RTT and advertised uplink never stand
   * in for a link that has not actually carried a probe.
   */
  runtimeLinkObservations?: (() => readonly RuntimeLinkObservation[]) | undefined;
  strictRuntimeLinks?: boolean | undefined;
  /** Near-best band for uniform selection; tests may pass 0 for a fixed choice. */
  serviceBand?: number | undefined;
  randomIndex?: ((exclusiveMax: number) => number) | undefined;
  serviceRates?: MeasuredServiceRates | undefined;
}

/**
 * Candidates within 10 % of the best score and of the best estimated service
 * time are equally likely to be chosen (specs/node-owner-privacy, D2). Both
 * limits are relative, so a clearly faster node keeps winning: spreading work
 * must not slow the network.
 */
export const SCHEDULER_SERVICE_BAND = 0.1;

interface Candidate {
  worker: StoredWorker;
  deployment: ModelDeployment;
  score: number;
}

interface EvaluatedCandidate extends Candidate {
  rejectionReasons: ExecutionRouteReasonCode[];
}

const MIN_RUNTIME_LINK_SAMPLES = 3;
const MIN_RUNTIME_LINK_AVAILABILITY = 0.8;
const MIN_RUNTIME_LINK_CONFIDENCE = 0.8;

export interface AvailableModel {
  id: string;
  replicas: number;
  pipelines: number;
  /** Smallest context window among the eligible deployments: a request that fits it fits any route. */
  contextLimit?: number;
  /** Suggested output ceiling for chat on an internal pipeline. */
  maxOutputTokens?: number;
}

export class Scheduler {
  /** Corrects each node's claimed speed with the speed the coordinator measured. */
  readonly serviceRates: MeasuredServiceRates;

  constructor(
    private readonly store: MeshStore,
    private readonly evidence: SchedulerEvidenceOptions = {},
  ) {
    this.serviceRates = evidence.serviceRates ?? new MeasuredServiceRates();
  }

  /** A deployment's claims, slowed down by how much slower it has measured. */
  measuredClaims(workerId: string, deployment: ModelDeployment): { ttftMs: number; tokensPerSecond: number } {
    const factor = this.serviceRates.factor(workerId, deployment.deploymentId);
    return { ttftMs: deployment.ttftMs * factor, tokensPerSecond: deployment.tokensPerSecond / factor };
  }

  async selectRoute(
    request: ChatCompletionRequest,
    sessionId: string,
    options: SchedulerOptions = {},
  ): Promise<ScheduledRoute | null> {
    return (await this.selectExecutionRouteDecision(request, sessionId, options)).selected?.route ?? null;
  }

  async isRouteCurrentlyEligible(
    request: ChatCompletionRequest,
    sessionId: string,
    route: ScheduledRoute,
    options: SchedulerOptions = {},
  ): Promise<boolean> {
    const candidateId = routeCandidateId(route);
    return (await this.selectExecutionRouteDecision(request, sessionId, options))
      .evaluations.some((candidate) => candidate.candidateId === candidateId && candidate.eligible);
  }

  async selectExecutionRouteDecision(
    request: ChatCompletionRequest,
    sessionId: string,
    options: SchedulerOptions = {},
  ): Promise<ExecutionRouteDecision<ScheduledRoute>> {
    const maxNormalizedCost = options.routePolicy?.maxNormalizedCost;
    if (
      maxNormalizedCost !== undefined
      && (!Number.isFinite(maxNormalizedCost) || maxNormalizedCost < 0)
    ) {
      throw new RangeError("maxNormalizedCost must be a finite non-negative number");
    }
    const now = options.now ?? Date.now();
    const workers = (await this.store
      .listSchedulableWorkers(now))
      .filter((worker) => !options.connectedWorkerIds || options.connectedWorkerIds.has(worker.id))
      .filter((worker) => !options.excludeWorkerIds?.has(worker.id));

    const savedAffinity = (await this.store.getSessionRoute(sessionId, request.model));
    const affinity = savedAffinity
      ? await this.refreshSessionRoute(savedAffinity, request, workers, now, options.allowPipeline === true)
      : null;
    const affinityEligible = Boolean(
      affinity
      && !(await this.routeIsSaturated(affinity, workers))
    );

    const replicas = await this.replicaCandidatesWithReasons(request, workers, now);
    const routes: ScheduledRoute[] = replicas.map((candidate) => ({
        routeClass: "replica",
        model: request.model,
        region: candidate.worker.capabilities.region,
        stages: [this.toRouteStage(candidate, 0)],
        score: candidate.score,
        affinityHit: false,
      }));
    const eligibilityRejections = new Map(
      replicas.map((candidate, index) => [
        routeCandidateId(routes[index]!),
        candidate.rejectionReasons,
      ]),
    );
    if (options.allowPipeline) {
      routes.push(...(await this.buildPipelineRoutes(request, workers, now)));
    }
    if (affinityEligible && affinity) {
      routes.push({ ...affinity, affinityHit: false });
    }
    const uniqueRoutes = new Map(routes.map((route) => [routeCandidateId(route), route]));
    const workerById = new Map(workers.map((worker) => [worker.id, worker]));
    const candidates: ExecutionRouteCandidate<ScheduledRoute>[] = [...uniqueRoutes.values()].map(
      (route) => {
        const rejectionReasons = [
          ...(eligibilityRejections.get(routeCandidateId(route)) ?? []),
          ...routePolicyRejections(route, workerById, options),
        ];
        // Measured speed only ranks candidates. Eligibility keeps the claims, so a
        // node whose work the claim model fits poorly is never shut out by it.
        const serviceMs = estimatedRouteServiceMs(route, workerById, request, (workerId, deployment) => this.measuredClaims(workerId, deployment));
        const claimedServiceMs = estimatedRouteServiceMs(route, workerById, request, (_workerId, deployment) => deployment);
        return {
          id: routeCandidateId(route),
          kind: executionRouteKind(route, workerById, options.originWorkerId),
          route,
          score: route.score,
          serviceMs,
          nodeCount: new Set(route.stages.map((stage) => stage.workerId)).size,
          meetsSlo: claimedServiceMs <= (request.deadline_ms ?? 120_000),
          eligible: rejectionReasons.length === 0,
          rejectionReasons,
        };
      },
    );
    const affinityCandidateId = affinityEligible && affinity
      ? routeCandidateId(affinity)
      : undefined;
    const decision = decideExecutionRoute({
      candidates,
      ...(affinityCandidateId ? { affinityCandidateId } : {}),
      // Existing session semantics retain any healthy, unsaturated exact route.
      maxAffinityScorePenalty: Number.MAX_SAFE_INTEGER,
      serviceBand: this.evidence.serviceBand ?? SCHEDULER_SERVICE_BAND,
      randomIndex: this.evidence.randomIndex ?? randomInt,
    });
    if (decision.selected) {
      decision.selected.route = {
        ...decision.selected.route,
        affinityHit: decision.selected.reason === "selected_kv_affinity"
          || decision.selected.candidateId === affinityCandidateId,
      };
    }
    return decision;
  }

  async selectRoutePlan(
    request: ChatCompletionRequest,
    sessionId: string,
    options: RoutePlanOptions = {},
  ): Promise<ScheduledRoutePlan | null> {
    const maxStandbyRoutes = options.maxStandbyRoutes ?? 2;
    if (!Number.isInteger(maxStandbyRoutes) || maxStandbyRoutes < 0 || maxStandbyRoutes > 8) {
      throw new RangeError("maxStandbyRoutes must be an integer between 0 and 8");
    }

    const excludedWorkerIds = new Set(options.excludeWorkerIds ?? []);
    const routeOptions: SchedulerOptions = {
      ...(options.connectedWorkerIds ? { connectedWorkerIds: options.connectedWorkerIds } : {}),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.allowPipeline === undefined ? {} : { allowPipeline: options.allowPipeline }),
      ...(options.originWorkerId === undefined ? {} : { originWorkerId: options.originWorkerId }),
      ...(options.routePolicy === undefined ? {} : { routePolicy: options.routePolicy }),
      excludeWorkerIds: excludedWorkerIds,
    };
    const initialDecision = (await this.selectExecutionRouteDecision(request, sessionId, routeOptions));
    const primary = initialDecision.selected?.route;
    if (!primary) return null;

    const standbys: ScheduledRoute[] = [];
    this.excludeRouteWorkers(primary, excludedWorkerIds);
    const candidateBudget = (await this.store.listSchedulableWorkers(options.now ?? Date.now())).length;
    for (
      let candidatesInspected = 0;
      candidatesInspected < candidateBudget && standbys.length < maxStandbyRoutes;
      candidatesInspected += 1
    ) {
      const candidate = (await this.selectRoute(request, sessionId, routeOptions));
      if (!candidate) break;
      this.excludeRouteWorkers(candidate, excludedWorkerIds);
      if (this.hasExactRecoveryContract(primary, candidate)) standbys.push(candidate);
    }
    return { primary, standbys, decision: decisionRecord(initialDecision, standbys) };
  }

  async hasQualifiedNanoTranscription(sessionFor: (workerId: string) => string | null, now = Date.now()): Promise<boolean> {
    const workers = await this.store.listSchedulableWorkers(now);
    return workers.some(worker => {
      const session = sessionFor(worker.id);
      return session !== null && workerHasTrustedIdentity(worker)
        && worker.capabilities.deployments.some(deployment => deployment.model === NANO_TRANSCRIPTION_MODEL
          && deployment.mode === "replica" && !deployment.internalPipeline
          && isTranscriptionDeployment(deployment) && deploymentRunsOnGpu(deployment)
          && deployment.nativeReplicaEvidence?.sessionId === session
          && nativeReplicaCanSettle(worker, deployment, now));
    });
  }

  async hasQualifiedZonos(sessionFor: (workerId: string) => string | null, now = Date.now()): Promise<boolean> {
    return (await this.store.listSchedulableWorkers(now)).some(worker => {
      const session = sessionFor(worker.id);
      return session !== null && workerHasTrustedIdentity(worker)
        && worker.capabilities.deployments.some(deployment => deployment.model === ZONOS_MODEL
          && deployment.mode === "replica" && !deployment.internalPipeline && deployment.freeSlots > 0
          && isSpeechDeployment(deployment) && deploymentRunsOnGpu(deployment)
          && deployment.nativeReplicaEvidence?.sessionId === session
          && nativeReplicaCanSettle(worker, deployment, now));
    });
  }

  /** A different replica of the same public model cannot qualify this launch. */
  async cellIsPublished(
    cell: { workerId: string; model: string; modelDigest: string; activationId: string },
    connectedWorkerIds: ReadonlySet<string>,
    now = Date.now(),
  ): Promise<boolean> {
    const session = this.evidence.currentWorkerSessionId?.(cell.workerId);
    if (!session || !connectedWorkerIds.has(cell.workerId)) return false;
    // Poll a single row during the independent canary, which may run for
    // minutes on CPU. Read the whole fleet only to check final dependencies.
    const worker = await this.store.getWorker(cell.workerId);
    if (!worker || worker.identityKind !== "cell" || !workerHasTrustedIdentity(worker)
        || worker.status !== "online" || worker.lastSeenAt < now - 15_000) return false;
    const deployment = worker.capabilities.deployments.find(d => d.adapter === "mycellios-pipeline"
      && d.mode === "replica" && d.internalPipeline && d.model === cell.model
      && d.modelDigest === cell.modelDigest && d.activationId === cell.activationId
      && d.canaryEvidence?.sessionId === session);
    if (!deployment || !this.deploymentEvidenceIsEligible(worker, deployment, now)) return false;
    if (!fitsMemory(worker, deployment, now)) throw new Error("coordinator_cell_memory_exhausted");
    const nodes = (await this.store.listSchedulableWorkers(now)).filter(w => connectedWorkerIds.has(w.id));
    return this.evidence.currentWorkerSessionId?.(worker.id) === session
      && this.internalPipelineDependenciesConnected(deployment, nodes);
  }

  async listAvailableModels(
    options: SchedulerOptions = {},
    outputBudget?: { requestTimeoutMs: number; modelRequestTimeoutsMs?: Readonly<Record<string, number>> | undefined },
  ): Promise<AvailableModel[]> {
    const now = options.now ?? Date.now();
    const workers = (await this.store
      .listSchedulableWorkers(now))
      .filter((worker) => !options.connectedWorkerIds || options.connectedWorkerIds.has(worker.id));
    const models = new Map<
      string,
      { replicas: number; internalPipelines: number; stages: Set<string>; contextLimit?: number; maxOutputTokens?: number }
    >();
    for (const worker of workers) {
      for (const deployment of worker.capabilities.deployments) {
        if (!this.deploymentEvidenceIsEligible(worker, deployment, now)) continue;
        if (isWholeAdapter(deployment.adapter) && (deployment.freeSlots < 1 || !fitsMemory(worker, deployment, now))) continue;
        if (!this.internalPipelineDependenciesConnected(deployment, workers)) continue;
        const entry = models.get(deployment.model) ?? {
          replicas: 0,
          internalPipelines: 0,
          stages: new Set<string>(),
        };
        if (deployment.mode === "replica") {
          if (deployment.internalPipeline) {
            if (deployment.internalPipeline.stageCount === 1) entry.replicas += 1;
            else entry.internalPipelines += 1;
            if (outputBudget && !isDecisionDeployment(deployment)) {
              // Use the same service claims as route admission. Leave half of
              // the request budget for processing chat input and transport.
              const deadlineMs = modelRequestTimeout(
                deployment.model, outputBudget.modelRequestTimeoutsMs, outputBudget.requestTimeoutMs,
              );
              const generationMs = Math.max(0, deadlineMs / 2 - deployment.ttftMs);
              const outputTokens = Math.floor(generationMs * deployment.tokensPerSecond / 1_000);
              const ceiling = Math.min(outputTokens, deployment.contextLimit - 1, 32_768);
              if (ceiling > 0) entry.maxOutputTokens = Math.min(entry.maxOutputTokens ?? ceiling, ceiling);
            }
          } else {
            entry.replicas += 1;
            if (isWholeAdapter(deployment.adapter)) {
              entry.maxOutputTokens = Math.min(entry.maxOutputTokens ?? 4096, deployment.contextLimit - 1);
            }
          }
        }
        if (deployment.mode === "pipeline" && deployment.stage) {
          entry.stages.add(`${deployment.model}:${deployment.stage.total}:${deployment.stage.index}`);
        }
        if (Number.isSafeInteger(deployment.contextLimit) && deployment.contextLimit > 0)
          entry.contextLimit = Math.min(entry.contextLimit ?? deployment.contextLimit, deployment.contextLimit);
        models.set(deployment.model, entry);
      }
    }
    return [...models.entries()].map(([id, value]) => ({
      id,
      replicas: value.replicas,
      pipelines: value.internalPipelines + this.countCompletePipelines(value.stages),
      ...(value.contextLimit ? { contextLimit: value.contextLimit } : {}),
      ...((value.replicas === 0 || isWholeModel(id)) && value.maxOutputTokens ? { maxOutputTokens: value.maxOutputTokens } : {}),
    }));
  }

  async scoreWorker(
    worker: StoredWorker,
    deployment: ModelDeployment,
    request: ChatCompletionRequest,
  ): Promise<number> {
    const active = (await this.store.countActiveJobs(worker.id));
    const capacity = Math.max(
      1,
      Math.min(worker.capabilities.limits.maxConcurrency, deployment.maxConcurrency),
    );
    const queueRatio = Math.min(1, active / capacity);
    const claims = this.measuredClaims(worker.id, deployment);
    const generationMs = isDecisionDeployment(deployment) ? 0 : ((request.max_tokens ?? 256) / claims.tokensPerSecond) * 1_000;
    const estimatedMs = claims.ttftMs + generationMs;
    const deadline = request.deadline_ms ?? 120_000;
    const slaRisk = Math.min(1, estimatedMs / deadline);
    const workloadClass = request.workload_class ?? "interactive";
    const interactive = workloadClass === "interactive";
    const firstTokenRisk = Math.min(1, claims.ttftMs / Math.max(250, deadline * 0.2));
    const throughputServiceTime = Math.min(1, generationMs / 120_000);
    const interactiveServiceTime = Math.min(1, estimatedMs / 120_000);
    const failure = 1 - Math.max(0, Math.min(1, worker.reliability));
    const rtt = Math.min(1, worker.capabilities.network.coordinatorRttMs / 250);
    const regionPenalty =
      request.preferred_region && request.preferred_region !== worker.capabilities.region ? 0.35 : 0;
    if (interactive) {
      return (
        0.3 * slaRisk
        + 0.24 * firstTokenRisk
        + 0.14 * interactiveServiceTime
        + 0.18 * queueRatio
        + 0.08 * failure
        + 0.06 * Math.min(1, rtt + regionPenalty)
      );
    }
    // Batch and benchmark traffic optimize the sustained bottleneck. TTFT is
    // deliberately almost absent so a high-throughput route can differ from
    // the interactive route for the same model and prompt.
    return (
      0.14 * slaRisk
      + 0.46 * throughputServiceTime
      + 0.26 * queueRatio
      + 0.08 * failure
      + 0.06 * Math.min(1, rtt + regionPenalty)
    );
  }

  async buildPipelineRoute(
    request: ChatCompletionRequest,
    workers: StoredWorker[],
    now = Date.now(),
  ): Promise<ScheduledRoute | null> {
    return (await this.buildPipelineRoutes(request, workers, now))[0] ?? null;
  }

  private async buildPipelineRoutes(
    request: ChatCompletionRequest,
    workers: StoredWorker[],
    now: number,
  ): Promise<ScheduledRoute[]> {
    const candidates: Candidate[] = [];
    for (const worker of workers) {
      for (const deployment of worker.capabilities.deployments) {
        if (deployment.model !== request.model || deployment.mode !== "pipeline") continue;
        if (!(await this.isEligible(worker, deployment, request, now))) continue;
        candidates.push({worker, deployment, score: await this.scoreWorker(worker, deployment, request)});
      }
    }
    const totals = [...new Set(candidates.map((candidate) => candidate.deployment.stage?.total))]
      .filter((value): value is number => value !== undefined)
      .sort((left, right) => left - right);

    const completeRoutes: ScheduledRoute[] = [];
    for (const total of totals) {
      const stageCandidates = Array.from({ length: total }, (_, index) =>
        candidates.filter(
          (candidate) =>
            candidate.deployment.stage?.total === total &&
            candidate.deployment.stage.index === index,
        ),
      );
      if (stageCandidates.some((stage) => stage.length === 0)) continue;

      type PartialPath = { stages: Candidate[]; cost: number; region: string };
      let paths: PartialPath[] = stageCandidates[0]!.map((candidate) => ({
        stages: [candidate],
        cost: candidate.score,
        region: candidate.worker.capabilities.region,
      }));

      for (let index = 1; index < total; index += 1) {
        const next: PartialPath[] = [];
        for (const path of paths) {
          for (const candidate of stageCandidates[index]!) {
            if (path.stages.some((stage) => stage.worker.id === candidate.worker.id)) continue;
            const sameRegion = path.region === candidate.worker.capabilities.region;
            if (request.workload_class === "interactive" && !sameRegion) continue;
            const previous = path.stages.at(-1)!;
            const linkPenalty = this.linkPenalty(previous.worker, candidate.worker, now);
            if (!Number.isFinite(linkPenalty)) continue;
            next.push({
              stages: [...path.stages, candidate],
              cost: path.cost + candidate.score + linkPenalty,
              region: sameRegion ? path.region : "multi-region",
            });
          }
        }
        paths = next.sort((left, right) => left.cost - right.cost).slice(0, 128);
        if (paths.length === 0) break;
      }

      // Evaluate complete bounded alternatives BEFORE policy selection. The
      // cheapest forward path may have an unavailable or expensive return.
      for (const path of paths) {
        if (path.stages.length !== total) continue;
        const returnPenalty = this.linkPenalty(
          path.stages.at(-1)!.worker,
          path.stages[0]!.worker,
          now,
        );
        if (!Number.isFinite(returnPenalty)) continue;
        const route: ScheduledRoute = {
          routeClass: "pipeline",
          model: request.model,
          region: path.region,
          stages: path.stages.map((candidate, index) => this.toRouteStage(candidate, index)),
          score: path.cost + returnPenalty,
          affinityHit: false,
        };
        completeRoutes.push(route);
      }
    }
    return completeRoutes.sort(
      (left, right) => left.score - right.score
        || left.stages.length - right.stages.length
        || routeCandidateId(left).localeCompare(routeCandidateId(right)),
    );
  }

  private async replicaCandidatesWithReasons(
    request: ChatCompletionRequest,
    workers: StoredWorker[],
    now: number,
  ): Promise<EvaluatedCandidate[]> {
    return (await flatMapAsync(workers, async (worker) =>
        (await mapAsync(worker.capabilities.deployments
          .filter((deployment) => deployment.model === request.model && deployment.mode === "replica"), async (deployment) => {
            const rejectionReasons = (await this.eligibilityRejections(worker, deployment, request, now));
            if (!this.internalPipelineDependenciesConnected(deployment, workers)) {
              rejectionReasons.push("candidate_not_ready");
            }
            return {
              worker,
              deployment,
              score: (await this.scoreWorker(worker, deployment, request)),
              rejectionReasons: [...new Set(rejectionReasons)],
            };
          })),
      ))
      .sort((left, right) => left.score - right.score);
  }

  private async isEligible(
    worker: StoredWorker,
    deployment: ModelDeployment,
    request: ChatCompletionRequest,
    now = Date.now(),
  ): Promise<boolean> {
    return (await this.eligibilityRejections(worker, deployment, request, now)).length === 0;
  }

  private async eligibilityRejections(
    worker: StoredWorker,
    deployment: ModelDeployment,
    request: ChatCompletionRequest,
    now = Date.now(),
  ): Promise<ExecutionRouteReasonCode[]> {
    const reasons: ExecutionRouteReasonCode[] = [];
    if (worker.status !== "online") reasons.push("candidate_not_ready");
    if (deployment.freeSlots < 1) reasons.push("candidate_capacity_exhausted");
    if (!this.deploymentEvidenceIsEligible(worker, deployment, now)) {
      reasons.push("candidate_evidence_missing");
    }
    // Decisions enforce exact input length with the pinned native tokenizer
    // before dispatch. JSON framing and max_tokens are not generated-model input.
    if (!isDecisionDeployment(deployment)
      && estimateInputTokens(request) + (request.max_tokens ?? 256) > deployment.contextLimit) {
      reasons.push("candidate_context_exceeded");
    }
    const active = (await this.store.countActiveJobs(worker.id));
    const concurrency = Math.min(
      worker.capabilities.limits.maxConcurrency,
      deployment.maxConcurrency,
    );
    if (active >= concurrency) reasons.push("candidate_capacity_exhausted");
    if (!fitsMemory(worker, deployment, now)) reasons.push("candidate_capacity_exhausted");
    return [...new Set(reasons)];
  }

  private async refreshSessionRoute(
    route: ScheduledRoute,
    request: ChatCompletionRequest,
    workers: StoredWorker[],
    now: number,
    allowPipeline: boolean,
  ): Promise<ScheduledRoute | null> {
    if (route.model !== request.model || route.stages.length === 0
      || (route.routeClass === "pipeline" && !allowPipeline)
      || (route.routeClass === "replica" && route.stages.length !== 1)
      || new Set(route.stages.map((stage) => stage.workerId)).size !== route.stages.length) return null;
    const byId = new Map(workers.map((worker) => [worker.id, worker]));
    const candidates: Candidate[] = [];
    for (const [index, stage] of route.stages.entries()) {
      const worker = byId.get(stage.workerId);
      const deployment = worker?.capabilities.deployments.find(
        (candidate) => candidate.deploymentId === stage.deploymentId,
      );
      if (!worker || !deployment || deployment.model !== request.model
        || deployment.mode !== route.routeClass || stage.stageIndex !== index
        || deployment.modelDigest !== stage.modelDigest
        || !(await this.isEligible(worker, deployment, request, now))
        || !this.internalPipelineDependenciesConnected(deployment, workers)) return null;
      if (route.routeClass === "pipeline" && (deployment.stage?.index !== index
        || deployment.stage.total !== route.stages.length)) return null;
      candidates.push({ worker, deployment, score: await this.scoreWorker(worker, deployment, request) });
    }
    const region = candidates.every((candidate) => candidate.worker.capabilities.region === candidates[0]!.worker.capabilities.region)
      ? candidates[0]!.worker.capabilities.region : "multi-region";
    if (route.routeClass === "pipeline" && request.workload_class === "interactive" && region === "multi-region") return null;
    let score = candidates.reduce((total, candidate) => total + candidate.score, 0);
    if (route.routeClass === "pipeline" && candidates.length > 1) {
      for (let i = 0; i < candidates.length; i++) {
        score += this.linkPenalty(candidates[i]!.worker, candidates[(i + 1) % candidates.length]!.worker, now);
      }
    }
    if (!Number.isFinite(score)) return null;
    return { ...route, region, score, stages: candidates.map((candidate, index) => this.toRouteStage(candidate, index)) };
  }

  private internalPipelineDependenciesConnected(
    deployment: ModelDeployment,
    connectedWorkers: readonly StoredWorker[],
  ): boolean {
    if (!deployment.internalPipeline) return true;
    const executionStages = deployment.execution?.stages;
    if (!executionStages || executionStages.length === 0) return true;
    const connectedNodeIds = new Set(
      connectedWorkers.flatMap((worker) => {
        const nodeId = worker.capabilities.distributedExecutor?.nodeId;
        return nodeId ? [nodeId] : [];
      }),
    );
    return executionStages.every((stage) => connectedNodeIds.has(stage.nodeId));
  }

  private excludeRouteWorkers(route: ScheduledRoute, excludedWorkerIds: Set<string>): void {
    for (const stage of route.stages) excludedWorkerIds.add(stage.workerId);
  }

  private hasExactRecoveryContract(
    primary: ScheduledRoute,
    candidate: ScheduledRoute,
  ): boolean {
    if (
      primary.routeClass !== candidate.routeClass ||
      primary.model !== candidate.model ||
      primary.stages.length !== candidate.stages.length
    ) {
      return false;
    }
    return primary.stages.every((stage, index) => {
      const candidateStage = candidate.stages[index];
      return Boolean(
        candidateStage &&
          candidateStage.stageIndex === stage.stageIndex &&
          candidateStage.modelDigest === stage.modelDigest,
      );
    });
  }

  private toRouteStage(candidate: Candidate, stageIndex: number): RouteStage {
    return {
      workerId: candidate.worker.id,
      deploymentId: candidate.deployment.deploymentId,
      modelDigest: candidate.deployment.modelDigest,
      stageIndex,
      score: candidate.score,
    };
  }

  private linkPenalty(left: StoredWorker, right: StoredWorker, now: number): number {
    const observations = this.evidence.runtimeLinkObservations?.();
    if (observations) {
      const leftNodeId = left.capabilities.distributedExecutor?.nodeId;
      const rightNodeId = right.capabilities.distributedExecutor?.nodeId;
      if (leftNodeId && rightNodeId) {
        const observation = selectPreferredRuntimeLinkObservation(
          observations.filter((candidate) =>
            candidate.fromNodeId === leftNodeId
            && candidate.toNodeId === rightNodeId
          ),
        );
        if (
          observation
          && observation.measuredAt <= now
          && observation.validUntil > now
          && observation.successfulSamples >= MIN_RUNTIME_LINK_SAMPLES
          && observation.availability >= MIN_RUNTIME_LINK_AVAILABILITY
          && observation.confidence >= MIN_RUNTIME_LINK_CONFIDENCE
        ) {
          const latencyPenalty = Math.min(
            1,
            (observation.rttP95Ms + observation.jitterP95Ms) / 500,
          );
          const bandwidthPenalty = Math.min(1, 20 / observation.goodputMbpsP50);
          const availabilityPenalty = 1 - Math.min(1, observation.availability);
          return (
            0.55 * latencyPenalty
            + 0.25 * bandwidthPenalty
            + 0.2 * availabilityPenalty
          );
        }
      }
      if (this.evidence.strictRuntimeLinks) return Number.POSITIVE_INFINITY;
    } else if (this.evidence.strictRuntimeLinks) {
      return Number.POSITIVE_INFINITY;
    }
    const regionPenalty =
      left.capabilities.region === right.capabilities.region ? 0.01 : 0.5;
    const weakestUplink = Math.min(
      left.capabilities.network.uplinkMbps,
      right.capabilities.network.uplinkMbps,
    );
    const bandwidthPenalty = weakestUplink <= 0 ? 1 : Math.min(1, 20 / weakestUplink);
    const rttPenalty = Math.min(
      1,
      (left.capabilities.network.coordinatorRttMs +
        right.capabilities.network.coordinatorRttMs) /
        500,
    );
    return regionPenalty + 0.15 * bandwidthPenalty + 0.1 * rttPenalty;
  }

  private deploymentEvidenceIsEligible(
    worker: StoredWorker,
    deployment: ModelDeployment,
    now = Date.now(),
  ): boolean {
    if (isWholeAdapter(deployment.adapter)) {
      return verifiedReplica(worker, deployment, this.evidence.currentWorkerSessionId?.(worker.id), now);
    }
    if (deployment.adapter !== "mycellios-pipeline") return true;
    if (
      deployment.verificationState !== "verified"
      || deployment.throughputSource !== "measured"
      || !deployment.activationId
      || !deployment.canaryEvidence
      || (this.evidence.currentWorkerSessionId
        && this.evidence.currentWorkerSessionId(worker.id) !== deployment.canaryEvidence.sessionId)
    ) {
      return false;
    }
    try {
      const metrics = deploymentMetricsFromCanaryEvidence(
        deployment.canaryEvidence,
        {
          model: deployment.model,
          modelDigest: deployment.modelDigest,
          activationId: deployment.activationId,
          workerId: worker.id,
          now,
        },
      );
      return metrics.tokensPerSecond === deployment.tokensPerSecond
        && metrics.ttftMs === deployment.ttftMs;
    } catch {
      return false;
    }
  }

  private async routeIsSaturated(
    route: ScheduledRoute,
    workers: readonly StoredWorker[],
  ): Promise<boolean> {
    const workerById = new Map(workers.map((worker) => [worker.id, worker]));
    return (await someAsync(route.stages, async (stage) => {
      const worker = workerById.get(stage.workerId);
      const deployment = worker?.capabilities.deployments.find(
        (candidate) => candidate.deploymentId === stage.deploymentId,
      );
      if (!worker || !deployment) return true;
      const capacity = Math.max(
        1,
        Math.min(worker.capabilities.limits.maxConcurrency, deployment.maxConcurrency),
      );
      return (await this.store.countActiveJobs(worker.id)) / capacity >= 0.75;
    }));
  }

  private countCompletePipelines(stages: Set<string>): number {
    const groups = new Map<string, Set<number>>();
    for (const key of stages) {
      const [model, totalText, indexText] = key.split(":");
      const total = Number(totalText);
      const index = Number(indexText);
      if (!model || !Number.isInteger(total) || !Number.isInteger(index)) continue;
      const groupKey = `${model}:${total}`;
      const indexes = groups.get(groupKey) ?? new Set<number>();
      indexes.add(index);
      groups.set(groupKey, indexes);
    }
    return [...groups.entries()].filter(([key, indexes]) => {
      const total = Number(key.split(":").at(-1));
      return indexes.size === total;
    }).length;
  }
}

function routeCandidateId(route: ScheduledRoute): string {
  return route.stages
    .map((stage) => `${stage.workerId}:${stage.deploymentId}:${stage.modelDigest}:${stage.stageIndex}`)
    .join("|");
}

function executionRouteKind(
  route: ScheduledRoute,
  workerById: ReadonlyMap<string, StoredWorker>,
  originWorkerId: string | undefined,
): ExecutionRouteCandidate<ScheduledRoute>["kind"] {
  if (route.routeClass === "pipeline") return "distributed-pipeline";
  const stage = route.stages.length === 1 ? route.stages[0] : undefined;
  if (!stage) return "remote-replica";
  if (stage.workerId === originWorkerId) return "local-complete";
  const worker = workerById.get(stage.workerId);
  const deployment = worker?.capabilities.deployments.find(
    (candidate) => candidate.deploymentId === stage.deploymentId,
  );
  return deployment?.internalPipeline?.stageCount === 1
    ? "local-complete"
    : "remote-replica";
}

function routePolicyRejections(
  route: ScheduledRoute,
  workerById: ReadonlyMap<string, StoredWorker>,
  options: SchedulerOptions,
): ExecutionRouteReasonCode[] {
  const policy = options.routePolicy;
  if (!policy) return [];
  const workers = route.stages
    .map((stage) => workerById.get(stage.workerId))
    .filter((worker): worker is StoredWorker => worker !== undefined);
  const reasons: ExecutionRouteReasonCode[] = [];
  if (
    policy.requireTrustedIdentity
    && workers.some((worker) => !workerHasTrustedIdentity(worker))
  ) {
    reasons.push("candidate_trust_rejected");
  }
  const boundaryWorkers = route.stages.length === 0
    ? []
    : [route.stages[0]!, route.stages.at(-1)!]
      .map((stage) => workerById.get(stage.workerId))
      .filter((worker): worker is StoredWorker => worker !== undefined);
  if (policy.requireTrustedBoundaryIdentity && boundaryWorkers.some((worker) => !workerHasTrustedIdentity(worker))) {
    reasons.push("candidate_boundary_trust_rejected");
  }
  if (policy.pinnedBoundaryIdentityIds && boundaryWorkers.some(
    (worker) => !worker.identityId
      || !policy.pinnedBoundaryIdentityIds!.has(worker.identityId)
      || identityIdIsAmbiguous(worker, workerById),
  )) {
    reasons.push("candidate_boundary_pin_rejected");
  }
  if (
    policy.residencyRegion
    && workers.some((worker) => worker.capabilities.region !== policy.residencyRegion)
  ) {
    reasons.push("candidate_residency_rejected");
  }
  if (
    policy.excludedFailureDomainIds
    && workers.some(
      (worker) => worker.identityId && policy.excludedFailureDomainIds!.has(worker.identityId),
    )
  ) {
    reasons.push("candidate_failure_domain_rejected");
  }
  if (
    policy.maxNormalizedCost !== undefined
    && route.score > policy.maxNormalizedCost
  ) {
    reasons.push("candidate_cost_exceeded");
  }
  if (policy.requireSettlementEvidence && route.stages.some((stage) => {
    const worker = workerById.get(stage.workerId);
    const deployment = worker?.capabilities.deployments.find((candidate) => candidate.deploymentId === stage.deploymentId);
    return !worker || !deployment || !nativeReplicaCanSettle(worker, deployment, options.now ?? Date.now())
      || (policy.requireGpuStages === true && !deploymentRunsOnGpu(deployment));
  })) {
    reasons.push("candidate_evidence_missing");
  }
  return reasons;
}

/**
 * Pins name an identity id without its kind. If schedulable workers of two
 * different kinds share that id, neither can prove it is the pinned one, so
 * the pin fails closed.
 */
function identityIdIsAmbiguous(
  worker: StoredWorker,
  workerById: ReadonlyMap<string, StoredWorker>,
): boolean {
  for (const other of workerById.values()) {
    if (other.identityId === worker.identityId && other.identityKind !== worker.identityKind) return true;
  }
  return false;
}

function fitsMemory(worker: StoredWorker, deployment: ModelDeployment, now: number): boolean {
  // The managed cell advertises the sum of *usable* memory on its actual
  // stages. Each node already deducted its own reserve before placement.
  if (worker.identityKind === "cell" && workerHasTrustedIdentity(worker) && deployment.internalPipeline
      && deployment.adapter === "mycellios-pipeline" && deployment.verificationState === "verified") {
    return worker.capabilities.gpus.some(gpu => gpu.id === "cell-aggregate" && gpu.vendor === "mycellios"
      && gpu.physicalVramMb === 0 && Math.min(gpu.offeredVramMb, gpu.freeOfferedVramMb) >= deployment.peakVramMb);
  }
  if (isWholeAdapter(deployment.adapter) && deployment.execution?.backend === "cpu") {
    const ram = worker.capabilities.hostMemory;
    return !!ram && isFreshHostMemory(ram, now / 1000)
      && Math.min(ram.offeredBytes ?? 0, ram.availableBytes) >= deployment.peakVramMb * 1024 ** 2;
  }
  return worker.capabilities.gpus.some(gpu => safeVramBudget(gpu.offeredVramMb) >= deployment.peakVramMb
    && gpu.freeOfferedVramMb >= deployment.peakVramMb);
}

const NATIVE_REPLICA_ADAPTERS = new Set(["kokoro", "transcription", "embedding"]);

/** Native replicas settle only with fresh qualification bound to this worker and build. */
function deploymentRunsOnGpu(deployment: ModelDeployment): boolean {
  const stages = deployment.execution?.stages ?? [];
  return stages.length > 0 && stages.every((stage) => stage.deviceType === "gpu");
}

function nativeReplicaCanSettle(worker: StoredWorker, deployment: ModelDeployment, now: number): boolean {
  if (isWholeAdapter(deployment.adapter)) return replicaApproval(worker, deployment, true) !== null;
  if (!NATIVE_REPLICA_ADAPTERS.has(deployment.adapter)) return true;
  const evidence = deployment.nativeReplicaEvidence;
  return deployment.verificationState === "verified" && evidence !== undefined
    && evidence.workerId === worker.id && evidence.deploymentId === deployment.deploymentId
    && evidence.model === deployment.model && evidence.modelDigest === deployment.modelDigest
    && evidence.activationId === deployment.activationId
    && evidence.buildSourceId === worker.capabilities.buildIdentity?.sourceId
    && evidence.observedAt <= now && now - evidence.observedAt <= DEPLOYMENT_CANARY_MAXIMUM_AGE_MS;
}

function workerHasTrustedIdentity(worker: StoredWorker): boolean {
  return (worker.identityKind === "device" || worker.identityKind === "cell") && worker.identityId !== null;
}

function estimatedRouteServiceMs(
  route: ScheduledRoute,
  workerById: ReadonlyMap<string, StoredWorker>,
  request: ChatCompletionRequest,
  claimsFor: (workerId: string, deployment: ModelDeployment) => { ttftMs: number; tokensPerSecond: number },
): number {
  const deployments = route.stages.flatMap((stage) => {
    const worker = workerById.get(stage.workerId);
    const deployment = worker?.capabilities.deployments.find(
      (candidate) => candidate.deploymentId === stage.deploymentId,
    );
    return deployment ? [{ deployment, claims: claimsFor(stage.workerId, deployment) }] : [];
  });
  if (deployments.length !== route.stages.length) return Number.POSITIVE_INFINITY;
  const outputTokens = request.max_tokens ?? 256;
  const ttftMs = deployments.reduce((total, { claims }) => total + claims.ttftMs, 0);
  const generationMs = Math.max(
    ...deployments.map(({ deployment, claims }) => isDecisionDeployment(deployment) ? 0 : outputTokens / claims.tokensPerSecond * 1_000),
  );
  return ttftMs + generationMs;
}

function decisionRecord(
  decision: ExecutionRouteDecision<ScheduledRoute>,
  standbys: readonly ScheduledRoute[],
): ExecutionRouteDecisionRecord {
  const compact = (
    selection: NonNullable<ExecutionRouteDecision<ScheduledRoute>["selected"]>,
  ) => ({
    candidateId: selection.candidateId,
    kind: selection.kind,
    score: selection.score,
    nodeCount: selection.nodeCount,
    reason: selection.reason,
  });
  return {
    recommendation: decision.recommendation ? compact(decision.recommendation) : null,
    selected: decision.selected ? compact(decision.selected) : null,
    selectedKind: decision.selectedKind,
    fallbacks: decision.fallbacks.map(compact),
    standbys: standbys.map((route) => {
      const candidateId = routeCandidateId(route);
      const evaluation = decision.evaluations.find(
        (candidate) => candidate.candidateId === candidateId,
      );
      return {
        candidateId,
        kind: evaluation?.kind ?? (route.routeClass === "pipeline"
          ? "distributed-pipeline"
          : "remote-replica"),
        compatibility: "exact-model-revision-and-stage-contract" as const,
        stageCount: route.stages.length,
        modelDigests: [...new Set(route.stages.map((stage) => stage.modelDigest))],
      };
    }),
    reasons: [...decision.reasons],
    evaluations: decision.evaluations.map((evaluation) => ({
      ...evaluation,
      reasons: [...evaluation.reasons],
    })),
  };
}
