import { z } from "zod";
import { ResidentModels, startNode as startGguf } from "./standalone-gguf.js";
import { dirname, join, resolve } from "node:path";
import { readNativeRuntimeBuildMetadata } from "../core/native-build-identity.js";
import { readFileSync } from "node:fs";
import { loadWorkerConfig } from "../core/config.js";
import { MuseReplica } from "./muse-replica.js";
import { safeVramBudget } from "../core/tiers.js";
import { MagnitudeReplica } from "./magnitude-replica.js";
import { combineReplicaSlots } from "../worker/native-replica-slot.js";
import { WorkerAgent } from "../worker/agent.js";
import {
  createNativeNodeRuntime,
  headlessEnvironmentFromNodeConfiguration,
  nativeCpuMemoryOffer,
} from "../worker/headless-runtime.js";
import { NodeConfigurationStore } from "./config-store.js";
import { MycelliosNodeServiceHost } from "./service-host.js";
import { buildNodeDiagnosticSnapshot, writeNodeDiagnosticSnapshot } from "./diagnostics.js";
import {
  LinuxSystemdCredentialStore,
  MacOsKeychainSecretStore,
  NodeIdentityStore,
  WindowsDpapiSecretStore,
  type ProtectedSecretStore,
} from "./identity-store.js";
import {
  breachedLimit,
  createNodeResourceObserver,
  NodeResourceGovernor,
  resourceIncidentInterruptsWork,
} from "./resource-governor.js";
import { detectLegacyResourcePause, legacyResourcePauseIsRecoverable, readPreviousNodeHealth } from "./resource-incident.js";
import { NodeCacheEvictor, NodeCacheUsageTracker } from "./cache-eviction.js";
import { removeStageCachePackage } from "./stage-cache-cleanup.js";
import { assertNodeOsIsolation } from "./os-isolation.js";
import { NodeControlStateStore } from "./control-state.js";
import { NodeCommandExecutor } from "./command-executor.js";
import { runNodeCommandClient } from "./command-client.js";
import { NodeCommandApplicator } from "./command-applicator.js";
import { NODE_MANAGED_COMPONENT_IDS, NodeComponentLifecycle, resolveNodePythonProduct } from "./component-lifecycle.js";
import { acquireComponentInUseLease, readComponentInstallState, type ComponentInUseLease } from "../update/component-update-manager.js";
import { effectiveComponentUpdates } from "./update-trust.js";
import { bootstrapVersion, NODE_BOOTSTRAP_ROOT_ENV } from "./node-app-launch.js";
import type { NodeUpdateObservation } from "../contracts/node-control.js";
import { resolveNodeSourceRevision } from "./build-identity.js";
import { NodeReconciliationStateStore } from "./reconciliation-state.js";
import { MYCELLIOS_RUNTIME_ABI } from "../update/runtime-compatibility.js";
import { NodeUninstallScheduler } from "./uninstall-helper.js";
import { NodeEnrollmentBootstrap } from "./enrollment-bootstrap.js";
import { activateNativeNodeAccelerator, prepareNativeNodeAccelerator } from "./native-accelerator.js";
import { DEFAULT_NODE_WORK_POLICY, evaluateNodeWorkPolicy } from "../contracts/node-work-policy.js";
import { probeRuntimePerformanceProfile } from "../performance/runtime-profile-probe.js";
import { probeLlamaCppEngineRuntimeProfile } from "../worker/llama-cpp-engine-probe.js";
import { createNodeMemoryEmbeddingReplica, trackStageActivity, type MemoryEmbeddingNodeReplica } from "./memory-embedding-replica.js";
import { MemoryEmbeddingArtifactStore } from "./memory-embedding-artifact.js";
import { measureCacheDiskBytes } from "./cache-disk-usage.js";
import { seedOnlyExecutor, startNodeArtifactSeed, type NodeArtifactSeed } from "./artifact-seed-node.js";

// Operator configuration is local only. Never accept executable paths from a node command.
const dedicated = process.env.MYCELLIOS_NODE_GGUF === undefined ? null : z.strictObject({
  manifest: z.string().startsWith("/"), identity: z.string().startsWith("/"),
  port: z.int().min(1).max(65535),
}).parse(JSON.parse(process.env.MYCELLIOS_NODE_GGUF));
const configPath = argument("--config") ?? defaultNodeConfigurationPath();
const allowLegacyMigration = process.argv.includes("--confirm-legacy-migration");
const store = new NodeConfigurationStore(configPath, { allowLegacyMigration });
const loaded = await store.load();
const config = loaded.config;
if (loaded.migrated) await store.save(config);
const version = packageVersion();
const runtimeMetadata = readNativeRuntimeBuildMetadata(resolve(import.meta.dirname, "../.."));
const sourceRevision = await resolveNodeSourceRevision();
let environment = headlessEnvironmentFromNodeConfiguration(config, version);
// The bundled supervisor names its install root; a component never supplies its
// own trust anchor or bootstrap version (specs/node-runtime-auto-update).
const supervisedBootstrapRoot = process.env[NODE_BOOTSTRAP_ROOT_ENV]?.trim() || null;
const bootstrapRoot = supervisedBootstrapRoot ?? resolve(import.meta.dirname, "../..");
const nodeAppSource: NodeUpdateObservation["nodeApp"] = supervisedBootstrapRoot
  && resolve(import.meta.dirname, "../..") !== resolve(supervisedBootstrapRoot) ? "component" : "bundled";
const componentUpdates = await effectiveComponentUpdates(config, bootstrapRoot).catch((error: unknown) => {
  console.warn(`node_component_trust_unavailable:${error instanceof Error ? error.message : "unknown"}`);
  return undefined;
});
const lifecycleConfig = componentUpdates ? { ...config, componentUpdates } : config;
const updateWorkIdle = () => (agent?.activeWorkCount ?? 0) === 0;
const componentLifecycle = componentUpdates
  ? new NodeComponentLifecycle(
    lifecycleConfig,
    supervisedBootstrapRoot ? await bootstrapVersion(supervisedBootstrapRoot) : version,
    updateWorkIdle,
    // Activation proceeds only while no lease or runtime operation is active.
    async () => updateWorkIdle() ? async () => undefined : null,
    fetch,
    undefined,
    undefined,
    // Only the bundled supervisor can launch and roll back a node-app root.
    supervisedBootstrapRoot ? NODE_MANAGED_COMPONENT_IDS : ["python-product"],
  )
  : null;
let pendingComponentActivation = componentLifecycle
  ? await componentLifecycle.pendingActivationIsCurrent()
  : false;
if (componentLifecycle && !pendingComponentActivation && await componentLifecycle.pendingActivation()) {
  await componentLifecycle.markActivationHealthy();
}
const host = new MycelliosNodeServiceHost(join(dirname(configPath), "state"));
const controlStore = new NodeControlStateStore(join(host.stateDirectory, "control.json"));
// Read before acquire() replaces it: a legacy resource stop left its code here.
const previousHealth = await readPreviousNodeHealth(host.healthPath);
await host.acquire(config.revision);
await assertNodeOsIsolation(config);
const controlState = await controlStore.load();
let legacyResourcePause = detectLegacyResourcePause(previousHealth, controlState);
if (legacyResourcePause) console.warn(`node_legacy_resource_pause_detected:${legacyResourcePause.code}`);

let agent: WorkerAgent | null = null;
let supervisorStopRequested = false;
let agentStarted = false;
const stopForSupervisor = () => {
  supervisorStopRequested = true;
  if (agentStarted) void agent?.stop();
};
process.on("message", (message: unknown) => {
  if (typeof message === "object" && message !== null && "type" in message
    && message.type === "mycellios-node-stop") stopForSupervisor();
});
process.once("disconnect", stopForSupervisor);
let governor: NodeResourceGovernor | null = null;
let cacheEvictor: NodeCacheEvictor | null = null;
let holdApplicator: NodeCommandApplicator | null = null;
let memoryHoldRestart: NodeJS.Timeout | null = null;
// Node memory that does not come back after work was interrupted is released
// by a restart; nothing is persisted, so the node resumes on its own.
const MEMORY_HOLD_RESTART_MS = 5 * 60_000;
// A resource incident closes admission (and, except for disk, interrupts work)
// without touching the owner's persisted contribution preference.
const resourceAdmissionHold = (): string | null => governor?.activeIncident?.code ?? null;
const resourceWorkHold = (): boolean => {
  const incident = governor?.activeIncident;
  return incident ? resourceIncidentInterruptsWork(incident.code) : false;
};
const nodeWorkRejection = (model: string | null, at: Date): string | null =>
  resourceAdmissionHold() ?? evaluateNodeWorkPolicy(config.policy ?? DEFAULT_NODE_WORK_POLICY, model, at);
let artifactSeed: NodeArtifactSeed | undefined;
let commandClientAbort: AbortController | null = null;
let commandClient: Promise<void> | null = null;
let failure: unknown = null;
let lastIncident: { code: string; occurredAt: string } | null = null;
let componentInUseLease: ComponentInUseLease | null = null;
let magnitude: MagnitudeReplica | null = null;
let muse: MuseReplica | null = null;
const museNode = process.env.MYCELLIOS_MUSE_NODE;
let memoryReplica: MemoryEmbeddingNodeReplica | null = null;
let reconciledGeneration: number | undefined;
let controlDeadline = 0;
let retryAfter = 0;
const resident = dedicated ? new ResidentModels(model =>
  Date.now() < controlDeadline && !!agent?.canServeResidentModel && reconciledGeneration === agent.nodeControlSession?.generation
    && !nodeWorkRejection(model, new Date()), config.limits.maxConcurrency) : null;
let service: { controller: AbortController; done: Promise<void> } | undefined;
try {
  const activePythonProduct = await resolveNodePythonProduct(lifecycleConfig);
  if (activePythonProduct && componentLifecycle) {
    componentInUseLease = await acquireComponentInUseLease(componentLifecycle.storageRoot, ["python-product"]);
    environment.pythonPath = componentInUseLease.roots["python-product"]!;
  }
  // Seed transfers (specs/artifact-seed-nodes). A seed-only node never probes
  // or launches the Python runtime; it only verifies and serves stored blobs.
  artifactSeed = await startNodeArtifactSeed(config);
  const seedOnly = artifactSeed.seedOnly;
  const seedPeer = artifactSeed.peer;
  if (!seedOnly) environment.artifactSeedEndpoint = () => seedPeer.requesterEndpoint();
  const accelerator = seedOnly || config.runtime.executionBackend === "cpu" ? undefined : await prepareNativeNodeAccelerator({
    configPath,
    pythonProductPath: environment.pythonPath,
    identityPath: config.coordinator.identityPath,
    installRoot: process.platform === "linux" ? bootstrapRoot : dirname(dirname(config.runtime.pythonExecutable)),
    allowProvisioning: false,
  });
  if (accelerator) environment = activateNativeNodeAccelerator(environment, accelerator);
  const runtime: Omit<Awaited<ReturnType<typeof createNativeNodeRuntime>>, "physicalProbe" | "acceleration"> & {
    physicalProbe?: Awaited<ReturnType<typeof createNativeNodeRuntime>>["physicalProbe"];
  } = seedOnly ? { executor: seedOnlyExecutor(config) } : await createNativeNodeRuntime(environment);
  if (config.runtime.transport === "relay-only") runtime.executor.directTransport = { enabled: false };
  // Local replicas yield before a distributed stage prepares or starts.
  const stageActivity = trackStageActivity(runtime.executor.launchAgent, async () => { magnitude?.withdraw(); await memoryReplica?.yieldToStage(); });
  // Cache entries used by preparing and running stages are never evicted.
  const cacheTracker = new NodeCacheUsageTracker(config.runtime.cachePath, join(host.stateDirectory, "cache-usage.json"));
  runtime.executor.launchAgent = cacheTracker.wrap(stageActivity.agent);
  cacheEvictor = new NodeCacheEvictor({
    cacheRoot: config.runtime.cachePath,
    maxDiskBytes: () => config.limits.maxDiskMiB * 1024 * 1024,
    tracker: cacheTracker,
    // A seed-only node has no Python runtime and keeps its seeded CAS blobs.
    ...(seedOnly ? {} : { removeStagePackage: (packageId: string) => removeStageCachePackage({
      pythonExecutable: environment.pythonExecutable,
      pythonPath: environment.pythonPath,
      cacheRoot: config.runtime.cachePath,
      packageId,
    }) }),
    logger: { info: (message) => console.log(message), warn: (message) => console.warn(message) },
  });
  cacheEvictor.start();
  const device = runtime.verifiedGpuRuntime ? runtime.physicalProbe?.devices[0] : undefined;
  const detectedVramMiB = device
    ? Math.floor(Math.min(device.totalMemoryBytes, device.runtimeTotalMemoryBytes) / (1024 * 1024))
    : 0;
  if (museNode !== undefined && (dedicated || seedOnly || process.env.MYCELLIOS_MAGNITUDE_NODE !== undefined)) {
    throw new Error("muse_requires_exclusive_node");
  }
  if ((dedicated || museNode !== undefined) && (process.platform !== "linux" || runtime.verifiedGpuRuntime?.backend !== "cuda"
    || !device || runtime.physicalProbe?.devices.length !== 1 || (config.limits.maxVramMiB && config.limits.maxVramMiB < detectedVramMiB))) {
    throw new Error("resident_requires_dedicated_cuda_device");
  }
  const cpuOffer = nativeCpuMemoryOffer(config, runtime.executor);
  const offeredMemoryMiB = device
    ? Math.min(detectedVramMiB, config.limits.maxVramMiB || detectedVramMiB)
    : cpuOffer?.sharedMemoryMb ?? Math.max(512, Math.floor(config.limits.maxRamMiB / 2));
  const workerConfig = loadWorkerConfig(environment.configPath);
  // Operator memory embeddings start here only on demand from this node's owner (specs/memory-embedding-qwen06).
  memoryReplica = seedOnly || dedicated || museNode !== undefined ? null : createNodeMemoryEmbeddingReplica({
    nodeId: config.nodeId, coordinatorUrl: environment.coordinatorUrl, cachePath: config.runtime.cachePath,
    workspace: join(host.stateDirectory, "memory-embedding-replica"), pythonExecutable: environment.pythonExecutable,
    pythonPath: environment.pythonPath, windowsJobBrokerExecutable: environment.windowsJobBrokerExecutable,
    accelerator, detectedVramMiB, session: () => agent?.nodeControlSession ?? null,
    config: async () => (await store.load()).config, control: async () => await controlStore.load(),
    contributionEnabled: () => agent?.isContributionEnabled ?? false,
    policyRejection: (policy, model, at) => resourceAdmissionHold() ?? evaluateNodeWorkPolicy(policy ?? DEFAULT_NODE_WORK_POLICY, model, at),
    activeStages: stageActivity.active, cacheBytes: async () => await measureCacheDiskBytes(config.runtime.cachePath),
    artifacts: new MemoryEmbeddingArtifactStore(join(config.runtime.cachePath, "memory-embedding")),
    logger: { info: (message) => console.log(message), warn: (message) => console.warn(message) },
  });
  if (!dedicated && !seedOnly && runtimeMetadata.buildIdentity && process.env.MYCELLIOS_MAGNITUDE_NODE) {
    try {
      magnitude = new MagnitudeReplica(JSON.parse(process.env.MYCELLIOS_MAGNITUDE_NODE), {
        nodeId: config.nodeId, buildSourceId: runtimeMetadata.buildIdentity.sourceId,
        enabled: profile => !!agent?.nodeControlSession && agent.isReady && agent.isContributionEnabled
          && !stageActivity.active() && memoryReplica?.status.phase === "idle"
          && !nodeWorkRejection(profile.model, new Date())
          && (profile.backend === "cpu"
            ? runtime.executor.cpuEligible === true && config.limits.maxRamMiB >= profile.memoryMiB
            : runtime.verifiedGpuRuntime?.backend === "cuda" && profile.deviceName === device?.name
              && Math.min(detectedVramMiB, config.limits.maxVramMiB || detectedVramMiB) >= profile.memoryMiB),
      });
    } catch { console.warn("Invalid Magnitude configuration. Network replica disabled."); }
  }
  if (museNode !== undefined) {
    if (!runtimeMetadata.buildIdentity) throw new Error("muse_requires_build_identity");
    try {
      muse = new MuseReplica(JSON.parse(museNode), {
        nodeId: config.nodeId, buildSourceId: runtimeMetadata.buildIdentity.sourceId,
        enabled: profile => Date.now() < controlDeadline && !!agent?.canServeResidentModel
          && reconciledGeneration === agent.nodeControlSession?.generation
          && !nodeWorkRejection(profile.model, new Date()) && profile.deviceName === device?.name
          && profile.memoryMiB <= safeVramBudget(offeredMemoryMiB),
      });
    } catch { throw new Error("muse_invalid_configuration"); }
  }
  const admissionSigner = await new NodeIdentityStore(
    config.coordinator.identityPath,
    platformSecretStore(),
    { allowLegacyMigration },
  ).loadOrCreate(config.nodeId);
  const enrollmentBootstrap = new NodeEnrollmentBootstrap(
    argument("--enrollment-file") ?? join(dirname(configPath), "enrollment.json"),
    config.coordinator.url,
  );
  agent = new WorkerAgent({
    ...workerConfig,
    capacityScope: "host",
    offeredVramMb: offeredMemoryMiB,
    limits: {
      ...workerConfig.limits,
      maxConcurrency: Math.min(workerConfig.limits.maxConcurrency, config.limits.maxConcurrency),
    },
  }, {
    coordinatorUrl: environment.coordinatorUrl,
    offeredHostMemoryBytes: () => config.limits.maxRamMiB * 1024 * 1024,
    artifactSeed: seedPeer,
    identity: { kind: "device", id: config.nodeId },
    admissionSigner,
    beforeSignedAdmission: (input) => enrollmentBootstrap.redeem(input),
    reconnect: true,
    advertiseDeployment: false,
    nativeReplica: combineReplicaSlots(memoryReplica, magnitude, muse),
    agentVersion: version,
    ...(runtimeMetadata.buildIdentity ? { buildIdentity: runtimeMetadata.buildIdentity } : {}),
    ...(runtime.verifiedGpuRuntime ? { verifiedGpuRuntime: runtime.verifiedGpuRuntime } : {}),
    ...(runtime.preferredHardwareGpu ? { preferredHardwareGpu: runtime.preferredHardwareGpu } : {}),
    ...(cpuOffer ? { hardwareCapacityOverride: cpuOffer } : {}),
    ...(device && runtime.preferredHardwareGpu ? { hardwareCapacityOverride: {
      id: `physical-${device.index}`,
      vendor: runtime.preferredHardwareGpu.vendor,
      model: device.name,
      physicalVramMb: runtime.verifiedGpuRuntime?.backend === "directml" && runtime.preferredHardwareGpu.vendor === "intel" ? 0 : detectedVramMiB,
      ...(runtime.verifiedGpuRuntime?.backend === "directml" && runtime.preferredHardwareGpu.vendor === "intel" ? { sharedMemoryMb: detectedVramMiB, unifiedMemory: true } : {}),
    } } : {}),
    // Keep physical identity for receipts while excluding distributed stages.
    distributedExecutor: runtime.executor,
    exclusiveReplica: !!muse,
    // A seed-only node claims no runtime performance; its probes would start Python.
    ...(seedOnly || dedicated || muse ? {} : { runtimePerformanceProfileProbe: () => probeRuntimePerformanceProfile({
      pythonExecutable: environment.pythonExecutable,
      pythonPath: [environment.pythonPath],
      backend: runtime.verifiedGpuRuntime?.backend ?? "cpu",
      device: runtime.verifiedGpuRuntime && accelerator ? accelerator.launchDevice : "cpu",
      precision: runtime.verifiedGpuRuntime && accelerator ? accelerator.precision : "float32",
      ...(runtime.verifiedGpuRuntime ? { expectedDeviceName: runtime.verifiedGpuRuntime.deviceName } : {}),
      cwd: process.cwd(),
      env: { HF_HOME: environment.cachePath },
    }),
    // Native nodes qualify for the llama.cpp engine; it needs no Torch device.
    engineRuntimeProfileProbe: async (challenge) => challenge.probeKind === "llama-cpp-gguf-v1"
      ? await probeLlamaCppEngineRuntimeProfile(challenge, {
        pythonExecutable: environment.pythonExecutable,
        pythonPath: [environment.pythonPath],
        cacheDirectory: config.runtime.cachePath,
        cwd: process.cwd(),
        env: { HF_HOME: environment.cachePath },
      })
      : undefined }),
    contributionControl: {
      initialEnabled: controlState.contributionEnabled && !controlState.draining,
      onRemoteChange: async (enabled) => { await controlStore.setContributionEnabled(enabled); },
    },
    workAdmissionPolicy: dedicated ? () => "node_reserved_for_resident_model" : nodeWorkRejection,
    residentJobCount: () => resident?.active ?? 0,
  });
  const resourceObserver = createNodeResourceObserver(config.runtime.cachePath);
  const snapshotResourceObserver = createNodeResourceObserver(config.runtime.cachePath);
  governor = new NodeResourceGovernor(
    config.limits,
    resourceObserver,
    async (code) => {
      // Protective hold only: no persisted pause, no stop. Admission closes
      // through nodeWorkRejection; the hold clears itself with hysteresis.
      lastIncident = { code, occurredAt: new Date().toISOString() };
      console.warn(`node_resource_hold:${code}`);
      await host.writeHealth("ready", config.revision, code).catch(() => undefined);
      if (code === "node_disk_limit_exceeded") void cacheEvictor?.run("limit").catch(() => undefined);
      if (resourceIncidentInterruptsWork(code)) await agent?.setContributionEnabled(false).catch(() => undefined);
      if (code === "node_ram_limit_exceeded" && !memoryHoldRestart) {
        memoryHoldRestart = setTimeout(() => {
          if (governor?.activeIncident?.code !== "node_ram_limit_exceeded") return;
          console.warn("node_resource_hold_restart:node_ram_limit_exceeded");
          void agent?.stop();
        }, MEMORY_HOLD_RESTART_MS);
        memoryHoldRestart.unref();
      }
    },
    5_000,
    {
      onObservation: (observation) => { cacheEvictor?.observe(observation.diskMiB * 1024 * 1024); },
      onRecover: async (incident) => {
        console.log(`node_resource_hold_cleared:${incident.code}`);
        if (memoryHoldRestart) clearTimeout(memoryHoldRestart);
        memoryHoldRestart = null;
        if (resourceIncidentInterruptsWork(incident.code)) {
          await holdApplicator?.restoreContributionAfterResourceHold().catch(() => undefined);
        }
        await host.writeHealth("ready", config.revision).catch(() => undefined);
      },
    },
  );
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void agent?.stop());
  }
  const running = agent.start();
  agentStarted = true;
  if (supervisorStopRequested) void agent.stop();
  await waitUntil(() => agent?.isReady === true, running, 60_000);
  const uninstall = config.uninstall
    ? new NodeUninstallScheduler(config.uninstall.manifestPath, join(host.stateDirectory, "uninstall-requests"))
    : undefined;
  const commandApplicator = new NodeCommandApplicator(
    agent, controlStore, store, config, componentLifecycle ?? undefined, uninstall, resourceWorkHold,
  );
  holdApplicator = commandApplicator;
  if (controlState.draining) await commandApplicator.restoreDrain();
  // A seed-only node has no physical runtime probe to describe.
  if (runtime.physicalProbe) {
    await writeNodeDiagnosticSnapshot(
      join(host.stateDirectory, "diagnostics.json"),
      buildNodeDiagnosticSnapshot({
        config,
        version,
        state: "ready",
        physicalProbe: runtime.physicalProbe,
      }),
    );
  }
  await host.writeHealth("ready", config.revision);
  snapshotResourceObserver.resetCpuBaseline();
  governor.start();
  memoryReplica?.start();
  magnitude?.start();
  muse?.start();
  if (pendingComponentActivation && componentLifecycle) {
    await componentLifecycle.markActivationHealthy();
    pendingComponentActivation = false;
    await commandApplicator.completeComponentActivation();
  }
  const controlSession = agent.nodeControlSession;
  if (controlSession) {
    commandClientAbort = new AbortController();
    const commandExecutor = new NodeCommandExecutor(
      join(host.stateDirectory, `commands-generation-${controlSession.generation}.json`),
      config.nodeId,
      controlSession.generation,
    );
    const reconciliationState = new NodeReconciliationStateStore(
      join(host.stateDirectory, "reconciliation.json"),
      config.nodeId,
    );
    let restartAfterReconciliation = false;
    commandClient = runNodeCommandClient({
      coordinatorUrl: environment.coordinatorUrl,
      nodeId: config.nodeId,
      session: () => agent?.nodeControlSession ?? null,
      executor: commandExecutor,
      apply: async (application) => commandApplicator.apply(application),
      signal: commandClientAbort.signal,
      reconciliation: {
        state: reconciliationState,
        snapshot: async (cursor, session) => {
          const [currentControl, currentConfig, journal, resourceObservation] = await Promise.all([
            controlStore.load(),
            store.load(),
            commandExecutor.inspect(),
            snapshotResourceObserver().catch(() => null),
          ]);
          const resourceViolation = resourceObservation ? breachedLimit(currentConfig.config.limits, resourceObservation) : "node_resource_probe_failed";
          const activeIncident = governor?.activeIncident;
          const incident = activeIncident ? { code: activeIncident.code, occurredAt: activeIncident.since }
            : lastIncident ?? (resourceViolation ? { code: resourceViolation, occurredAt: new Date().toISOString() } : null);
          return {
            schema: "mycellios-node-snapshot/1",
            nodeId: config.nodeId,
            generation: session.generation,
            cursor,
            observedAt: new Date().toISOString(),
            state: incident ? "degraded" : agent?.isReady ? "ready" : "reconnecting",
            contributionEnabled: currentControl.contributionEnabled,
            draining: currentControl.draining,
            updateChannel: currentConfig.config.updateChannel,
            limits: currentConfig.config.limits,
            policy: currentConfig.config.policy ?? DEFAULT_NODE_WORK_POLICY,
            activeCommandIds: journal.records.filter(({ state }) => state === "applying").map(({ commandId }) => commandId),
            build: { version, sourceRevision },
            runtime: { ...(resident ? { residentModels: resident.snapshot() } : {}),
              ready: agent?.isReady === true, abi: MYCELLIOS_RUNTIME_ABI, backend: runtime.verifiedGpuRuntime?.backend ?? "cpu",
              uninstallAvailable: config.uninstall !== undefined },
            ...(await updateObservation(currentConfig.config.updateChannel)),
            diagnostics: {
              capturedAt: new Date().toISOString(),
              configRevision: currentConfig.config.revision,
              capacity: {
                acceleratorCount: runtime.physicalProbe?.devices.length ?? 0,
                primaryAccelerator: device ? { name: device.name, totalMemoryMiB: detectedVramMiB,
                  offeredMemoryMiB: Math.min(detectedVramMiB, currentConfig.config.limits.maxVramMiB || detectedVramMiB) } : null,
              },
              resources: resourceObservation ? { ...resourceObservation, healthy: resourceViolation === null, violation: resourceViolation } : null,
              incident,
            },
          };
        },
        onReconciled: async ({ desiredState, acknowledgedCommandIds }) => {
          if (uninstall && await uninstall.armAcknowledged(new Set(acknowledgedCommandIds)) > 0) {
            await agent?.stop();
            return;
          }
          if (legacyResourcePause) {
            // Once per process: clear a pause the pre-eviction governor persisted,
            // only while the owner's desired state still enables contribution
            // and nothing changed the control state since startup.
            const pause = legacyResourcePause;
            legacyResourcePause = null;
            if (legacyResourcePauseIsRecoverable(pause, desiredState) && await controlStore.resumeIfUnchanged(pause.controlRevision)) {
              console.warn(`node_legacy_resource_pause_cleared:${pause.code}`);
            }
          }
          const currentControl = await controlStore.load();
          if (desiredState.drain !== currentControl.draining) await commandApplicator.reconcileDrain(desiredState.drain);
          await commandApplicator.reconcileContribution(desiredState.contributionEnabled, desiredState.drain);
          const current = await store.load();
          const limitsChanged = JSON.stringify(current.config.limits) !== JSON.stringify(desiredState.limits);
          const policyChanged = JSON.stringify(current.config.policy) !== JSON.stringify(desiredState.policy);
          if (limitsChanged || policyChanged || current.config.updateChannel !== desiredState.updateChannel) {
            await store.save({
              ...current.config,
              revision: current.config.revision + 1,
              limits: desiredState.limits,
              policy: desiredState.policy ?? DEFAULT_NODE_WORK_POLICY,
              updateChannel: desiredState.updateChannel,
            });
            restartAfterReconciliation = true;
          }
        },
        onSnapshotAcknowledged: async ({ snapshot }) => {
          lastIncident = null;
          if (restartAfterReconciliation) {
            await agent?.stop();
            return;
          }
          if (commandClientAbort?.signal.aborted) return;
          reconciledGeneration = snapshot.generation;
          controlDeadline = Date.now() + 30_000;
          if (!dedicated || !resident) return;
          if (!resident.allowed("muse")) {
            if (!resident.active) service?.controller.abort();
            return;
          }
          if (service || Date.now() < retryAfter) return;
          const controller = new AbortController();
          const done = startGguf(dedicated.manifest, dedicated.identity, dedicated.port, { resident, signal: controller.signal })
            .catch(() => {
              if (!controller.signal.aborted) {
                retryAfter = Date.now() + 60_000;
                lastIncident = { code: "resident_start_failed", occurredAt: new Date().toISOString() };
                console.warn("resident_start_failed");
              }
            }).finally(() => { service = undefined; });
          service = { controller, done };
        },
      },
      onError: (error) => {
        const code = safeIncidentCode(error instanceof Error ? error.message : "node_command_client_error");
        lastIncident = { code, occurredAt: new Date().toISOString() };
        void host.writeHealth("ready", config.revision, code).catch(() => undefined);
      },
      onAcknowledged: async (command, result) => {
        if (result.state === "applied" && (commandApplicator.takeRestartAfterAck(command.id) || await commandApplicator.armStopAfterAck(command.id))) {
          await agent?.stop();
        }
      },
    });
  }
  await running;
} catch (error) {
  failure = error;
  if (pendingComponentActivation && componentLifecycle) {
    try {
      await componentLifecycle.rollbackFailedActivation();
      pendingComponentActivation = false;
    } catch (rollbackError) {
      failure = new AggregateError([error, rollbackError], "node_component_activation_and_rollback_failed");
    }
  }
  throw failure;
} finally {
  commandClientAbort?.abort();
  service?.controller.abort();
  await service?.done;
  await commandClient?.catch(() => undefined);
  governor?.stop();
  cacheEvictor?.stop();
  if (memoryHoldRestart) clearTimeout(memoryHoldRestart);
  await artifactSeed?.stop().catch(() => undefined);
  magnitude?.stop();
  await muse?.stop();
  await memoryReplica?.stop().catch(() => undefined);
  await agent?.stop().catch(() => undefined);
  await componentInUseLease?.release().catch(() => undefined);
  try {
    await host.release(
      config.revision,
      failure ? "failed" : "stopped",
      failure instanceof Error ? failure.message : failure ? String(failure) : undefined,
    );
  } finally {
    // The supervisor owns an IPC channel. Disconnect after shutdown so a
    // completed child cannot stay alive and prevent the supervisor restart.
    if (process.connected) process.disconnect();
  }
}

async function updateObservation(channel: "dev" | "stable"): Promise<{ updates?: NodeUpdateObservation }> {
  const platform = process.platform;
  const arch = process.arch;
  if ((platform !== "win32" && platform !== "linux" && platform !== "darwin") || (arch !== "x64" && arch !== "arm64")) return {};
  let activeManifestId: `sha256:${string}` | null = null;
  if (componentLifecycle) {
    const state = await readComponentInstallState(componentLifecycle.storageRoot).catch(() => null);
    activeManifestId = (state?.channels[channel]?.manifestId as `sha256:${string}` | undefined) ?? null;
  }
  return { updates: {
    // Automatic updates need the signed trust anchor and the supervising bootstrap.
    capable: componentLifecycle !== null && supervisedBootstrapRoot !== null
      && (componentUpdates?.pinnedKeys[channel].length ?? 0) > 0,
    channel, platform, arch, activeManifestId, nodeApp: nodeAppSource,
  } };
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function defaultNodeConfigurationPath(): string {
  if (process.platform === "win32") {
    const root = process.env.PROGRAMDATA;
    if (!root) throw new Error("mycellios_node_programdata_is_missing");
    return join(root, "mycellios", "node.json");
  }
  if (process.platform === "darwin") return "/Library/Application Support/mycellios/node.json";
  return "/etc/mycellios/node.json";
}

async function waitUntil(
  predicate: () => boolean,
  running: Promise<void>,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("mycellios_node_ready_timeout");
    await Promise.race([
      running.then(() => { throw new Error("mycellios_node_stopped_before_ready"); }),
      new Promise<void>((resolve) => setTimeout(resolve, 100)),
    ]);
  }
}

function packageVersion(): string {
  const document = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  ) as { version?: unknown };
  if (typeof document.version !== "string" || !document.version.trim()) {
    throw new Error("mycellios_node_package_version_is_invalid");
  }
  return document.version;
}

function platformSecretStore(): ProtectedSecretStore {
  if (process.platform === "linux") return new LinuxSystemdCredentialStore(
    join(dirname(config.coordinator.identityPath), "protected"),
  );
  if (process.platform === "darwin") return new MacOsKeychainSecretStore();
  if (process.platform === "win32") {
    const root = process.env.PROGRAMDATA;
    if (!root) throw new Error("mycellios_node_programdata_is_missing");
    return new WindowsDpapiSecretStore(join(root, "mycellios", "protected-identity"));
  }
  throw new Error(`mycellios_node_protected_identity_backend_is_unsupported:${process.platform}`);
}

function safeIncidentCode(value: string): string {
  const code = value.match(/^[a-zA-Z0-9_.:-]{1,120}/)?.[0];
  if (!code || /(authorization|cookie|credential|password|secret|token|api[-_]?key)/i.test(code) || /[A-Za-z0-9_-]{32,}/.test(code)) {
    return "unclassified_error";
  }
  return code;
}
