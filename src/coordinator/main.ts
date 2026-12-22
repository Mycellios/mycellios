import { QualifiedWarmRouteAuthority } from "./qualified-warm-route.js";
import { readFile, writeFile, rename } from "node:fs/promises";
import { activationCanaryRecord } from "./activation-canary-record.js";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { loadCoordinatorConfig } from "../core/config.js";
import { parseAutoDistributionConfig } from "../distribution/auto-distribute.js";
import {
  buildConnectedExecutorActivationSnapshot,
  requestedExecutorCapacitySnapshot,
  resolveConnectedExecutorAgent,
} from "./connected-executor-activation.js";
import {
  AutomaticModelActivationManager,
  DynamicModelActivationManager,
} from "./model-activation-manager.js";
import { createCoordinator } from "./server.js";
import { readNativeRuntimeBuildMetadata } from "../core/native-build-identity.js";
import { configureCoordinatorModelProfileRuntime } from "./model-profile-runtime.js";
import {
  recordEngineRuntimeActivationPlans,
  parseEngineActivationAuthorities,
} from "./engine-activation-authority.js";
import { sha256CanonicalEvidence } from "../core/json.js";
import { createNativeCapacityInspector, createNativeGgufModelResolver } from "./native-gguf-model.js";
import { NativeDraftStrategyCatalog } from "../distribution/draft-strategy-catalog.js";
import { readMeasuredActivationCatalog, buildMeasuredActivationCatalogEvidence } from "./measured-activation-catalog.js";
import { loadNativeReplicaPlacementConfig, NativeReplicaPlacementBroker } from "./native-replica-placement.js";
import { whileLeader } from "./coordinator-leadership.js";
import { startCoordinatorControlListener } from "./coordinator-control.js";

const runtimeRoot = resolve(import.meta.dirname, "../..");
const runtimeMetadata = readNativeRuntimeBuildMetadata(runtimeRoot);
const config = loadCoordinatorConfig();
const activationConfigPath = process.env.MYCELLIOS_AUTO_DISTRIBUTE_CONFIG?.trim();
const dynamicWorkerActivation = process.env.MYCELLIOS_DYNAMIC_WORKER_ACTIVATION?.trim() === "1";
const measuredCatalogPath = process.env.MYCELLIOS_MEASURED_ACTIVATION_CATALOG?.trim();
const measuredCatalogSha256 = process.env.MYCELLIOS_MEASURED_ACTIVATION_CATALOG_SHA256?.trim();
const calibrationCandidateId = process.env.MYCELLIOS_ACTIVATION_CALIBRATION_CANDIDATE?.trim();
if (calibrationCandidateId && !measuredCatalogPath) throw new Error("activation_calibration_requires_pinned_catalog");
if (measuredCatalogPath && !/^[a-f0-9]{64}$/.test(measuredCatalogSha256 ?? "")) throw new Error("measured_catalog_digest_required");
const engineAuthorityPath = process.env.MYCELLIOS_ENGINE_ACTIVATION_AUTHORITY?.trim();
const draftCatalogPath = process.env.MYCELLIOS_DRAFT_STRATEGY_CATALOG?.trim();
const draftKeyringPath = process.env.MYCELLIOS_DRAFT_STRATEGY_KEYRING?.trim();
const absoluteActivationConfigPath = activationConfigPath
  ? isAbsolute(activationConfigPath) ? activationConfigPath : resolve(process.cwd(), activationConfigPath)
  : undefined;
const storedActivationConfig = absoluteActivationConfigPath
  ? parseAutoDistributionConfig(JSON.parse(await readFile(absoluteActivationConfigPath, "utf8")) as unknown)
  : undefined;
const baseActivationConfig = storedActivationConfig
  ? configureCoordinatorModelProfileRuntime(storedActivationConfig, {
      runtimeRoot,
      environment: process.env,
    })
  : undefined;
const engineAuthorities = engineAuthorityPath
  ? parseEngineActivationAuthorities(JSON.parse(await readFile(
      isAbsolute(engineAuthorityPath)
        ? engineAuthorityPath
        : resolve(process.cwd(), engineAuthorityPath),
      "utf8",
    )) as unknown)
  : undefined;
const ggufResolvers = new Map(Array.from(engineAuthorities ?? []).flatMap(([source, authority]) =>
  authority.artifact ? [[source, createNativeGgufModelResolver(authority)] as const] : [],
));
const draftAuthorities = Array.from(engineAuthorities?.values() ?? []).filter((authority) => authority.draftCompatibility);
const draftAuthority = draftAuthorities.length === 1 ? draftAuthorities[0] : undefined;
if (Boolean(draftCatalogPath) !== Boolean(draftKeyringPath)) {
  throw new Error("draft_strategy_catalog_and_keyring_must_be_configured_together");
}
if ((draftCatalogPath || draftKeyringPath) && (
  !draftAuthority
  || !draftAuthority.draftCompatibility
  || !baseActivationConfig
  || !dynamicWorkerActivation
)) {
  throw new Error("draft_strategy_catalog_requires_complete_engine_activation_authority");
}
const draftStrategyCatalog = draftCatalogPath && draftKeyringPath
  ? new NativeDraftStrategyCatalog(
      JSON.parse(await readFile(
        isAbsolute(draftCatalogPath) ? draftCatalogPath : resolve(process.cwd(), draftCatalogPath),
        "utf8",
      )) as unknown,
      JSON.parse(await readFile(
        isAbsolute(draftKeyringPath) ? draftKeyringPath : resolve(process.cwd(), draftKeyringPath),
        "utf8",
      )) as unknown,
    )
  : undefined;
const draftCompatibility = draftAuthority?.draftCompatibility;
if (engineAuthorities && (!baseActivationConfig || !dynamicWorkerActivation)) {
  throw new Error("engine_activation_authority_requires_dynamic_worker_activation");
}
const activationManager = baseActivationConfig && !dynamicWorkerActivation
  ? new AutomaticModelActivationManager(
      baseActivationConfig,
      runtimeRoot,
      process.env,
    )
  : undefined;
const runtime = await createCoordinator(config, {
  logger: true,
  runtimeMetadata,
  engineRuntimeProfileReconciliation: engineAuthorities !== undefined,
  ...(baseActivationConfig && engineAuthorities
    ? createNativeCapacityInspector(engineAuthorities, ggufResolvers, baseActivationConfig) : {}),
  ...(activationManager ? { activationManager } : {}),
  ...(baseActivationConfig && dynamicWorkerActivation
    ? {
        activationManagerFactory: ({ store, hub, scheduler, deploymentController }) => {
          const recovery = new QualifiedWarmRouteAuthority(store, hub);
          return new DynamicModelActivationManager({
          cellIsPublished: cell => scheduler.cellIsPublished(cell, hub.connectedWorkerIds()),
          createRecoveryLease: async (modelId, context) => (await recovery.capture(modelId, context)),
          ...(calibrationCandidateId ? { calibrationCandidateId } : {}),
          ...(measuredCatalogPath ? { measuredCandidateEvidence: async (modelId, currentConfig, profile) => {
            if (calibrationCandidateId) {
              const path = resolve(process.cwd(), measuredCatalogPath + ".calibration-input.json");
              await writeFile(path + ".tmp", JSON.stringify({ modelId, config: currentConfig, profile }), { mode: 0o600 });
              await rename(path + ".tmp", path);
            }
            return buildMeasuredActivationCatalogEvidence(await readMeasuredActivationCatalog(
              resolve(process.cwd(), measuredCatalogPath), measuredCatalogSha256!), {
              modelId, config: currentConfig, profile, workers: (await store.listWorkers()),
              connectedWorkerIds: hub.connectedWorkerIds(), pythonExecutable: currentConfig.runtime.pythonExecutable,
            }); } } : {}),
          cwd: runtimeRoot,
          ...(ggufResolvers.size > 0
            ? { resolveNativeGgufModel: async (model) => await ggufResolvers.get(model.source)?.(model) ?? null }
            : {}),
          workerAgentVersion: runtimeMetadata.version,
          ...(runtimeMetadata.buildIdentity
            ? { workerBuildIdentity: runtimeMetadata.buildIdentity }
            : {}),
          snapshot: async (model) => {
            const workers = await store.listWorkers();
            const reserved = await deploymentController.reservedMemoryByNode();
            if (!model) return requestedExecutorCapacitySnapshot(
              baseActivationConfig, await store.listRequestedModels(), workers, hub.connectedWorkerIds(), engineAuthorities, reserved,
            );
            const config = {
              ...baseActivationConfig,
              model: { source: model.source, revision: model.revision, publicName: model.id },
              distribution: { ...baseActivationConfig.distribution, minimumStages: model.minimumNodes },
              workload: { ...baseActivationConfig.workload, contextTokens: model.contextTokens },
            };
            return buildConnectedExecutorActivationSnapshot(
              config, workers, hub.connectedWorkerIds(), hub.runtimeLinkObservations(),
              engineAuthorities?.get(config.model.source), reserved, model.profile,
            );
          },
          resolveManagedAgent: async (nodeId, launch) => resolveConnectedExecutorAgent(
            (await store.listWorkers()),
            hub.connectedWorkerIds(),
            hub,
            nodeId,
            launch,
          ),
          ...(draftStrategyCatalog && draftAuthority && draftCompatibility
            ? {
                resolveDraftStrategyAuthority: async (launch, model) => {
                  if (model.source !== draftAuthority.descriptor.model.modelId) return null;
                  const rootNodeId = launch.launchOrder.find(
                    (process) => process.kind === "root-engine",
                  )?.anchor.memberId;
                  const worker = (await store.listWorkers()).find((candidate) =>
                    candidate.capabilities.distributedExecutor?.nodeId === rootNodeId
                  );
                  const backend = worker?.capabilities.distributedExecutor
                    ?.performanceEvidence?.profile.backend;
                  if (!worker || !backend) {
                    throw new Error("draft_strategy_root_physical_context_is_missing");
                  }
                  const availableVramBytes = worker.capabilities.gpus.reduce(
                    (sum, gpu) => sum + gpu.freeOfferedVramMb * 1024 * 1024,
                    0,
                  );
                  return draftStrategyCatalog.resolveForLaunch(launch, {
                    targetDescriptorDigest: sha256CanonicalEvidence(
                      draftAuthority.descriptor,
                    ) as `sha256:${string}`,
                    tokenizerDigest: draftCompatibility.tokenizerDigest as `sha256:${string}`,
                    vocabularyDigest: draftCompatibility.vocabularyDigest as `sha256:${string}`,
                    backend,
                    availableRamBytes: launch.configuration.draftModel
                      ?.memoryReservationBytes ?? Number.MAX_SAFE_INTEGER,
                    availableVramBytes,
                    now: new Date(),
                  });
                },
              }
            : {}),
          loadProgress: async (modelId) => (await store.listActivationEvents(modelId)),
          onProgress: async (modelId, event) => {
            (await store.appendActivationEvent(modelId, event));
            if (event.phase === "running_canary") {
              const operation = (await deploymentController.activeOperationForModel(modelId));
              if (operation) (await deploymentController.markCanary(operation.id));
            }
          },
          onPlanPrepared: async (modelId, stages) => {
            const operation = (await deploymentController.activeOperationForModel(modelId));
            if (!operation) throw new Error(`deployment_operation_missing:${modelId}`);
            const reservation = (await deploymentController.prepareRoute(operation.id, stages));
            await recovery.prepare(modelId, stages);
            return { id: reservation.id, generation: reservation.generation };
          },
          onPlanHeartbeat: async (_modelId, reservationId) =>
            (await deploymentController.renewRoute(reservationId)),
          onActivated: async (modelId, reservationId, result) => {
            const canary = activationCanaryRecord(result);
            if (reservationId) {
              await deploymentController.commitRoute(reservationId, canary);
              const authority = engineAuthorities?.get(result.profile.source.model);
              if (authority) {
                const record = await recordEngineRuntimeActivationPlans({
                  authority, modelId, routeReservationId: reservationId,
                  result, workers: await store.listWorkers(), store,
                });
                if (record.status === "skipped") {
                  console.warn(JSON.stringify({ event: "engine_runtime_activation_plans_skipped", modelId, reason: record.reason }));
                }
              }
              return;
            }
            const operation = (await deploymentController.activeOperationForModel(modelId));
            if (operation) (await deploymentController.completeOperation(operation.id, "active", { canary }));
          },
          onStopped: async (modelId, reservationId) => {
            recovery.forget(modelId);
            if (reservationId) await store.removeEngineRuntimeActivationPlans(modelId, reservationId);
          },
        }); },
      }
    : {}),
});

await runtime.app.listen({ host: config.host, port: config.port });
runtime.app.log.info(
  `mycellios coordinator listening on http://${config.host}:${config.port}`,
);
if (baseActivationConfig) {
  runtime.app.log.info(
    `${dynamicWorkerActivation ? "dynamic worker" : "static"} model activation enabled with ${activationConfigPath}`,
  );
}

// Explicit variable, or a file next to the coordinator state. Release
// promotion copies the running container's environment, so the state-file
// convention lets operators enable placement without recreating it by hand.
const defaultReplicaPlacementPath = config.databasePath === ":memory:"
  ? undefined
  : join(dirname(config.databasePath), "native-replica-placement.json");
const replicaPlacementPath = process.env.MYCELLIOS_NATIVE_REPLICA_PLACEMENT_CONFIG?.trim()
  || (defaultReplicaPlacementPath && existsSync(defaultReplicaPlacementPath) ? defaultReplicaPlacementPath : undefined);
const replicaPlacement = replicaPlacementPath
  ? new NativeReplicaPlacementBroker(
      runtime.store,
      await loadNativeReplicaPlacementConfig(
        isAbsolute(replicaPlacementPath) ? replicaPlacementPath : resolve(process.cwd(), replicaPlacementPath),
      ),
      { info: (message) => runtime.app.log.info(message), warn: (message) => runtime.app.log.warn(message) },
      () => runtime.hub.connectedWorkerIds(),
    )
  : undefined;
if (replicaPlacement) {
  runtime.service.on("demand", ({ model, served }) => replicaPlacement.demand.record(model, served));
  // Only the elected coordinator grants and renews replica reservations.
  whileLeader(runtime.handoff.leadership, () => replicaPlacement.start(), () => replicaPlacement.stop());
  runtime.app.log.info(`native replica placement enabled with ${replicaPlacementPath}`);
}
const control = config.coordinatorControl
  ? await startCoordinatorControlListener({ ...config.coordinatorControl, drain: runtime.handoff.drain, readiness: runtime.handoff.readiness })
  : undefined;
if (control) runtime.app.log.info(`coordinator control listener on ${control.address}`);
if (process.platform !== "win32") {
  // Start-first release: stop admitting, finish in-flight work, hand contributors over.
  process.on("SIGUSR2", () => { void runtime.handoff.drain.start(); });
}
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void (replicaPlacement?.stop() ?? Promise.resolve())
      .then(() => control?.close())
      .then(() => runtime.close())
      .finally(() => process.exit(0));
  });
}
