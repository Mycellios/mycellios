import type { AutoDistributionConfig } from "../distribution/auto-distribute.js";
import { parseAutoDistributionConfig } from "../distribution/auto-distribute.js";
import type { LaunchAgent } from "../distribution/launch-supervisor.js";
import type { PythonPipelineLaunchDescription } from "../distribution/python-launcher.js";
import { WorkerTunnelLaunchAgent } from "../distribution/worker-tunnel-launch-agent.js";
import type { StoredRequestedModel, StoredWorker } from "../storage/store.js";
import { deriveDecodeScales } from "../distribution/node-scale.js";
import type { WorkerHub } from "./worker-hub.js";
import type { DynamicActivationSnapshot } from "./model-activation-manager.js";
import {
  selectPreferredRuntimeLinkObservation,
  type RuntimeLinkObservation,
} from "./runtime-link-observations.js";
import {
  plannerScalesFromCoordinatorEvidence,
  type PlannerPerformanceScales,
} from "../performance/runtime-profile.js";
import type { EngineActivationAuthority } from "./engine-activation-authority.js";
import { sha256CanonicalEvidence } from "../core/json.js";
import { requireEligibleEngineRuntimeProfile } from "../contracts/engine-runtime-profile.js";
import { llamaCppStageTarget, supportsCurrentNativeLaunch } from "../contracts/native-launch-compatibility.js";
import { denseHostAdmissionAllows } from "./dense-host-admission.js";
import { hostMemoryObservationSchema, isFreshHostMemory } from "../contracts/host-memory.js";

interface ConnectedExecutor {
  worker: StoredWorker;
  executor: NonNullable<StoredWorker["capabilities"]["distributedExecutor"]>;
}

interface ProfiledConnectedExecutor extends ConnectedExecutor {
  performance: PlannerPerformanceScales;
}


/**
 * Decode throughput this worker actually measured **for this model**, or null.
 *
 * Only `measured` counts. An estimated or configured number is a guess about
 * hardware, and planning a layer split on a guess is how the planner ended up
 * trusting a constant in the first place.
 *
 * El filtro por modelo no es cosmético: los tokens por segundo dependen del
 * modelo, así que un `Math.max` sobre TODOS los despliegues del worker compara
 * medidas incomparables. Un nodo que aún conserva la medida de un modelo
 * pequeño declara un caudal altísimo, y `deriveDecodeScales` le adjudica más
 * capas del modelo grande que se está planificando. El sesgo va justo en la
 * dirección mala: premia al que midió con la carga más ligera, que es lo
 * contrario de lo que el reparto proporcional pretende.
 */
function measuredDecodeThroughput(worker: StoredWorker, modelName: string): number | null {
  const measured = worker.capabilities.deployments
    .filter((deployment) => deployment.model === modelName)
    .filter((deployment) => deployment.throughputSource === "measured")
    .map((deployment) => deployment.tokensPerSecond)
    .filter((value) => Number.isFinite(value) && value > 0);
  return measured.length === 0 ? null : Math.max(...measured);
}

/**
 * What we assume a link costs when nobody has measured it yet.
 *
 * `coordinatorRttMs` is 0 until the agent's ping probe lands (and stays 0 for
 * agents older than that probe). The previous code applied a `Math.max(0.1, …)`
 * floor, so an unmeasured pair was modelled as a 0.1 ms link — a LAN-grade
 * number that made every placement look free and hid the single largest term
 * in the cost model.
 *
 * The conservative 65 ms default prevents an unknown link from outranking a
 * measured good one. It is a planning guard, not a performance claim.
 */
const UNMEASURED_LINK_LATENCY_MS = 65;
/** Floor for a genuinely measured link, so a 0 never divides downstream. */
const MIN_LINK_LATENCY_MS = 0.1;

/**
 * One-way latency between two executors, estimated from each one's round trip
 * to the coordinator: one way a→coordinator is `rttA/2`, coordinator→b is
 * `rttB/2`, so a→b via the coordinator is `(rttA + rttB) / 2`.
 */
export function estimateLinkLatencyMs(fromRttMs: number, toRttMs: number): number {
  const measured = [fromRttMs, toRttMs].filter((rtt) => Number.isFinite(rtt) && rtt > 0);
  if (measured.length === 0) return UNMEASURED_LINK_LATENCY_MS;
  // One side measured is better than none: assume the blind side matches it
  // rather than falling back to the fleet median, which would ignore real data.
  const average = measured.reduce((sum, rtt) => sum + rtt, 0) / measured.length;
  return Math.max(MIN_LINK_LATENCY_MS, average);
}

/** A native GGUF stage must fit its selected backend. The system's free RAM
 * is a ceiling on CPU placement, never a second pool for the same weights.
 * OS free memory already excludes resident work. Only subtract reservations
 * from the offer, then intersect the result with the live ceiling. */
function llamaCppCapacityMiB(
  { worker, executor }: ConnectedExecutor,
  owner: AutoDistributionConfig["nodes"][number] | undefined,
  reserved: number,
  now: number,
): number {
  const offer = worker.capabilities.gpus.reduce((sum, gpu) => sum + gpu.offeredVramMb, 0);
  const reserve = Math.max(256, owner?.reserveMiB ?? 0);
  const ceiling = Math.min(offer, owner?.memoryMiB ?? offer);
  const available = Math.min(freeOfferedMiB(worker), ceiling - reserve);
  if (llamaCppStageTarget(executor)?.backend !== "cpu" || !worker.capabilities.hostMemory) {
    return Math.max(0, available);
  }
  const host = hostMemoryObservationSchema.safeParse(worker.capabilities.hostMemory);
  if (!host.success || !isFreshHostMemory(host.data, now / 1_000)) return 0;
  const offered = host.data.offeredBytes === undefined ? offer : Math.floor(host.data.offeredBytes / (1024 ** 2));
  const live = Math.floor(host.data.availableBytes / (1024 ** 2));
  return Math.max(0, Math.min(available, offered - reserve, live - reserve + reserved));
}

function modelExecutorCapacity(
  baseConfig: AutoDistributionConfig,
  pool: readonly ConnectedExecutor[],
  engineAuthority: EngineActivationAuthority | undefined,
  reservedMemoryByNode: Readonly<Record<string, number>>,
  activationNow: number,
) {
  const eligibleNodeIds = baseConfig.distribution.eligibleNodeIds;
  const llamaCpp = engineAuthority?.artifact?.executor === "llama-cpp"
    || baseConfig.runtime.nativeGgufSource?.executor === "llama-cpp";
  const executors = pool
    .filter(({ executor }) => eligibleNodeIds === undefined || eligibleNodeIds.includes(executor.nodeId))
    .filter(({ executor }) => {
      if (!llamaCpp) return true;
      const selected = llamaCppStageTarget(executor);
      if (!selected) return false;
      if (!engineAuthority) return true;
      const context = baseConfig.workload.contextTokens;
      return [engineAuthority.descriptor.targets, engineAuthority.certification.targets].every(targets =>
        targets.some(target => target.platform === selected.platform && target.arch === "x64"
          && target.runtimeAbi === selected.runtimeAbi && target.backend === selected.backend
          && target.quantizations.includes(engineAuthority.probe.quantization)
          && target.context.minTokens <= context && context <= target.context.maxTokens));
    });
  const stageCapacity = new Map<string, number>();
  const capacityNodes = executors.map((entry) => {
    const { worker, executor } = entry;
    if (llamaCpp) {
      const reserved = reservedMemoryByNode[executor.nodeId] ?? 0;
      const owner = baseConfig.nodes.find(node => node.id === executor.nodeId);
      const capacity = llamaCppCapacityMiB(entry, owner, reserved, activationNow);
      stageCapacity.set(executor.nodeId, capacity);
      return { id: executor.nodeId, availableVramMiB: Math.max(0, capacity - reserved) };
    }
    const memory = hostMemoryObservationSchema.safeParse(worker.capabilities.hostMemory);
    const fresh = memory.success && isFreshHostMemory(memory.data, activationNow / 1000)
      && eligiblePlannerPerformance(entry) !== null;
    return {
      id: executor.nodeId,
      availableVramMiB: Math.max(0, freeOfferedMiB(worker) - (reservedMemoryByNode[executor.nodeId] ?? 0)),
      ...(fresh ? { availableHostMemoryMiB: Math.floor(Math.min(memory.data.availableBytes, memory.data.offeredBytes ?? 0) / (1024 * 1024)) } : {}),
    };
  });
  return { capacityNodes, executors, llamaCpp, stageCapacity };
}

/** Refresh capacity without rebuilding a link graph for every catalog entry. */
export function requestedExecutorCapacitySnapshot(
  baseConfig: AutoDistributionConfig,
  requests: readonly Pick<StoredRequestedModel, "id" | "source" | "contextTokens">[],
  workers: readonly StoredWorker[],
  connectedWorkerIds: ReadonlySet<string>,
  authorities: ReadonlyMap<string, EngineActivationAuthority> | undefined,
  reservedMemoryByNode: Readonly<Record<string, number>>,
): DynamicActivationSnapshot {
  const now = Date.now();
  const pool = connectedExecutors(workers, connectedWorkerIds);
  const capacityNodesByModel = new Map(requests.map(request => {
    const config = { ...baseConfig, workload: { ...baseConfig.workload, contextTokens: request.contextTokens } };
    const { capacityNodes } = modelExecutorCapacity(config, pool, authorities?.get(request.source), reservedMemoryByNode, now);
    return [request.id, capacityNodes] as const;
  }));
  return { config: null, capacityNodes: [], capacityNodesByModel };
}

/**
 * Converts live desktop shard executors into the activation topology consumed by
 * DynamicModelActivationManager. Only connected workers count as capacity.
 */
export function buildConnectedExecutorActivationSnapshot(
  baseConfig: AutoDistributionConfig,
  workers: readonly StoredWorker[],
  connectedWorkerIds: ReadonlySet<string>,
  runtimeLinkObservations: readonly RuntimeLinkObservation[] = [],
  engineAuthority?: EngineActivationAuthority,
  reservedMemoryByNode: Readonly<Record<string, number>> = {},
  modelProfile: StoredRequestedModel["profile"] = null,
): DynamicActivationSnapshot {
  const activationNow = Date.now();
  const minimumStages = baseConfig.distribution.minimumStages;
  const { capacityNodes, executors, llamaCpp, stageCapacity } = modelExecutorCapacity(
    baseConfig, connectedExecutors(workers, connectedWorkerIds), engineAuthority, reservedMemoryByNode, activationNow,
  );
  const reservationCapacityMiBByNode: Record<string, number> = {};
  if (minimumStages > baseConfig.distribution.maximumStages) {
    return { capacityNodes, config: null, readinessDetails: [
      `The requested ${minimumStages} stages exceed the configured limit of ${baseConfig.distribution.maximumStages}.`,
    ] };
  }
  const profiledExecutors = executors.flatMap((entry) => {
    const performance = eligiblePlannerPerformance(entry);
    if (llamaCpp && (llamaCppStageTarget(entry.executor)?.backend === "cpu")
      !== (entry.executor.performanceEvidence?.profile.backend === "cpu")) return [];
    return performance ? [{ ...entry, performance }] : [];
  });
  const profiledNodeIds = new Set(
    profiledExecutors.map(({ executor }) => executor.nodeId),
  );
  const awaitingRuntime = llamaCpp || (minimumStages === 1 && executors.length > 0) ? {
    pendingEvidence: "Waiting for verified runtime measurements from the connected nodes.",
  } : {};
  const awaitingLinks = llamaCpp ? {
    pendingEvidence: "Waiting for measured links and a return path across enough nodes to fit the model.",
  } : {};
  if (profiledExecutors.length < minimumStages) {
    return {
      capacityNodes,
      config: null,
      ...awaitingRuntime,
      readinessDetails: executors.map(({ executor }) =>
        profiledNodeIds.has(executor.nodeId)
          ? `${executor.nodeId}: runtime performance verified.`
          : `${executor.nodeId}: connected; waiting for a verified runtime performance profile.`
      ),
    };
  }

  // El SEGUNDO cero del planificador. `coordinatorRttMs` ya se mide, pero
  // `decodeScale` seguía fijado a 1 aquí, así que `ProportionalComputePlanner`
  // dividía por un vector de unos y **el reparto proporcional degeneraba a
  // reparto igual**: el planificador no podía distinguir una 4090 de una
  // 1050 Ti. El planificador proporcional ya estaba escrito; lo tenía apagado
  // la telemetría que faltaba, no el diseño.
  //
  // Un nodo sin medida conserva 1 y se declara NO medido, en vez de pasar por
  // informado en silencio — el mismo criterio que `estimateLinkLatencyMs`.
  const engineProfilesByNode = new Map(profiledExecutors.flatMap(({ worker, executor }) => {
    if (!engineAuthority) return [];
    const profile = eligiblePlanningEngineProfile(
      worker,
      engineAuthority,
      baseConfig.model.publicName,
      baseConfig.workload.contextTokens,
    );
    return profile ? [[executor.nodeId, profile] as const] : [];
  }));
  const certifiedExecutors = engineAuthority
    ? profiledExecutors.filter(({ executor }) => engineProfilesByNode.has(executor.nodeId))
    : profiledExecutors;
  // Profiles are issued after a route commits. The two surviving profiles of
  // a three-stage model may meet minimumStages but cover only part of its
  // layers. A replacement still needs the approved build, measured runtime,
  // fresh links, real placement, reservations and both canary checks.
  const profiledCapacity = certifiedExecutors.map(({ executor, worker }) => {
    const id = executor.nodeId;
    return {
      memory: Math.max(0, (stageCapacity.get(id) ?? 0) - (reservedMemoryByNode[id] ?? 0)),
      availability: Math.max(0.01, Math.min(1, worker.reliability)),
      layers: Math.min(engineProfilesByNode.get(id)?.capacity.maxLayerCount ?? 0,
        baseConfig.nodes.find(n => n.id === id)?.maxStageLayers ?? Infinity),
    };
  });
  const requiredMemory = positiveProfileNumber(modelProfile, "requiredVramMiB") ?? 0;
  const requiredLayers = positiveProfileNumber(modelProfile, "totalLayers") ?? 0;
  // The cached catalog view used for admission can precede a disconnect.
  // Recheck that even the live aggregate can meet its lower bound.
  if (llamaCpp && capacityNodes.reduce((sum, node) => sum + node.availableVramMiB, 0) < requiredMemory) {
    return { capacityNodes, config: null, pendingEvidence: "Waiting for sufficient connected stage memory." };
  }
  const covered = (values: number[]) => values.sort((a, b) => b - a)
    .slice(0, baseConfig.distribution.maximumStages).reduce((sum, n) => sum + n, 0);
  const missingRole = (["head", "tail", ...(minimumStages > 2 ? ["middle"] : [])] as const).some(role =>
    !certifiedExecutors.some(({ executor }) => {
      const owner = baseConfig.nodes.find(node => node.id === executor.nodeId);
      return (!owner?.stageRoles || owner.stageRoles.some(r => r === role))
        && engineProfilesByNode.get(executor.nodeId)?.features.roles.some(r => r === role);
    }));
  const needsMoreCapacity = llamaCpp && (covered(profiledCapacity.map(n => n.memory)) < requiredMemory
    || covered(profiledCapacity.map(n => n.layers)) < requiredLayers || missingRole
    || (certifiedExecutors.length < profiledExecutors.length && requiredLayers > 0
      && availabilityShortfall(profiledCapacity, baseConfig, requiredMemory, requiredLayers) !== null));
  const engineBootstrap = engineAuthority !== undefined
    && (certifiedExecutors.length < minimumStages || needsMoreCapacity);
  const planningExecutors = engineBootstrap ? profiledExecutors : certifiedExecutors;
  const planningEngineAuthority = engineBootstrap && !llamaCpp ? undefined : engineAuthority;
  const planningEngineProfiles = engineBootstrap && !llamaCpp ? new Map<string, never>() : engineProfilesByNode;

  const decodeScales = deriveDecodeScales(planningExecutors.map(({ executor, worker }) => ({
    nodeId: executor.nodeId,
    measuredTokensPerSecond: measuredDecodeThroughput(worker, baseConfig.model.publicName),
  })));
  const decodeScaleById = new Map(
    decodeScales.scales.map((scale) => [scale.nodeId, scale]),
  );

  const nodes = planningExecutors.map(({ worker, executor, performance }) => {
    const host = hostMemoryObservationSchema.safeParse(worker.capabilities.hostMemory);
    const hostFresh = host.success && isFreshHostMemory(host.data, activationNow / 1000);
    const engineProfile = planningEngineProfiles.get(executor.nodeId) ?? null;
    const owner = baseConfig.nodes.find(node => node.id === executor.nodeId);
    const ownerRoles = owner?.stageRoles;
    const memoryMiB = worker.capabilities.gpus.reduce(
      (sum, gpu) => sum + gpu.offeredVramMb,
      0,
    );
    const measuredPower = worker.capabilities.gpus.reduce(
      (sum, gpu) => sum + (gpu.powerW ?? 0),
      0,
    );
    // The coordinator's reservations are subtracted once by the planner and
    // once independently by the transactional placement check.
    const capacity = stageCapacity.get(executor.nodeId) ?? Math.max(0, Math.min(memoryMiB - 256, freeOfferedMiB(worker)));
    reservationCapacityMiBByNode[executor.nodeId] = capacity;
    return {
      id: executor.nodeId,
      region: worker.capabilities.region,
      endpoint: { host: executor.stageHost, port: executor.stagePort },
      memoryMiB,
      ...(!llamaCpp && hostFresh && Math.min(host.data.availableBytes, host.data.offeredBytes ?? 0) >= 1024 * 1024
        ? { hostMemoryMiB: Math.floor(Math.min(host.data.availableBytes, host.data.offeredBytes ?? 0) / (1024 * 1024)) } : {}),
      reserveMiB: memoryMiB - capacity + (reservedMemoryByNode[executor.nodeId] ?? 0),
      decodeScale: decodeScaleById.get(executor.nodeId)?.measured
        ? decodeScaleById.get(executor.nodeId)!.decodeScale
        : performance.decodeScale,
      prefillScale: performance.prefillScale,
      codecScale: performance.codecScale,
      ...(engineProfile
        ? {
            decodeScale: engineProfile.costs.decodeScale,
            prefillScale: engineProfile.costs.prefillScale,
            maxStageLayers: engineProfile.capacity.maxLayerCount,
            stageRoles: engineProfile.features.roles.filter((role): role is "head" | "middle" | "tail" =>
              role === "head" || role === "middle" || role === "tail"
            ),
          }
        : {}),
      ...(ownerRoles ? { stageRoles: ownerRoles.filter(role => !engineProfile || engineProfile.features.roles.includes(role)) } : {}),
      ...(owner?.maxStageLayers !== undefined ? {
        maxStageLayers: Math.min(owner.maxStageLayers, engineProfile?.capacity.maxLayerCount ?? owner.maxStageLayers),
      } : {}),
      powerWatts: measuredPower > 0 ? measuredPower : 1,
      availability: Math.max(0.01, Math.min(1, worker.reliability)),
      agent: { kind: "managed" as const },
    };
  }).filter(node => node.memoryMiB >= 512 && node.reserveMiB < node.memoryMiB
    && (node.stageRoles === undefined || node.stageRoles.length > 0));
  const observationsByLink = new Map<string, RuntimeLinkObservation[]>();
  for (const observation of runtimeLinkObservations) {
    const key = linkKey(observation.fromNodeId, observation.toNodeId);
    observationsByLink.set(key, [...(observationsByLink.get(key) ?? []), observation]);
  }
  const measuredLinks = planningExecutors.flatMap((from) => planningExecutors
    .filter((to) => to.executor.nodeId !== from.executor.nodeId)
    .flatMap((to) => {
      const observation = selectPreferredRuntimeLinkObservation(
        (observationsByLink.get(linkKey(from.executor.nodeId, to.executor.nodeId)) ?? [])
          .filter((candidate) => {
            if (!planningEngineAuthority) return true;
            const fromProfile = planningEngineProfiles.get(from.executor.nodeId);
            const toProfile = planningEngineProfiles.get(to.executor.nodeId);
            return (engineBootstrap || (fromProfile !== undefined && toProfile !== undefined))
              && candidate.measuredAt <= activationNow
              && candidate.measuredAt >= Math.max(
                fromProfile ? Date.parse(fromProfile.measuredAt) : 0,
                toProfile ? Date.parse(toProfile.measuredAt) : 0,
              );
          }),
        baseConfig.workload.minRouteAvailability,
      );
      if (!observation) return [];
      const fromProfile = planningEngineProfiles.get(from.executor.nodeId);
      const toProfile = planningEngineProfiles.get(to.executor.nodeId);
      return [{
        from: from.executor.nodeId,
        to: to.executor.nodeId,
        oneWayLatencyMs: Math.max(0.05, observation.rttP50Ms / 2),
        jitterP95Ms: observation.jitterP95Ms / 2,
        bandwidthMbps: observation.goodputMbpsP50,
        // Probe failures are modeled as reachability below. Treating them as
        // both loss and unavailability would charge the same failure twice.
        lossRate: 0,
        availability: observation.availability,
        evidence: {
          source: "runtime-probe" as const,
          measuredAt: observation.measuredAt,
          validUntil: Math.min(
            observation.validUntil,
            fromProfile ? Date.parse(fromProfile.expiresAt) : Number.POSITIVE_INFINITY,
            toProfile ? Date.parse(toProfile.expiresAt) : Number.POSITIVE_INFINITY,
          ),
          successfulSamples: observation.successfulSamples,
          failedSamples: observation.failedSamples,
          transportMode: observation.transportMode,
          ...(fromProfile && toProfile
            ? {
                fromEngineProfileId: fromProfile.profileId,
                toEngineProfileId: toProfile.profileId,
                fromHardwareFingerprintSha256: fromProfile.hardwareFingerprintSha256,
                toHardwareFingerprintSha256: toProfile.hardwareFingerprintSha256,
              }
            : {}),
        },
      }];
    }));
  // With three or more stages the return edge is tail -> root. The reverse
  // of every intermediate edge need not be on the route. Never infer a link.
  const cyclicNodeIds = nodesOnMeasuredCycles(nodes, measuredLinks, baseConfig.distribution.maximumStages);
  const routableNodes = nodes.filter((node) => minimumStages === 1 || cyclicNodeIds.has(node.id));
  // Capacity reporting includes peers while probes are in flight. The
  // measured subset can be large enough in node count but too small for
  // the model. Do not burn a retry on a plan known to be impossible yet.
  if (llamaCpp && routableNodes.length < executors.length
    && (covered(routableNodes.map(n => n.memoryMiB - n.reserveMiB)) < requiredMemory
      || covered(routableNodes.map(n => n.maxStageLayers ?? requiredLayers)) < requiredLayers)) {
    const ready = new Set(routableNodes.map(node => node.id));
    return {
      capacityNodes, config: null,
      ...(profiledExecutors.length < executors.length ? awaitingRuntime : awaitingLinks),
      readinessDetails: executors.filter(({ executor }) => !ready.has(executor.nodeId)).map(({ executor }) =>
        profiledNodeIds.has(executor.nodeId)
          ? `${executor.nodeId}: waiting for a measured return path and available stage memory.`
          : `${executor.nodeId}: waiting for verified runtime performance.`),
    };
  }
  if (routableNodes.length < minimumStages) {
    const [first, second] = nodes;
    if (minimumStages === 2 && nodes.length === 2 && first && second) {
      const measuredDirections = new Set(measuredLinks.map((link) => linkKey(link.from, link.to)));
      const missingDirections = [[first.id, second.id], [second.id, first.id]] as const;
      return {
        capacityNodes,
        config: null,
        ...awaitingLinks,
        readinessDetails: missingDirections
          .filter(([from, to]) => !measuredDirections.has(linkKey(from, to)))
          .map(([from, to]) => `${from} → ${to}: waiting for a qualifying network link measurement.`),
      };
    }
    return {
      capacityNodes,
      config: null,
      ...awaitingLinks,
      readinessDetails: executors.map(({ executor }) =>
        cyclicNodeIds.has(executor.nodeId)
          ? `${executor.nodeId}: runtime and network return path verified.`
          : `${executor.nodeId}: waiting for available memory and a measured network return path.`
      ),
    };
  }
  const links = measuredLinks.filter(
    (link) => cyclicNodeIds.has(link.from) && cyclicNodeIds.has(link.to),
  );
  if (llamaCpp && requiredLayers > 0) {
    const limit = availabilityShortfall(nodes.map(node => ({
      memory: node.memoryMiB - node.reserveMiB, layers: node.maxStageLayers ?? requiredLayers,
      availability: node.availability,
    })), baseConfig, requiredMemory, requiredLayers);
    if (limit) return { capacityNodes, config: null, pendingEvidence:
      `At least ${limit.stages} stages are needed. Their best possible availability is ${limit.best.toFixed(4)}, `
      + `below the configured minimum of ${baseConfig.workload.minRouteAvailability}. Connect more reliable or larger nodes.` };
  }
  // Several disjoint pairs, or a hub with two leaves, can all have return
  // paths without forming a single route large enough for this model.
  if (llamaCpp && requiredLayers > 0
    && needsMoreLinkEvidence(nodes, measuredLinks, baseConfig, requiredLayers, requiredMemory)) {
    return { capacityNodes, config: null, ...awaitingLinks,
      readinessDetails: ["Waiting for one measured head-to-tail route with enough layers, memory and a return link."] };
  }
  const rootHost = routableNodes[0]!.endpoint.host;
  const config = parseAutoDistributionConfig({
    ...structuredClone(baseConfig),
    nodes: routableNodes,
    links,
    distribution: {
      ...baseConfig.distribution,
      minimumStages,
      measuredLinksOnly: true,
      maximumStages: Math.min(baseConfig.distribution.maximumStages, routableNodes.length),
    },
    runtime: {
      ...baseConfig.runtime,
      // Remote desktop executors resolve this through their packaged runtime
      // PATH. Never send the coordinator's absolute Linux interpreter path.
      stagePythonExecutable: "python",
      apiAdvertiseHost: rootHost,
      returnEndpoint: { ...baseConfig.runtime.returnEndpoint, host: rootHost },
    },
  });
  return { capacityNodes, config, reservationCapacityMiBByNode };
}

export function eligiblePlanningEngineProfile(
  worker: StoredWorker,
  authority: EngineActivationAuthority,
  modelId: string,
  contextTokens: number,
) {
  const executor = worker.capabilities.distributedExecutor;
  const descriptorDigest = sha256CanonicalEvidence(authority.descriptor);
  const selected = executor && authority.artifact?.executor === "llama-cpp" ? llamaCppStageTarget(executor) : null;
  return (executor?.engineProfiles ?? [])
    .filter((profile) =>
      profile.workerId === worker.id
      && (!selected || (profile.runtimeAbi === selected.runtimeAbi && profile.backend === selected.backend))
      && profile.modelId === modelId
      && profile.modelRevision === authority.descriptor.model.revision
      && authority.descriptor.targets.some((target) =>
        target.backend === profile.backend
        && target.runtimeAbi === profile.runtimeAbi
        && target.quantizations.includes(profile.quantization)
      )
    )
    .flatMap((profile) => {
      try {
        return [requireEligibleEngineRuntimeProfile(profile, {
          descriptorDigest,
          certificationId: authority.certification.certificationId,
          artifactManifestDigest: authority.certification.artifactManifestDigest,
          contextTokens,
        })];
      } catch {
        return [];
      }
    })
    .sort((left, right) => Date.parse(right.measuredAt) - Date.parse(left.measuredAt))[0] ?? null;
}

/** True only for a currently published model route that runtime telemetry marks as degraded. */
export function modelHasGpuFallback(
  modelId: string,
  workers: readonly StoredWorker[],
  connectedWorkerIds: ReadonlySet<string>,
): boolean {
  const intentionalCpuNodes = new Set(
    workers
      .filter(
        (worker) =>
          connectedWorkerIds.has(worker.id) && worker.status === "online",
      )
      .filter(
        (worker) =>
          worker.capabilities.distributedExecutor?.computeMode === "cpu-only",
      )
      .map((worker) => worker.capabilities.distributedExecutor!.nodeId),
  );
  return workers
    .filter(
      (worker) =>
        connectedWorkerIds.has(worker.id) && worker.status === "online",
    )
    .flatMap((worker) => worker.capabilities.deployments)
    .filter((deployment) => deployment.model === modelId)
    .some((deployment) => {
      const execution = deployment.execution;
      if (!execution) return false;
      const fallbackStages =
        execution.stages?.filter((stage) => stage.fallback) ?? [];
      if (fallbackStages.length > 0) {
        return fallbackStages.some(
          (stage) =>
            stage.deviceType !== "cpu" ||
            !intentionalCpuNodes.has(stage.nodeId),
        );
      }
      return execution.fallback;
    });
}

/**
 * A fallback route is recycled only after enough physical executors have
 * re-published verified GPU capacity for the whole requested topology. CPU
 * availability keeps inference alive while this condition is false.
 */
export function verifiedGpuCapacityCanRepairModel(
  model: StoredRequestedModel,
  workers: readonly StoredWorker[],
  connectedWorkerIds: ReadonlySet<string>,
): boolean {
  const minimumStageVramMiB = positiveProfileNumber(model.profile, "minimumStageVramMiB") ?? 512;
  const requiredVramMiB = positiveProfileNumber(model.profile, "requiredVramMiB")
    ?? minimumStageVramMiB * model.minimumNodes;
  const candidates = connectedExecutors(workers, connectedWorkerIds)
    .filter(({ executor }) => executor.computeMode !== "cpu-only")
    .map(({ worker }) => ({
      availableVramMiB: worker.capabilities.gpus
        .filter((gpu) => gpu.vendor.trim().toLowerCase() !== "cpu" && gpu.physicalVramMb > 0)
        .reduce((sum, gpu) => sum + gpu.freeOfferedVramMb, 0),
    }))
    .filter((candidate) => candidate.availableVramMiB >= minimumStageVramMiB);
  return candidates.length >= model.minimumNodes
    && candidates.reduce((sum, candidate) => sum + candidate.availableVramMiB, 0) >= requiredVramMiB;
}

function positiveProfileNumber(profile: Record<string, unknown> | null, key: string): number | null {
  const value = profile?.[key];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export function resolveConnectedExecutorAgent(
  workers: readonly StoredWorker[],
  connectedWorkerIds: ReadonlySet<string>,
  hub: WorkerHub,
  nodeId: string,
  launch: PythonPipelineLaunchDescription,
): LaunchAgent | undefined {
  const entry = connectedExecutors(workers, connectedWorkerIds)
    .find(({ executor }) => executor.nodeId === nodeId);
  if (entry && launch.configuration?.nativeGgufSource?.executor === "llama-cpp"
    && !llamaCppStageTarget(entry.executor)) return undefined;
  if (entry && !denseHostAdmissionAllows(launch, nodeId, entry.worker.capabilities.hostMemory)) return undefined;
  return entry
    ? new WorkerTunnelLaunchAgent(hub, entry.worker.id, nodeId, launch)
    : undefined;
}

function minimumParticipants(capacities: number[], required: number): number {
  if (!required) return 0;
  let count = 0;
  for (const capacity of capacities.sort((a, b) => b - a)) {
    count++;
    required -= capacity;
    if (required <= 0) return count;
  }
  return Infinity;
}

// Optimistic bounds use independent rankings and perfect links. Real links,
// stage roles and layer cuts can only lower this maximum.
function availabilityShortfall(
  candidates: readonly { memory: number; layers: number; availability: number }[],
  config: AutoDistributionConfig, requiredMemory: number, requiredLayers: number,
) {
  const stages = Math.max(config.distribution.minimumStages,
    minimumParticipants(candidates.map(n => n.memory), requiredMemory),
    minimumParticipants(candidates.map(n => n.layers), requiredLayers));
  if (stages > Math.min(config.distribution.maximumStages, candidates.length)) return null;
  const best = candidates.map(n => n.availability).sort((a, b) => b - a)
    .slice(0, stages).reduce((p, r) => p * r, 1);
  return best + Number.EPSILON * stages < config.workload.minRouteAvailability ? { stages, best } : null;
}

type CandidateStage = Pick<AutoDistributionConfig["nodes"][number],
  "id" | "memoryMiB" | "reserveMiB" | "availability" | "stageRoles" | "maxStageLayers">;

/** Delay a claim only if a missing measurement could change the answer.
 * This bounded necessary-condition check never supplies edges to the real
 * planner. Permanent placement failures and large searches go to the planner. */
function needsMoreLinkEvidence(
  nodes: readonly CandidateStage[],
  links: readonly { from: string; to: string; availability: number }[],
  config: AutoDistributionConfig,
  layers: number,
  memory: number,
): boolean {
  const { minimumStages, maximumStages } = config.distribution;
  const edges = new Map(nodes.map(n => [n.id, new Map<string, number>()]));
  for (const link of links) if (edges.has(link.to)) edges.get(link.from)?.set(link.to, link.availability);
  if (nodes.every(n => edges.get(n.id)!.size === nodes.length - 1)) return false;
  const used = new Set<string>();
  let budget = 25_000;
  const possible = (allowMissing: boolean) => {
    const quality = (from: string, to: string) => edges.get(from)!.get(to) ?? (allowMissing ? 1 : 0);
    function visit(head: string, node: CandidateStage, free: number, depth: number, reliability: number): boolean {
      const supports = (role: "head" | "middle" | "tail") => !node.stageRoles || node.stageRoles.includes(role);
      free += node.memoryMiB - node.reserveMiB;
      depth += node.maxStageLayers ?? layers;
      reliability *= node.availability;
      if (reliability < config.workload.minRouteAvailability) return false;
      if (used.size + 1 >= minimumStages && supports("tail") && free >= memory && depth >= layers
        && (used.size === 0 ? supports("head")
          : reliability * quality(node.id, head) >= config.workload.minRouteAvailability)) return true;
      if (used.size + 1 >= Math.min(maximumStages, layers) || !supports(used.size ? "middle" : "head")) return false;
      used.add(node.id);
      for (const next of nodes) {
        if (--budget < 0) break;
        if (used.has(next.id)) continue;
        const edge = quality(node.id, next.id);
        if (edge && visit(head, next, free, depth, reliability * edge)) {
          used.delete(node.id);
          return true;
        }
      }
      used.delete(node.id);
      return false;
    }
    return nodes.some(head => budget >= 0 && visit(head.id, head, 0, 0, 1));
  };
  return !possible(false) && budget >= 0 && possible(true);
}

function nodesOnMeasuredCycles(
  nodes: readonly { id: string }[],
  links: readonly { from: string; to: string }[],
  maxStages: number,
): Set<string> {
  const edges = new Map(nodes.map(({ id }) => [id, new Set<string>()]));
  for (const { from, to } of links) if (edges.has(to)) edges.get(from)?.add(to);
  const cyclic = new Set<string>();
  for (const start of edges.keys()) {
    const seen = new Set([start]);
    const queue = [{ id: start, depth: 0 }];
    for (const { id, depth } of queue) {
      if (depth >= maxStages) break;
      const destinations = edges.get(id)!;
      if (destinations.has(start)) {
        cyclic.add(start);
        break;
      }
      for (const next of destinations) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push({ id: next, depth: depth + 1 });
      }
    }
  }
  return cyclic;
}

function freeOfferedMiB(worker: StoredWorker): number {
  return worker.capabilities.gpus.reduce(
    (sum, gpu) => sum + Math.min(gpu.freeOfferedVramMb, gpu.offeredVramMb), 0,
  );
}

function connectedExecutors(
  workers: readonly StoredWorker[],
  connectedWorkerIds: ReadonlySet<string>,
): ConnectedExecutor[] {
  return workers
    .filter((worker) => worker.status === "online" && connectedWorkerIds.has(worker.id)
      && worker.capabilities.distributedExecutor && !worker.capabilities.distributedExecutor.exclusiveReplica)
    .filter((worker) => supportsCurrentNativeLaunch(worker.capabilities.agentVersion))
    .filter((worker) => executorCapacityIsEligible(worker))
    .map((worker) => ({ worker, executor: worker.capabilities.distributedExecutor! }))
    .filter(({ executor }) => executor.protocol === "gdlp-worker-tunnel/2")
    .filter((entry, index, all) => all.findIndex(
      (candidate) => candidate.executor.nodeId === entry.executor.nodeId,
    ) === index);
}

function executorCapacityIsEligible(worker: StoredWorker): boolean {
  const executor = worker.capabilities.distributedExecutor;
  if (!executor) return false;
  const hasVerifiedGpu = worker.capabilities.gpus.some(
    (gpu) => gpu.vendor.trim().toLowerCase() !== "cpu",
  );
  const mode = executor.computeMode ?? "automatic";
  if (mode === "gpu-only") return hasVerifiedGpu;
  if (mode === "cpu-only") return executor.cpuEligible === true;
  // Automatic mode can use a verified GPU immediately. CPU is accepted only
  // after a current desktop client explicitly announces that fallback is
  // allowed; old clients remain GPU-only by default.
  return hasVerifiedGpu || executor.cpuEligible === true;
}

function linkKey(fromNodeId: string, toNodeId: string): string {
  return `${fromNodeId}\u0000${toNodeId}`;
}

function eligiblePlannerPerformance(
  entry: ConnectedExecutor,
): PlannerPerformanceScales | null {
  const evidence = entry.executor.performanceEvidence;
  if (!evidence) return null;
  const profile = evidence.profile;
  try {
    const scales = plannerScalesFromCoordinatorEvidence(evidence, {
      workerId: entry.worker.id,
      nodeId: entry.executor.nodeId,
    });
    const mode = entry.executor.computeMode ?? "automatic";
    if (profile.backend === "cpu") {
      if (entry.executor.cpuEligible !== true || mode === "gpu-only") return null;
      return scales;
    }
    if (mode === "cpu-only") return null;
    const acceleration = entry.executor.acceleration;
    if (
      acceleration?.state !== "gpu-ready"
      || acceleration.backend !== profile.backend
      || !acceleration.deviceName
      || normalizeDeviceName(acceleration.deviceName)
        !== normalizeDeviceName(profile.deviceName)
    ) {
      return null;
    }
    const expectedVendor = {
      cuda: "nvidia",
      rocm: "amd",
      mps: "apple",
      xpu: "intel",
      directml: /intel/i.test(profile.deviceName) ? "intel" : /nvidia/i.test(profile.deviceName) ? "nvidia" : "amd",
    }[profile.backend];
    if (!entry.worker.capabilities.gpus.some(
      (gpu) => gpu.vendor.trim().toLowerCase() === expectedVendor,
    )) {
      return null;
    }
    return scales;
  } catch {
    // Capacity remains visible, but stale, noisy, tampered, mismatched or
    // otherwise unverifiable performance evidence cannot enter a route.
    return null;
  }
}

function normalizeDeviceName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}
