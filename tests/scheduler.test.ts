import { mapAsync } from "../src/core/async-collections.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NANO_TRANSCRIPTION_MODEL, NANO_TRANSCRIPTION_DIGEST } from "../src/contracts/transcription.js";
import { createNativeReplicaEvidence } from "../src/contracts/native-replica-evidence.js";
import type { ChatCompletionRequest } from "../src/contracts/types.js";
import { Scheduler } from "../src/scheduler/scheduler.js";
import { MeshDatabase } from "../src/storage/database.js";
import { MeshStore } from "../src/storage/store.js";
import { addWorker } from "./helpers.js";

const request: ChatCompletionRequest = {
  model: "distributed-small",
  messages: [{ role: "user", content: "hola" }],
  max_tokens: 200,
  workload_class: "interactive",
  preferred_region: "es-mad",
  deadline_ms: 60_000,
};

describe("multi-objective scheduler", () => {
  let database: MeshDatabase;
  let store: MeshStore;
  let scheduler: Scheduler;

  beforeEach(async () => {
    database = (await MeshDatabase.open(":memory:"));
    store = new MeshStore(database);
    scheduler = new Scheduler(store);
  });

  afterEach(async () => (await database.close()));

  it("prefers only a connected and currently qualified Nano deployment", async () => {
    const w = await addWorker(store, { id: "nano", model: NANO_TRANSCRIPTION_MODEL,
      modelDigest: NANO_TRANSCRIPTION_DIGEST });
    const d = w.capabilities.deployments[0]!;
    const now = Date.now(), session = "nano-session";
    const digest = NANO_TRANSCRIPTION_DIGEST;
    const sha = (digit: number) => "sha256:" + String(digit).repeat(64);
    w.capabilities.buildIdentity = { schema: "mycellios-native-build-provenance/1", version: "test", sourceId: digest };
    d.adapter = "transcription";
    d.activationId = "nano-activation";
    d.execution = { deviceType: "gpu", deviceName: "test", backend: "cuda", precision: "q8_0", fallback: false,
      stages: [{ nodeId: "gpu-node", stageIndex: 0, layerStart: 0, layerEnd: 1,
        deviceType: "gpu", deviceName: "test", backend: "cuda", precision: "q8_0", fallback: false }] };
    vi.spyOn(store, "listSchedulableWorkers").mockResolvedValue([w]);
    expect(await scheduler.hasQualifiedNanoTranscription(() => session, now)).toBe(false);
    d.verificationState = "verified";
    d.nativeReplicaEvidence = createNativeReplicaEvidence({
      schema: "mycellios-native-replica-qualification/1", workerId: w.id, sessionId: session,
      deploymentId: d.deploymentId, activationId: d.activationId, model: d.model, modelDigest: digest,
      buildSourceId: digest, physicalNodeId: "gpu-node", responseKind: "transcription", challengeId: "nano-challenge",
      promptDigest: digest, issuedAt: now - 10, observedAt: now,
      samples: [1, 2, 3].map(n => ({ jobId: "job-" + n, receiptId: sha(n), traceDigest: digest,
        resultDigest: digest, inputTokens: 1, outputTokens: 0, completedAt: now })),
    });
    expect(await scheduler.hasQualifiedNanoTranscription(() => session, now)).toBe(true);
    expect(await scheduler.hasQualifiedNanoTranscription(() => "different-session", now)).toBe(false);
    expect(await scheduler.hasQualifiedNanoTranscription(() => null, now)).toBe(false);
  });

  it("selects an eligible regional replica and enforces the offered VRAM budget", async () => {
    const tooSmall = (await addWorker(store, {
      id: "small",
      offeredVramMb: 4_096,
      peakVramMb: 3_600,
      tokensPerSecond: 100,
    }));
    const eligible = (await addWorker(store, {
      id: "eligible",
      offeredVramMb: 4_096,
      peakVramMb: 3_000,
      tokensPerSecond: 20,
    }));
    const route = (await scheduler.selectRoute(request, "session", {
      connectedWorkerIds: new Set([tooSmall.id, eligible.id]),
    }));
    expect(route?.stages[0]?.workerId).toBe(eligible.id);
  });

  it("classifies a proven request-origin worker as local-complete", async () => {
    const local = (await addWorker(store, { id: "origin-worker", tokensPerSecond: 30 }));
    const remote = (await addWorker(store, { id: "remote-worker", tokensPerSecond: 10 }));
    const decision = (await scheduler.selectExecutionRouteDecision(request, "local-session", {
      connectedWorkerIds: new Set([local.id, remote.id]),
      originWorkerId: local.id,
    }));

    expect(decision.selected).toMatchObject({
      kind: "local-complete",
      route: { stages: [{ workerId: local.id }] },
    });
    expect(decision.fallbacks[0]).toMatchObject({ kind: "remote-replica" });
  });

  it("classifies a deployed one-stage native cell as local-complete without caller hints", async () => {
    const local = (await addWorker(store, {
      id: "native-one-stage",
      internalPipeline: { stageCount: 1, boundaries: [0, 28] },
    }));
    const decision = (await scheduler.selectExecutionRouteDecision(request, "native-local", {
      connectedWorkerIds: new Set([local.id]),
    }));
    expect(decision.selected?.kind).toBe("local-complete");
    expect(await scheduler.listAvailableModels({ connectedWorkerIds: new Set([local.id]) }))
      .toEqual([{ id: request.model, replicas: 1, pipelines: 0, contextLimit: 8192 }]);
  });

  it("reuses a healthy session route", async () => {
    const first = (await addWorker(store, { id: "first", tokensPerSecond: 10 }));
    const second = (await addWorker(store, { id: "second", tokensPerSecond: 30 }));
    const pinned = {
      routeClass: "replica" as const,
      model: request.model,
      region: first.capabilities.region,
      stages: [
        {
          workerId: first.id,
          deploymentId: first.capabilities.deployments[0]!.deploymentId,
          modelDigest: first.capabilities.deployments[0]!.modelDigest,
          stageIndex: 0,
          score: 1,
        },
      ],
      score: 1,
      affinityHit: false,
    };
    (await store.saveSession("session", request.model, pinned));
    const route = (await scheduler.selectRoute(request, "session", {
      connectedWorkerIds: new Set([first.id, second.id]),
    }));
    expect(route?.stages[0]?.workerId).toBe(first.id);
    expect(route?.affinityHit).toBe(true);
  });

  it("reports a distributed cell as a pipeline instead of a whole-model replica", async () => {
    const cell = (await addWorker(store, {
      id: "distributed-cell",
      internalPipeline: { stageCount: 2, boundaries: [0, 14, 28] },
    }));
    const models = (await scheduler.listAvailableModels({ connectedWorkerIds: new Set([cell.id]) }));
    expect(models).toEqual([{ id: "distributed-small", replicas: 0, pipelines: 1, contextLimit: 8192 }]);
    expect((await scheduler.selectRoute(request, "cell-route"))?.routeClass).toBe("replica");
  });

  it("advertises an output budget a slow internal pipeline can serve before the deadline", async () => {
    await addWorker(store, {
      id: "slow-text-pipeline",
      internalPipeline: { stageCount: 2, boundaries: [0, 14, 28] },
      tokensPerSecond: 1.637,
      ttftMs: 990,
    });
    const chatRequest = { ...request, deadline_ms: 120_000 };
    const outputBudget = { requestTimeoutMs: chatRequest.deadline_ms };
    const [model] = await scheduler.listAvailableModels({}, outputBudget);
    expect(model).toMatchObject({ id: request.model, maxOutputTokens: 96 });
    expect(await scheduler.selectRoute({ ...chatRequest, max_tokens: 384 }, "too-long")).toBeNull();
    expect(await scheduler.selectRoute({ ...chatRequest, max_tokens: model!.maxOutputTokens! }, "fits")).not.toBeNull();

    await addWorker(store, { id: "full-model", tokensPerSecond: 50 });
    const [withReplica] = await scheduler.listAvailableModels({}, outputBudget);
    expect(withReplica).not.toHaveProperty("maxOutputTokens");
  });

  it("withdraws an internal pipeline while one of its physical stages is disconnected", async () => {
    const physical = (await addWorker(store, {
      id: "physical-stage",
      model: "unrelated-model",
      distributedExecutor: {
        protocol: "gdlp-worker-tunnel/2",
        nodeId: "desktop-stage",
        stageHost: "desktop-stage.relay",
        stagePort: 43110,
        runtime: "python-safetensors",
        computeMode: "gpu-only",
        cpuEligible: false,
      },
    }));
    const cell = (await addWorker(store, {
      id: "dependent-cell",
      internalPipeline: { stageCount: 2, boundaries: [0, 14, 28] },
      execution: {
        deviceType: "gpu",
        backend: "cuda",
        deviceName: "Distributed GPU pipeline",
        precision: "float16",
        fallback: false,
        stages: [{
          nodeId: "desktop-stage",
          stageIndex: 0,
          layerStart: 0,
          layerEnd: 28,
          deviceType: "gpu",
          backend: "cuda",
          deviceName: "Physical GPU",
          precision: "float16",
          fallback: false,
        }],
      },
    }));

    expect((await scheduler.listAvailableModels({
      connectedWorkerIds: new Set([physical.id, cell.id]),
    })).find((model) => model.id === "distributed-small")).toEqual({
      id: "distributed-small",
      replicas: 0,
      pipelines: 1,
      contextLimit: 8192,
    });
    expect((await scheduler.listAvailableModels({
      connectedWorkerIds: new Set([cell.id]),
    })).find((model) => model.id === "distributed-small")).toBeUndefined();
  });

  it("preplans disjoint standbys with the exact primary model revision", async () => {
    const primary = (await addWorker(store, {
      id: "primary",
      modelDigest: "sha256:revision-a",
      tokensPerSecond: 50,
    }));
    const incompatible = (await addWorker(store, {
      id: "incompatible",
      modelDigest: "sha256:revision-b",
      tokensPerSecond: 40,
    }));
    const standbyOne = (await addWorker(store, {
      id: "standby-one",
      modelDigest: "sha256:revision-a",
      tokensPerSecond: 30,
    }));
    const standbyTwo = (await addWorker(store, {
      id: "standby-two",
      modelDigest: "sha256:revision-a",
      tokensPerSecond: 20,
    }));
    const workers = [primary, incompatible, standbyOne, standbyTwo];

    const plan = (await scheduler.selectRoutePlan(request, "route-plan-session", {
      connectedWorkerIds: new Set(workers.map((worker) => worker.id)),
      maxStandbyRoutes: 2,
    }));

    expect(plan?.primary.stages[0]?.workerId).toBe(primary.id);
    expect(plan?.standbys.map((route) => route.stages[0]?.workerId)).toEqual([
      standbyOne.id,
      standbyTwo.id,
    ]);
    expect(plan?.standbys.every(
      (route) => route.stages[0]?.modelDigest === plan.primary.stages[0]?.modelDigest,
    )).toBe(true);
    expect(plan?.decision).toMatchObject({
      recommendation: { kind: "remote-replica" },
      selected: { kind: "remote-replica", reason: "selected_best_service" },
      selectedKind: "remote-replica",
      reasons: ["selected_best_service"],
    });
    expect(plan?.decision.fallbacks.length).toBeGreaterThanOrEqual(2);
    expect(plan?.decision.standbys).toEqual([
      expect.objectContaining({
        candidateId: expect.stringContaining(standbyOne.id),
        kind: "remote-replica",
        compatibility: "exact-model-revision-and-stage-contract",
        stageCount: 1,
        modelDigests: ["sha256:revision-a"],
      }),
      expect.objectContaining({
        candidateId: expect.stringContaining(standbyTwo.id),
        compatibility: "exact-model-revision-and-stage-contract",
      }),
    ]);
    const plannedWorkers = [plan!.primary, ...plan!.standbys]
      .flatMap((route) => route.stages.map((stage) => stage.workerId));
    expect(new Set(plannedWorkers).size).toBe(plannedWorkers.length);
  });

  it("constructs a complete regional pipeline without reusing a worker", async () => {
    const workers = (await mapAsync([0, 1, 2], async (index) =>
      (await addWorker(store, {
        id: `stage-${index}`,
        model: "large-model",
        mode: "pipeline",
        offeredVramMb: 12_288,
        peakVramMb: 7_000,
        stage: { index, total: 3, layerStart: index * 10, layerEnd: index * 10 + 9 },
      })),
    ));
    const route = (await scheduler.selectRoute(
      { ...request, model: "large-model" },
      "pipeline-session",
      { connectedWorkerIds: new Set(workers.map((worker) => worker.id)), allowPipeline: true },
    ));
    expect(route?.routeClass).toBe("pipeline");
    expect(route?.stages).toHaveLength(3);
    expect(new Set(route?.stages.map((stage) => stage.workerId)).size).toBe(3);
  });

  it("keeps the smallest SLO-valid pipeline and excludes a slower extra node", async () => {
    const twoStage = (await mapAsync([0, 1], async (index) => (await addWorker(store, {
      id: `small-cell-${index}`,
      model: "cell-choice-model",
      modelDigest: "sha256:cell-choice",
      mode: "pipeline",
      tokensPerSecond: 20,
      ttftMs: 100,
      stage: { index, total: 2, layerStart: index * 15, layerEnd: (index + 1) * 15 },
    }))));
    const threeStage = (await mapAsync([0, 1, 2], async (index) => (await addWorker(store, {
      id: `slow-large-cell-${index}`,
      model: "cell-choice-model",
      modelDigest: "sha256:cell-choice",
      mode: "pipeline",
      tokensPerSecond: 100,
      ttftMs: index === 2 ? 70_000 : 100,
      stage: { index, total: 3, layerStart: index * 10, layerEnd: (index + 1) * 10 },
    }))));
    const workers = [...twoStage, ...threeStage];
    const decision = (await scheduler.selectExecutionRouteDecision(
      { ...request, model: "cell-choice-model" },
      "minimum-cell",
      {
        connectedWorkerIds: new Set(workers.map((worker) => worker.id)),
        allowPipeline: true,
      },
    ));

    expect(decision.selected?.kind).toBe("distributed-pipeline");
    expect(decision.selected?.route.stages).toHaveLength(2);
    expect(decision.evaluations.find((candidate) => candidate.nodeCount === 3)).toMatchObject({
      eligible: false,
      reasons: ["candidate_slo_exceeded"],
    });
  });

  it("keeps an interactive pipeline co-located instead of taking a faster WAN stage", async () => {
    const root = (await addWorker(store, {
      id: "colocated-root",
      model: "locality-model",
      modelDigest: "sha256:locality",
      mode: "pipeline",
      region: "es-mad",
      stage: { index: 0, total: 2, layerStart: 0, layerEnd: 15 },
    }));
    const localTail = (await addWorker(store, {
      id: "colocated-tail",
      model: "locality-model",
      modelDigest: "sha256:locality",
      mode: "pipeline",
      region: "es-mad",
      tokensPerSecond: 10,
      stage: { index: 1, total: 2, layerStart: 15, layerEnd: 30 },
    }));
    const wanTail = (await addWorker(store, {
      id: "wan-tail",
      model: "locality-model",
      modelDigest: "sha256:locality",
      mode: "pipeline",
      region: "us-east",
      tokensPerSecond: 100,
      stage: { index: 1, total: 2, layerStart: 15, layerEnd: 30 },
    }));
    const route = (await scheduler.selectRoute(
      { ...request, model: "locality-model", workload_class: "interactive" },
      "co-located-route",
      {
        connectedWorkerIds: new Set([root.id, localTail.id, wanTail.id]),
        allowPipeline: true,
      },
    ));
    expect(route?.stages.map((stage) => stage.workerId)).toEqual([root.id, localTail.id]);
  });

  it("fails closed for a physical pipeline until every forward and return link is measured", async () => {
    const observations = [
      measuredLink("node-0", "node-1", 14, 800),
      measuredLink("node-1", "node-2", 18, 700),
    ];
    scheduler = new Scheduler(store, {
      runtimeLinkObservations: () => observations,
      strictRuntimeLinks: true,
    });
    const workers = (await mapAsync([0, 1, 2], async (index) =>
      (await addWorker(store, {
        id: `measured-stage-${index}`,
        model: "measured-model",
        mode: "pipeline",
        stage: { index, total: 3, layerStart: index * 10, layerEnd: index * 10 + 10 },
        distributedExecutor: {
          protocol: "gdlp-worker-tunnel/2",
          nodeId: `node-${index}`,
          stageHost: `node-${index}.relay`,
          stagePort: 43_100 + index,
          runtime: "python-safetensors",
          computeMode: "gpu-only",
          cpuEligible: false,
        },
      })),
    ));
    const routeInput = { ...request, model: "measured-model" };
    const options = {
      connectedWorkerIds: new Set(workers.map((worker) => worker.id)),
      allowPipeline: true,
    };

    expect((await scheduler.selectRoute(routeInput, "missing-return", options))).toBeNull();
    observations.push(measuredLink("node-2", "node-0", 16, 750));
    expect((await scheduler.selectRoute(routeInput, "complete-cycle", options))?.stages).toHaveLength(3);
    observations[0]!.validUntil = Date.now() - 1;
    expect((await scheduler.selectRoute(routeInput, "expired-forward", options))).toBeNull();
    observations[0]!.validUntil = Date.now() + 60_000;
    observations[0]!.successfulSamples = 2;
    observations[0]!.confidence = 0.5;
    expect((await scheduler.selectRoute(routeInput, "low-confidence-forward", options))).toBeNull();
  });

  it("routes interactive and batch traffic with different latency objectives", async () => {
    const lowTtft = (await addWorker(store, {
      id: "low-ttft",
      ttftMs: 100,
      tokensPerSecond: 10,
    }));
    const highThroughput = (await addWorker(store, {
      id: "high-throughput",
      ttftMs: 5_000,
      tokensPerSecond: 100,
    }));
    const connectedWorkerIds = new Set([lowTtft.id, highThroughput.id]);

    expect((await scheduler.selectRoute(
      { ...request, workload_class: "interactive" },
      "interactive-objective",
      { connectedWorkerIds },
    ))?.stages[0]?.workerId).toBe(lowTtft.id);
    expect((await scheduler.selectRoute(
      { ...request, workload_class: "batch" },
      "throughput-objective",
      { connectedWorkerIds },
    ))?.stages[0]?.workerId).toBe(highThroughput.id);
  });

  it("applies trust, residency and failure-domain constraints with stable reasons", async () => {
    const untrusted = (await addWorker(store, { id: "untrusted", tokensPerSecond: 100, trusted: false }));
    const wrongRegion = (await addWorker(store, {
      id: "wrong-region",
      region: "us-east",
      tokensPerSecond: 80,
      identity: { kind: "device", id: "domain-wrong-region" },
    }));
    const excluded = (await addWorker(store, {
      id: "excluded-domain",
      tokensPerSecond: 60,
      identity: { kind: "device", id: "domain-excluded" },
    }));
    const eligible = (await addWorker(store, {
      id: "eligible-policy",
      tokensPerSecond: 20,
      identity: { kind: "device", id: "domain-eligible" },
    }));
    const decision = (await scheduler.selectExecutionRouteDecision(request, "policy-session", {
      connectedWorkerIds: new Set([untrusted.id, wrongRegion.id, excluded.id, eligible.id]),
      routePolicy: {
        requireTrustedIdentity: true,
        residencyRegion: "es-mad",
        excludedFailureDomainIds: new Set(["domain-excluded"]),
      },
    }));

    expect(decision.selected?.route.stages[0]?.workerId).toBe(eligible.id);
    const reasonsFor = (workerId: string) => decision.evaluations.find(
      (evaluation) => evaluation.candidateId.includes(workerId),
    )?.reasons;
    expect(reasonsFor(untrusted.id)).toContain("candidate_trust_rejected");
    expect(reasonsFor(wrongRegion.id)).toContain("candidate_residency_rejected");
    expect(reasonsFor(excluded.id)).toContain("candidate_failure_domain_rejected");
  });

  it("pins sensitive edges by default while trusted-only also rejects an anonymous middle stage", async () => {
    const stages = [
      (await addWorker(store, { id: "edge-first", model: "private-model", mode: "pipeline",
        stage: { index: 0, total: 3, layerStart: 0, layerEnd: 10 } })),
      (await addWorker(store, { id: "middle-anonymous", model: "private-model", mode: "pipeline", trusted: false,
        stage: { index: 1, total: 3, layerStart: 10, layerEnd: 20 } })),
      (await addWorker(store, { id: "edge-last", model: "private-model", mode: "pipeline",
        stage: { index: 2, total: 3, layerStart: 20, layerEnd: 30 } })),
    ];
    const connectedWorkerIds = new Set(stages.map(({ id }) => id));
    const boundaryOnly = (await scheduler.selectExecutionRouteDecision(
      { ...request, model: "private-model" }, "boundary-only",
      { connectedWorkerIds, allowPipeline: true, routePolicy: { requireTrustedBoundaryIdentity: true } },
    ));
    expect(boundaryOnly.selected?.route.stages).toHaveLength(3);

    const trustedOnly = (await scheduler.selectExecutionRouteDecision(
      { ...request, model: "private-model" }, "trusted-only",
      { connectedWorkerIds, allowPipeline: true, routePolicy: {
        requireTrustedBoundaryIdentity: true,
        requireTrustedIdentity: true,
      } },
    ));
    expect(trustedOnly.selected).toBeNull();
    expect(trustedOnly.reasons).toContain("candidate_trust_rejected");

    const wrongPins = (await scheduler.selectExecutionRouteDecision(
      { ...request, model: "private-model" }, "wrong-pins",
      { connectedWorkerIds, allowPipeline: true, routePolicy: {
        requireTrustedBoundaryIdentity: true,
        pinnedBoundaryIdentityIds: new Set(["test-edge-first"]),
      } },
    ));
    expect(wrongPins.selected).toBeNull();
    expect(wrongPins.reasons).toContain("candidate_boundary_pin_rejected");
  });

  it("rejects routes outside the request SLO or normalized cost ceiling", async () => {
    const slow = (await addWorker(store, {
      id: "slow-slo",
      ttftMs: 70_000,
      tokensPerSecond: 1,
    }));
    const connectedWorkerIds = new Set([slow.id]);
    const slo = (await scheduler.selectExecutionRouteDecision(request, "slo-session", {
      connectedWorkerIds,
    }));
    expect(slo.selectedKind).toBe("unavailable");
    expect(slo.reasons).toContain("candidate_slo_exceeded");

    const cost = (await scheduler.selectExecutionRouteDecision(
      { ...request, deadline_ms: 600_000 },
      "cost-session",
      { connectedWorkerIds, routePolicy: { maxNormalizedCost: 0 } },
    ));
    expect(cost.selectedKind).toBe("unavailable");
    expect(cost.reasons).toContain("candidate_cost_exceeded");
  });

  it("drops KV affinity when its route is saturated and a free route exists", async () => {
    const pinned = (await addWorker(store, {
      id: "affinity-saturated",
      maxConcurrency: 4,
      tokensPerSecond: 50,
    }));
    const available = (await addWorker(store, {
      id: "affinity-free",
      maxConcurrency: 4,
      tokensPerSecond: 20,
    }));
    const pinnedRoute = (await scheduler.selectRoute(request, "saturation-session", {
      connectedWorkerIds: new Set([pinned.id]),
    }))!;
    (await store.saveSession("saturation-session", request.model, pinnedRoute));
    for (let index = 0; index < 3; index += 1) {
      const job = (await store.createJob({
        id: `saturated-${index}`,
        sessionId: `saturated-session-${index}`,
        model: request.model,
        workloadClass: "interactive",
        deadlineAt: Date.now() + 60_000,
      }));
      (await store.setJobRoute(job.id, pinnedRoute, `lease-${index}`));
    }

    const selected = (await scheduler.selectRoute(request, "saturation-session", {
      connectedWorkerIds: new Set([pinned.id, available.id]),
    }));
    expect(selected?.stages[0]?.workerId).toBe(available.id);
    expect(selected?.affinityHit).toBe(false);
  });

  it("does not select stale or disconnected workers", async () => {
    const worker = (await addWorker(store, { id: "stale" }));
    const route = (await scheduler.selectRoute(request, "session", {
      connectedWorkerIds: new Set(),
      now: Date.now(),
    }));
    expect(worker.status).toBe("online");
    expect(route).toBeNull();
  });

  it("rejects a request that cannot fit in the deployment context window", async () => {
    const worker = (await addWorker(store, { id: "short-context", contextLimit: 128 }));
    const route = (await scheduler.selectRoute(
      { ...request, max_tokens: 120, messages: [{ role: "user", content: "x".repeat(100) }] },
      "context-session",
      { connectedWorkerIds: new Set([worker.id]) },
    ));
    expect(route).toBeNull();
    const decision = (await scheduler.selectExecutionRouteDecision(
      { ...request, max_tokens: 120, messages: [{ role: "user", content: "x".repeat(100) }] },
      "context-decision",
      { connectedWorkerIds: new Set([worker.id]) },
    ));
    expect(decision.reasons).toContain("candidate_context_exceeded");
  });

  it("reports queue exhaustion instead of collapsing it into no capacity detail", async () => {
    const worker = (await addWorker(store, { id: "queue-full", maxConcurrency: 1 }));
    const initial = (await scheduler.selectRoute(request, "queue-initial", {
      connectedWorkerIds: new Set([worker.id]),
    }))!;
    const job = (await store.createJob({
      id: "queue-blocker",
      sessionId: "queue-blocker-session",
      model: request.model,
      workloadClass: "interactive",
      deadlineAt: Date.now() + 60_000,
    }));
    expect(await store.setJobRoute(job.id, initial, "queue-blocker-lease")).toBe(job.deadlineAt);

    const decision = (await scheduler.selectExecutionRouteDecision(request, "queue-rejected", {
      connectedWorkerIds: new Set([worker.id]),
    }));
    expect(decision.selectedKind).toBe("unavailable");
    expect(decision.reasons).toContain("candidate_capacity_exhausted");
  });

  it("does not return a dispatch deadline for a cancelled job", async () => {
    const worker = await addWorker(store, { id: "cancelled-before-dispatch" });
    const route = await scheduler.selectRoute(request, "cancelled-session", {
      connectedWorkerIds: new Set([worker.id]),
    });
    expect(route).not.toBeNull();
    const job = await store.createJob({
      id: "cancelled-job",
      sessionId: "cancelled-session",
      model: request.model,
      workloadClass: "interactive",
      deadlineAt: Date.now() + 60_000,
    });
    await store.setJobStatus(job.id, "cancelled");

    expect(await store.setJobRoute(job.id, route!, "stale-lease")).toBeNull();
    expect(await store.getJob(job.id)).toMatchObject({ status: "cancelled", leaseId: null });
  });
});

function measuredLink(
  fromNodeId: string,
  toNodeId: string,
  rttP95Ms: number,
  goodputMbpsP50: number,
) {
  const measuredAt = Date.now();
  return {
    fromNodeId,
    toNodeId,
    measuredAt,
    validUntil: measuredAt + 60_000,
    rttP50Ms: rttP95Ms * 0.75,
    rttP95Ms,
    jitterP95Ms: rttP95Ms * 0.1,
    goodputMbpsP50,
    successfulSamples: 7,
    failedSamples: 0,
    availability: 1,
    confidence: 1,
  };
}
