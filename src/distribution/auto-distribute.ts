import { createRootRecoveryProbe, verifyRootHealth, type RootRecoveryProbe } from "./activation-recovery-probe.js";
import { spawn } from "node:child_process";
import { prepareLaunchAgents } from "./launch-preparation.js";
import { normalizeTcpWritePolicy } from "./tcp-write-arguments.js";
import { normalizeStartupPolicy } from "./startup-policy.js";
import { MAX_LOOKAHEAD_TOKENS } from "./lookahead-arguments.js";
import type { FleetResourcePlan } from "./fleet-resource-roles.js";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { EVIDENCE_CHALLENGE_TTL_MS } from "../contracts/evidence-challenge.js";
import { ggufManifestReferenceFields, matchesGgufManifestReference } from "../contracts/gguf-tensor-manifest.js";
import { MODEL_PROFILE_SCHEMA, type CompiledModelProfile } from "./compiled-model-profile.js";
import { compileGgufModelProfile, ggufNativeModelIdentity, loadGgufManifest } from "./gguf-model-profile.js";
import type { NativeBuildIdentity } from "../contracts/build-identity.js";
import { workerConfigSchema, type WorkerConfig } from "../contracts/schemas.js";
import { readNativeRuntimeBuildMetadata } from "../core/native-build-identity.js";
import { WorkerAgent } from "../worker/agent.js";
import { WorkerRegistrationError } from "../worker/registration-error.js";
import {
  loadOrCreateWorkerAdmissionCredential,
  workerAdmissionSigner,
} from "../worker/admission-credential.js";
import { activationCodec } from "./codecs.js";
import { evaluateDistributionPlan, llamaCppSequenceSlots, stageMemoryBytes } from "./cost-model.js";
import { automaticSearchOptions, TopologyBeamPlanner } from "./planners.js";
import { activationStartupObservation, type ActivationStartupObservation } from "./activation-startup-observation.js";
import { enumerateDenseCandidates, type DenseCandidateOffer } from "./dense-candidates.js";
import { HttpLaunchAgent } from "./launch-agent-rpc.js";
import {
  LocalProcessAgent,
  PythonLaunchSupervisor,
  type LaunchAgent,
  type LaunchSupervisorSnapshot,
} from "./launch-supervisor.js";
import type { ModelDeployment } from "../contracts/types.js";
import {
  compilePythonLaunchDescription,
  type PythonPipelineLaunchDescription,
} from "./python-launcher.js";
import {
  buildRuntimePipelineManifest,
  distributionTopology,
  type RuntimePipelineManifestV2,
  type RuntimePlanRequest,
  type RuntimeTopology,
} from "./runtime-manifest.js";
import type {
  DirectedLinkProfile,
  DistributionPlan,
  DistributionWorkload,
  StagePlacement,
} from "./types.js";
import { UNMEASURED_RTT_MS } from "../core/rtt.js";
import { browserLayerRuntimeEnvironment } from "./process-environment.js";
import { largestExpertChunk, MAX_LLAMA_CPP_WAITING_TOKENS, NATIVE_GGUF_SOURCE_SCHEMA } from "./native-gguf-source.js";

export const AUTO_DISTRIBUTE_SCHEMA = "gdlp-auto-distribute/1";
export { MODEL_PROFILE_SCHEMA, type CompiledModelProfile } from "./compiled-model-profile.js";
const MIB = 1024 * 1024;
/** Of the conversations that wait in RAM. Their tokens are what costs, and they have their own limit. */
const MAX_WAITING_SESSIONS = 64;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ENVIRONMENT_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const endpointSchema = z
  .object({
    host: z.string().min(1).max(253),
    port: z.number().int().min(1).max(65_535),
  })
  .strict();

const agentSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("local") }).strict(),
  z.object({ kind: z.literal("managed") }).strict(),
  z
    .object({
      kind: z.literal("http"),
      endpoint: z.url(),
      authTokenEnv: z.string().regex(ENVIRONMENT_NAME).optional(),
      requestTimeoutMs: z.number().int().min(1_000).max(300_000).default(30_000),
    })
    .strict(),
]);

const nodeSchema = z
  .object({
    id: z.string().regex(IDENTIFIER),
    region: z.string().min(1).max(128),
    endpoint: endpointSchema,
    memoryMiB: z.number().int().min(512),
    hostMemoryMiB: z.number().int().positive().max(Number.MAX_SAFE_INTEGER / MIB).optional(),
    deviceMemorySharesHost: z.boolean().optional(),
    reserveMiB: z.number().int().nonnegative().default(256),
    decodeScale: z.number().positive().finite().default(1),
    prefillScale: z.number().positive().finite().default(1),
    codecScale: z.number().positive().finite().default(1),
    maxStageLayers: z.number().int().positive().optional(),
    stageRoles: z.array(z.enum(["head", "middle", "tail"])).min(1).max(3)
      .refine((roles) => new Set(roles).size === roles.length, "stageRoles must be unique")
      .optional(),
    powerWatts: z.number().positive().finite().default(65),
    availability: z.number().positive().max(1).default(0.999),
    agent: agentSchema,
  })
  .strict()
  .refine((node) => node.reserveMiB < node.memoryMiB, {
    message: "reserveMiB must be smaller than memoryMiB",
    path: ["reserveMiB"],
  });

const linkSchema = z
  .object({
    from: z.string().regex(IDENTIFIER),
    to: z.string().regex(IDENTIFIER),
    oneWayLatencyMs: z.number().nonnegative().finite(),
    jitterP95Ms: z.number().nonnegative().finite().default(0),
    bandwidthMbps: z.number().positive().finite(),
    lossRate: z.number().min(0).max(0.9).default(0),
    availability: z.number().positive().max(1).default(0.999),
    evidence: z
      .object({
        source: z.literal("runtime-probe"),
        measuredAt: z.number().int().positive(),
        validUntil: z.number().int().positive(),
        successfulSamples: z.number().int().nonnegative(),
        failedSamples: z.number().int().nonnegative(),
        transportMode: z.enum(["direct", "relay"]).default("relay"),
        fromEngineProfileId: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional(),
        toEngineProfileId: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional(),
        fromHardwareFingerprintSha256: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional(),
        toHardwareFingerprintSha256: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional(),
      })
      .strict()
      .refine((value) => value.validUntil > value.measuredAt, {
        message: "link evidence must expire after it was measured",
        path: ["validUntil"],
      })
      .refine((value) => {
        const binding = [
          value.fromEngineProfileId,
          value.toEngineProfileId,
          value.fromHardwareFingerprintSha256,
          value.toHardwareFingerprintSha256,
        ];
        return binding.every((entry) => entry === undefined)
          || binding.every((entry) => entry !== undefined);
      }, {
        message: "certified link evidence binding must be complete",
        path: ["fromEngineProfileId"],
      })
      .optional(),
  })
  .strict();

export const autoDistributionConfigSchema = z
  .object({
    schema: z.literal(AUTO_DISTRIBUTE_SCHEMA),
    model: z
      .object({
        source: z.string().min(1).max(4_096),
        revision: z.string().min(1).max(512).nullable().default(null),
        publicName: z.string().regex(IDENTIFIER),
      })
      .strict(),
    nodes: z.array(nodeSchema).min(1).max(64),
    links: z.array(linkSchema).max(4_032).default([]),
    distribution: z
      .object({
        minimumStages: z.number().int().min(1).max(8).default(2),
        measuredLinksOnly: z.boolean().optional(),
        maximumStages: z.number().int().min(1).max(8).default(4),
        eligibleNodeIds: z.array(z.string().trim().min(1).max(256)).min(1).max(64)
          .refine((ids) => new Set(ids).size === ids.length, "eligibleNodeIds must be unique")
          .optional(),
        allowLossyActivation: z.boolean().default(false),
      })
      .strict()
      .superRefine((value, context) => {
        if (value.eligibleNodeIds && value.eligibleNodeIds.length < value.minimumStages) {
          context.addIssue({ code: "custom", path: ["eligibleNodeIds"],
            message: "eligibleNodeIds must cover minimumStages" });
        }
      })
      .default({ minimumStages: 2, maximumStages: 4, allowLossyActivation: false }),
    workload: z
      .object({
        promptTokens: z.number().int().positive().default(128),
        outputTokens: z.number().int().positive().default(128),
        contextTokens: z.number().int().positive().default(4_096),
        concurrentSequences: z.number().int().positive().default(1),
        minRouteAvailability: z.number().positive().max(1).default(0.9),
        batchWindowMs: z.number().nonnegative().finite().default(2),
        p95: z.boolean().default(true),
      })
      .strict()
      .default({
        promptTokens: 128,
        outputTokens: 128,
        contextTokens: 4_096,
        concurrentSequences: 1,
        minRouteAvailability: 0.9,
        batchWindowMs: 2,
        p95: true,
      }),
    runtime: z
      .object({
        pythonExecutable: z.string().min(1).max(4_096),
        stagePythonExecutable: z.string().min(1).max(4_096).optional(),
        stagePackageIdentities: z.record(z.string(),z.string().regex(/^sha256:[a-f0-9]{64}$/)).optional(),
        // Pinned GGUF every node builds its stage from (native-gguf-source.ts);
        // the launcher validates it again when it compiles the description.
        nativeGgufSource: z.object({
          schema: z.literal(NATIVE_GGUF_SOURCE_SCHEMA),
          artifactUrl: z.string().url().max(2_048),
          artifactSha256: z.string().regex(/^[0-9a-f]{64}$/),
          artifactSizeBytes: z.number().int().positive().safe(),
          ...ggufManifestReferenceFields,
          executor: z.enum(["torch", "llama-cpp"]),
        }).strict().refine(matchesGgufManifestReference, "gguf_tensor_manifest_reference_is_invalid").optional(),
        pythonPath: z.string().min(1).max(4_096).default("python"),
        hfHome: z.string().min(1).max(4_096).default("runtime/hf-cache"),
        apiEndpoint: endpointSchema,
        apiAdvertiseHost: z.string().min(1).max(253).default("127.0.0.1"),
        returnEndpoint: endpointSchema,
        returnBindHost: z.string().min(1).max(253).default("0.0.0.0"),
        threadsPerStage: z.number().int().positive().max(1_024).default(1),
        tcpWriteChunkBytes: z.number().int().min(64).max(1_048_576).optional(),
        independentParallelStartup: z.boolean().optional(),
        rootStartupDelayMs: z.number().int().nonnegative().max(60_000).optional(),
        prefillInflightChunks: z.number().int().min(1).max(64).optional(),
        // Guessed words behind the pending one. The root must run a version that knows the option.
        lookaheadTokens: z.number().int().min(1).max(MAX_LOOKAHEAD_TOKENS).optional(),
        // Conversations kept for their next message, each one in a sequence of its own.
        llamaCppRetainedSessions: z.number().int().min(0).max(3).optional(),
        // Or as many as fit in these tokens, in the RAM of each node. Every node must know the option.
        llamaCppWaitingTokens: z.number().int().min(1).max(MAX_LLAMA_CPP_WAITING_TOKENS).optional(),
        connectTimeoutSeconds: z.number().positive().max(86_400).default(300),
        operationTimeoutSeconds: z.number().positive().max(86_400).optional(),
        routeProbeIntervalSeconds: z.number().nonnegative().max(86_400).optional(),
        routeProbeTimeoutSeconds: z.number().positive().max(86_400).optional(),
        readinessTimeoutMs: z.number().int().positive().max(86_400_000).default(600_000),
        maxOutputTokens: z.number().int().positive().max(32_768).default(2_048),
      })
      .strict(),
    canary: z
      .object({
        prompt: z.string().min(1).max(100_000).default("Reply with only OK. /no_think"),
        maxTokens: z.number().int().positive().max(512).default(16),
        timeoutMs: z.number().int().min(1_000).max(900_000).default(300_000),
      })
      .strict()
      .default({
        prompt: "Reply with only OK. /no_think",
        maxTokens: 16,
        timeoutMs: 300_000,
      }),
    coordinator: z
      .object({
        url: z.url(),
        region: z.string().min(1).max(128),
        networkTokenEnv: z.string().regex(ENVIRONMENT_NAME).optional(),
        maxConcurrency: z.number().int().positive().max(1_024).default(1),
      })
      .strict()
      .optional(),
    artifactsDirectory: z.string().min(1).max(4_096).optional(),
  })
  .strict()
  .superRefine((config, context) => {
    const ids = new Set<string>();
    const endpoints = new Set<string>();
    for (const [index, node] of config.nodes.entries()) {
      if (ids.has(node.id)) {
        context.addIssue({ code: "custom", message: "duplicate node id", path: ["nodes", index, "id"] });
      }
      ids.add(node.id);
      const endpoint = `${node.endpoint.host}:${node.endpoint.port}`;
      if (endpoints.has(endpoint)) {
        context.addIssue({ code: "custom", message: "duplicate stage endpoint", path: ["nodes", index, "endpoint"] });
      }
      endpoints.add(endpoint);
    }
    if (config.distribution.minimumStages > config.distribution.maximumStages) {
      context.addIssue({
        code: "custom",
        message: "minimumStages cannot exceed maximumStages",
        path: ["distribution", "minimumStages"],
      });
    }
    if (config.distribution.minimumStages > Math.min(config.nodes.length, 8)) {
      context.addIssue({
        code: "custom",
        message: "minimumStages exceeds available nodes",
        path: ["distribution", "minimumStages"],
      });
    }
    for (const [index, link] of config.links.entries()) {
      if (!ids.has(link.from) || !ids.has(link.to) || link.from === link.to) {
        context.addIssue({
          code: "custom",
          message: "link must reference two different configured nodes",
          path: ["links", index],
        });
      }
    }
  });

export type AutoDistributionConfig = z.infer<typeof autoDistributionConfigSchema>;

export interface AutoDistributionCompilation {
  profile: CompiledModelProfile;
  request: RuntimePlanRequest;
  manifest: RuntimePipelineManifestV2;
  launch: PythonPipelineLaunchDescription;
  boundaries: number[];
  /** Scheduling decisions, not evidence that support transfers completed. */
  resourceRoles?: FleetResourcePlan;
}

export interface AutoDistributionRunResult extends AutoDistributionCompilation {
  health: Record<string, unknown>;
  canaryText: string;
  canaryMetrics: AutoDistributionCanaryMetrics;
  canaryEvidence?: AutoDistributionCanarySample[];
  activationStartupObservation?: ActivationStartupObservation;
  observedExecution?: NonNullable<ModelDeployment["execution"]>;
  workerId: string | null;
}

export interface AutoDistributionCanaryMetrics {
  /** Client wall time through complete response parsing, independent of server metrics. */
  totalRequestMs?: number;
  requestSha256?: string;
  outputTokenIdsSha256?: string;
  outputTokenHashScheme?: "gdlp-output-token-ids-v1";
  reusedKvTokens?: number;
  completionTokens: number;
  ttftMs: number;
  tpotMs: number;
  pipelineMs: number;
  measuredTokensPerSecond: number;
}

export interface AutoDistributionCanarySample {
  requestSha256: string;
  sampleId: string;
  outputTokens: number;
  activeMs: number;
  ttftMs: number;
  completed: true;
  totalRequestMs: number;
  measuredAt: number;
  outputSha256?: string;
  outputHashScheme?: "gdlp-output-token-ids-v1";
  reusedKvTokens?: number;
}

export interface AutoDistributionRunOptions {
  /** A managed coordinator checks the exact cell after its independent challenge. */
  cellIsPublished?: (cell: DistributionCellIdentity) => Promise<boolean>;
  /** Experimental cold-start policy; qualify complete requests before enabling. */
  independentParallelStartup?: boolean;
  resolveManagedAgent?: (
    nodeId: string,
    launch: PythonPipelineLaunchDescription,
  ) => LaunchAgent | undefined | Promise<LaunchAgent | undefined>;
  onProgress?: (event: AutoDistributionProgressEvent) => void;
  /**
   * Atomic publication hook. It runs after health and real inference canary
   * succeed, but before the model is announced as active.
   */
  onActivated?: (result: AutoDistributionRunResult, recoveryProbe?: RootRecoveryProbe) => void | Promise<void>;
  /** Exact native release cohort announced by the generated cell worker. */
  workerBuildIdentity?: NativeBuildIdentity;
  /** Runtime version paired with workerBuildIdentity. */
  workerAgentVersion?: string;
}

export interface DistributionCellIdentity {
  workerId: string;
  model: string;
  modelDigest: string;
  activationId: string;
}

export interface AutoDistributionProgressEvent {
  phase: "preparing_nodes" | "preparing_artifact" | "artifact_ready" | "launching_stages" | "stage_loading" | "stage_ready" | "stages_ready" | "checking_health" | "running_canary" | "publishing_model" | "active" | "failed";
  message: string;
  nodeId?: string;
  processId?: string;
  device?: string;
  details?: string[];
}

export function parseAutoDistributionConfig(value: unknown): AutoDistributionConfig {
  return autoDistributionConfigSchema.parse(value);
}

/** For a GGUF route, inspect its pinned index without downloading checkpoint weights. */
export async function profileCompatibleModel(
  config: AutoDistributionConfig,
  cwd = process.cwd(),
  environment: NodeJS.ProcessEnv = process.env,
): Promise<CompiledModelProfile> {
  const gguf = config.runtime.nativeGgufSource;
  if (gguf) {
    const { source, revision } = config.model;
    if (!revision || !/^[a-f0-9]{40}$/.test(revision) || !/^[\w.-]+\/[\w.-]+$/.test(source)) {
      throw new Error("native_gguf_profile_requires_pinned_hub_tokenizer");
    }
    const manifest = await loadGgufManifest({
      ...gguf, sha256: gguf.artifactSha256, sizeBytes: gguf.artifactSizeBytes,
    });
    return compileGgufModelProfile(manifest, {
      modelId: source, canonicalSource: `hf://${source}`, canonicalRevision: revision,
    });
  }
  return profileCompatibleModelWithRuntime({
    source: config.model.source,
    revision: config.model.revision,
    pythonExecutable: absoluteFrom(cwd, config.runtime.pythonExecutable),
    pythonPath: absoluteFrom(cwd, config.runtime.pythonPath),
    hfHome: absoluteFrom(cwd, config.runtime.hfHome),
    cwd,
    environment,
  });
}

export interface CompatibleModelProfileRuntime {
  source: string;
  revision: string | null;
  pythonExecutable: string;
  pythonPath: string;
  hfHome: string;
  cwd?: string;
  environment?: NodeJS.ProcessEnv;
}

/**
 * Profile a model with an explicitly selected, already-provisioned runtime.
 * Local development and the coordinator container use the same path, so this
 * gate can be exercised without packaging or publishing a desktop release.
 */
export async function profileCompatibleModelWithRuntime(
  options: CompatibleModelProfileRuntime,
): Promise<CompiledModelProfile> {
  const cwd = options.cwd ?? process.cwd();
  const args = ["-m", "distributed_runtime.profile", options.source];
  if (options.revision !== null) args.push("--revision", options.revision);
  const stdout = await runCaptured(options.pythonExecutable, args, cwd, {
    ...(options.environment ?? process.env),
    PYTHONPATH: options.pythonPath,
    HF_HOME: options.hfHome,
    // Xet reconstruction can exceed the coordinator's memory limit on a cold cache.
    HF_HUB_DISABLE_XET: "1",
    TOKENIZERS_PARALLELISM: "false",
  });
  return validateCompiledProfile(JSON.parse(stdout) as unknown);
}

export function compileAutoDistribution(
  configValue: AutoDistributionConfig,
  profileValue: CompiledModelProfile,
  /** Server-owned candidate; normal manifest validation still applies. */
  phasePlans?: NonNullable<RuntimePlanRequest["phasePlans"]>,
): AutoDistributionCompilation {
  const config = parseAutoDistributionConfig(configValue);
  const profile = validateCompiledProfile(profileValue);
  if (phasePlans !== undefined && (!phasePlans.prefill || !phasePlans.decode)) {
    throw new Error("automatic_candidate_requires_both_phases");
  }
  const gguf = config.runtime.nativeGgufSource;
  if (gguf === undefined) assertCompatibleProfile(profile);
  else if (profile.source.format !== "gguf") throw new Error("native_gguf_source_requires_gguf_profile");
  else {
    // Profiles outlive a planning attempt. Do not reserve memory for another
    // artifact or load a different tokenizer after a config refresh.
    const { source } = profile;
    if (source.gguf?.tensorManifestId !== gguf.tensorManifestId
      || source.gguf.sha256 !== gguf.artifactSha256
      || source.gguf.sizeBytes !== gguf.artifactSizeBytes
      || (gguf.tensorManifest && ggufNativeModelIdentity(gguf.tensorManifest) !== source.artifactIdentity)
      || source.snapshotIdentityUint64Hex !== source.artifactIdentity.slice(7, 23)
    ) throw new Error("native_gguf_profile_artifact_mismatch");
    if (source.model !== config.model.source || source.canonicalSource !== `hf://${config.model.source}`
      || !/^[0-9a-f]{40}$/.test(source.canonicalRevision ?? "")
      || (config.model.revision !== null && config.model.revision !== "main" && config.model.revision !== source.canonicalRevision)
    ) throw new Error("native_gguf_profile_tokenizer_mismatch");
  }
  const topology = runtimeTopology(config);
  const workload = distributionWorkload(config);
  const retained = config.runtime.llamaCppRetainedSessions ?? 0;
  const waiting = config.runtime.llamaCppWaitingTokens;
  if ((retained || waiting) && gguf?.executor !== "llama-cpp") {
    throw new Error("automatic_retained_slots_require_llama_cpp");
  }
  if (retained && waiting) throw new Error("automatic_retained_slots_and_waiting_tokens_are_exclusive");
  if (gguf?.executor === "llama-cpp") {
    workload.llamaCppSlots = llamaCppSequenceSlots(workload.concurrentSequences, retained);
    if (waiting) workload.llamaCppWaitingTokens = waiting;
  }
  const request: RuntimePlanRequest = {
    model: structuredClone(profile.model),
    modelRevision: profile.source.artifactIdentity,
    tokenizerId: profile.source.artifactIdentity,
    topology,
    workload,
    allowLossyActivation: config.distribution.allowLossyActivation,
    ...(phasePlans === undefined ? {} : { phasePlans: structuredClone(phasePlans) }),
  };
  let manifest = buildRuntimePipelineManifest(request);
  if (manifest.plans.decode.stages.length < config.distribution.minimumStages) {
    if (phasePlans !== undefined) throw new Error("automatic_candidate_below_minimum_stages");
    const forced = exactStagePlan(request, config.distribution.minimumStages, manifest);
    request.phasePlans = { prefill: forced, decode: forced };
    manifest = buildRuntimePipelineManifest(request);
  }
  assertRootOwnsReturnEndpoint(config, manifest);
  const cwd = process.cwd();
  const snapshotIdentity = BigInt(`0x${profile.source.snapshotIdentityUint64Hex}`).toString(10);
  const launch = compilePythonLaunchDescription(manifest, {
    apiEndpoint: config.runtime.apiEndpoint,
    returnEndpoint: config.runtime.returnEndpoint,
    returnBindHost: config.runtime.returnBindHost,
    runtimeModel: {
      source: config.model.source,
      // A GGUF route's weights are pinned by its manifest; the root loads only
      // its tokenizer from the source, so no Hub commit names the artifact.
      revision: gguf ? null : profile.source.snapshotCommit ?? config.model.revision,
      snapshotIdentity,
      artifactIdentity: profile.source.artifactIdentity,
      canonicalSource: profile.source.canonicalSource,
      canonicalRevision: profile.source.canonicalRevision,
    },
    publicModelName: config.model.publicName,
    ...(config.runtime.stagePackageIdentities === undefined ? {} : {stagePackageIdentities: config.runtime.stagePackageIdentities}),
    ...(gguf === undefined ? {} : { nativeGgufSource: {
      ...structuredClone(gguf),
      ...(workload.llamaCppSlots === undefined ? {} : {
        llamaCpp: {
          contextTokens: workload.contextTokens, maxSequences: workload.llamaCppSlots,
          ...(waiting ? { waitingTokens: waiting } : {}),
          ...(profile.inspection.architecture === "qwen3moe" ? {
            maxChunkTokens: largestExpertChunk(
              slowestLinkMbps(manifest, topology),
              manifest.hiddenSize * activationCodec(manifest.plans.prefill.activationCodec).bytesPerElement,
            ),
          } : {}),
        },
      }),
    } }),
    ...(gguf?.executor !== "llama-cpp" ? {} : waiting
      ? { maxRetainedSessions: MAX_WAITING_SESSIONS, maxRetainedSessionTokens: waiting }
      : { maxRetainedSessions: retained }),
    pythonExecutable: config.runtime.stagePythonExecutable ?? absoluteFrom(cwd, config.runtime.pythonExecutable),
    threadsPerStage: config.runtime.threadsPerStage,
    ...normalizeTcpWritePolicy(config.runtime),
    ...normalizeStartupPolicy(config.runtime),
    ...(config.runtime.prefillInflightChunks === undefined ? {} : {
      prefillInflightChunks: config.runtime.prefillInflightChunks,
    }),
    // A plan may still place the whole model on one node, where nothing waits.
    ...(config.runtime.lookaheadTokens === undefined || manifest.plans.decode.stages.length < 2 ? {} : {
      lookaheadTokens: config.runtime.lookaheadTokens,
    }),
    connectTimeoutSeconds: config.runtime.connectTimeoutSeconds,
    ...(config.runtime.operationTimeoutSeconds === undefined ? {} : { operationTimeoutSeconds: config.runtime.operationTimeoutSeconds }),
    ...(config.runtime.routeProbeIntervalSeconds === undefined ? {} : { routeProbeIntervalSeconds: config.runtime.routeProbeIntervalSeconds }),
    ...(config.runtime.routeProbeTimeoutSeconds === undefined ? {} : { routeProbeTimeoutSeconds: config.runtime.routeProbeTimeoutSeconds }),
    batchWindowMs: config.workload.batchWindowMs,
    maxOutputTokens: config.runtime.maxOutputTokens,
  });
  return {
    profile,
    request,
    manifest,
    launch,
    boundaries: stageBoundaries(manifest),
  };
}

/** Of those that carry the prompts. A single node has none. */
function slowestLinkMbps(manifest: RuntimePipelineManifestV2, { links }: RuntimeTopology): number {
  const members = manifest.plans.prefill.stages.map((stage) => stage.anchor.memberId);
  return Math.min(...members.slice(1).map((to, index) =>
    links.find((link) => link.from === members[index] && link.to === to)?.bandwidthMbps ?? 0));
}

/**
 * The last stage dials the return endpoint and the coordinator calls the API on
 * whichever node the planner chose as root. When a route crosses machines, both
 * must name that root node; otherwise the tail dials the wrong host and only
 * times out minutes later. Pin the root with `stageRoles: ["head"]` when the
 * endpoints are fixed. Managed agents reach the root through their own tunnel.
 */
function assertRootOwnsReturnEndpoint(
  config: AutoDistributionConfig,
  manifest: RuntimePipelineManifestV2,
): void {
  const stageNodes = manifest.plans.decode.stages.map((stage) =>
    config.nodes.find((node) => node.id === stage.anchor.memberId));
  const root = stageNodes[0];
  if (!root || root.agent.kind === "managed") return;
  const remoteRoot = root.agent.kind === "http";
  const crossesMachines = stageNodes.some((node) => node?.agent.kind === "http");
  if (!crossesMachines) return;
  const mismatch = (field: string, value: string) =>
    new Error(
      `auto_distribute_root_endpoint_mismatch:${root.id}:${field}=${value}:expected=${root.endpoint.host}`
      + ` (the planner placed the root on ${root.id}; set ${field} to its address`
      + ` or pin the root with stageRoles ["head"])`,
    );
  if (config.runtime.returnEndpoint.host !== root.endpoint.host) {
    throw mismatch("returnEndpoint.host", config.runtime.returnEndpoint.host);
  }
  if (remoteRoot && config.runtime.apiAdvertiseHost !== root.endpoint.host) {
    throw mismatch("apiAdvertiseHost", config.runtime.apiAdvertiseHost);
  }
}

/** Constructs calibration launches without first requiring a resident default route. */
export function compileDenseCalibrationCandidates(
  configValue: AutoDistributionConfig, profileValue: CompiledModelProfile,
  input: { offers: readonly DenseCandidateOffer[]; rootNodeId: string; now: number; maximumEvaluations?: number },
): { candidates: ReadonlyMap<string, AutoDistributionCompilation>; examined: number;
  exhaustive: boolean; requiresCalibration: true } {
  const config = parseAutoDistributionConfig(configValue);
  const profile = validateCompiledProfile(profileValue);
  assertCompatibleProfile(profile);
  const root = config.nodes.find(node => node.id === input.rootNodeId);
  if (!root || root.endpoint.host !== config.runtime.apiAdvertiseHost
      || root.endpoint.host !== config.runtime.returnEndpoint.host) {
    throw new Error("dense_calibration_root_identity_mismatch");
  }
  const topology = runtimeTopology(config);
  const calibrationTopology = { ...topology, nodes: topology.nodes.map(({ ramVram, ...node }) =>
    ({ ...node, ...(ramVram === undefined ? {} : { ramVram }) })) };
  const enumerated = enumerateDenseCandidates({ model: profile.model, topology: calibrationTopology,
    workload: distributionWorkload(config), offers: input.offers, rootNodeId: input.rootNodeId,
    now: input.now, minimumStages: config.distribution.minimumStages,
    ...(input.maximumEvaluations === undefined ? {} : { maximumEvaluations: input.maximumEvaluations }) });
  const candidates = new Map<string, AutoDistributionCompilation>();
  for (const { id, plan } of enumerated.candidates) {
    candidates.set(id, compileAutoDistribution(config, profile, { prefill: plan, decode: plan }));
  }
  return { candidates, examined: enumerated.examined, exhaustive: enumerated.exhaustive, requiresCalibration: true };
}

export async function writeAutoDistributionArtifacts(
  config: AutoDistributionConfig,
  compilation: AutoDistributionCompilation,
  cwd = process.cwd(),
): Promise<string> {
  const directory = resolve(
    cwd,
    config.artifactsDirectory ?? `runtime/auto-distribute/${config.model.publicName}`,
  );
  await mkdir(directory, { recursive: true });
  await Promise.all([
    writeJson(resolve(directory, "profile.json"), compilation.profile),
    writeJson(resolve(directory, "runtime-manifest.json"), compilation.manifest),
    writeJson(resolve(directory, "python-launch.json"), compilation.launch),
    ...(compilation.resourceRoles === undefined ? [] : [
      writeJson(resolve(directory, "resource-roles.json"), compilation.resourceRoles),
    ]),
  ]);
  return directory;
}

export async function runAutoDistribution(
  configValue: AutoDistributionConfig,
  compilation: AutoDistributionCompilation,
  cwd = process.cwd(),
  environment: NodeJS.ProcessEnv = process.env,
  shutdownSignal?: AbortSignal,
  options: AutoDistributionRunOptions = {},
): Promise<AutoDistributionRunResult> {
  const activationTiming = { activationStart: performance.now(), startedAt: Date.now() / 1000 };
  const config = parseAutoDistributionConfig(configValue);
  if (options.cellIsPublished && !config.coordinator) throw new Error("managed_cell_coordinator_is_required");
  const runtimeMetadata = existsSync(resolve(cwd, "package.json"))
    ? readNativeRuntimeBuildMetadata(cwd)
    : null;
  const workerBuildIdentity =
    options.workerBuildIdentity ?? runtimeMetadata?.buildIdentity ?? undefined;
  const workerAgentVersion =
    options.workerAgentVersion
    ?? workerBuildIdentity?.version
    ?? runtimeMetadata?.version;
  if (
    workerBuildIdentity
    && workerAgentVersion !== workerBuildIdentity.version
  ) {
    throw new Error(
      `cell_build_version_mismatch:${workerBuildIdentity.version}:${workerAgentVersion ?? "missing"}`,
    );
  }
  const assignedNodeIds = new Set(compilation.launch.launchOrder.map(process => process.anchor.memberId));
  const selectedNodes = config.nodes.filter(node => assignedNodeIds.has(node.id));
  options.onProgress?.({
    phase: "preparing_nodes",
    message: `Preparing ${selectedNodes.length} network nodes.`,
    details: selectedNodes.map((node, index) => (
      `Node ${index + 1}/${selectedNodes.length}: ${node.id} · `
      + `${Math.max(0, node.memoryMiB - node.reserveMiB)} MiB available · ${node.agent.kind} agent`
    )),
  });
  const agents = await createLaunchAgents({ ...config, nodes: selectedNodes }, cwd, environment, compilation.launch, options);
  const preparationUnsubscribers = [...new Set(agents.values())].flatMap((agent) => {
    if (!agent.subscribeRuntimePreparation) return [];
    return [agent.subscribeRuntimePreparation((event) => {
      const nodeId = compilation.launch.launchOrder.find(
        (process) => process.stageIndex === event.stageIndex,
      )?.anchor.memberId;
      const layers = `${event.layerStart}–${Math.max(event.layerStart, event.layerEnd - 1)}`;
      options.onProgress?.({
        phase: event.state === "preparing" ? "preparing_artifact" : "artifact_ready",
        message: event.state === "preparing"
          ? `Preparing verified layers ${layers}${nodeId ? ` on ${nodeId}` : ""}.`
          : `Verified layers ${layers}${nodeId ? ` are cached on ${nodeId}` : " are cached"}.`,
        ...(nodeId ? { nodeId } : {}),
        details: [
          `Stage: ${event.stageIndex + 1}`,
          `Layers: ${layers}`,
          ...(event.weightsSizeBytes !== undefined
            ? [`Verified package: ${(event.weightsSizeBytes / (1024 * 1024)).toFixed(1)} MiB`]
            : []),
          ...(event.packageId ? [`Package: sha256:${event.packageId}`] : []),
        ],
      });
    })];
  });
  const supervisor = new PythonLaunchSupervisor(compilation.launch, {
    resolveAgent: (nodeId) => agents.get(nodeId),
    readinessTimeoutMs: config.runtime.readinessTimeoutMs,
    ...(options.independentParallelStartup === undefined ? {} : {
      independentParallelStartup: options.independentParallelStartup,
    }),
  });
  let worker: WorkerAgent | null = null;
  let workerPromise: Promise<void> | null = null;
  let runtimeProxy: { host: string; port: number; close(): Promise<void> } | null = null;
  const stageCount = new Set(compilation.launch.launchOrder.map((process) => process.stageIndex)).size;
  let readyProcesses = 0;
  const unsubscribeTelemetry = supervisor.subscribe((event) => {
    if (
      (event.type !== "process_starting" && event.type !== "process_ready")
      || !event.processId
    ) return;
    const process = compilation.launch.launchOrder.find((candidate) => candidate.processId === event.processId);
    if (!process) return;
    const device = requestedLaunchDevice(process);
    const layerLabel = `${process.layerStart}–${Math.max(process.layerStart, process.layerEnd - 1)}`;
    if (event.type === "process_starting") {
      options.onProgress?.({
        phase: "stage_loading",
        message: `Stage ${process.stageIndex + 1}/${stageCount} is loading layers ${layerLabel} on ${process.anchor.memberId}.`,
        nodeId: process.anchor.memberId,
        processId: process.processId,
        ...(device ? { device } : {}),
        details: [
          `Stage: ${process.stageIndex + 1} of ${stageCount}`,
          `Layers: ${layerLabel} of ${process.totalLayers}`,
          `Node: ${process.anchor.memberId}`,
          `Runtime: ${process.kind}`,
          ...(device ? [`Device: ${device}`] : []),
          `Processes ready: ${readyProcesses}/${compilation.launch.launchOrder.length}`,
        ],
      });
      return;
    }
    readyProcesses += 1;
    options.onProgress?.({
      phase: "stage_ready",
      message: `Stage ${process.stageIndex + 1}/${stageCount} is ready on ${process.anchor.memberId}.`,
      nodeId: process.anchor.memberId,
      processId: process.processId,
      ...(device ? { device } : {}),
      details: [
        `Stage: ${process.stageIndex + 1} of ${stageCount}`,
        `Layers loaded: ${layerLabel} of ${process.totalLayers}`,
        `Node: ${process.anchor.memberId}`,
        `Processes ready: ${readyProcesses}/${compilation.launch.launchOrder.length}`,
      ],
    });
  });
  try {
    await prepareLaunchAgents(compilation.launch, agents, shutdownSignal);
    options.onProgress?.({
      phase: "launching_stages",
      message: `Launching ${compilation.manifest.plans.decode.stages.length} distributed model stages.`,
    });
    await supervisor.start(shutdownSignal);
    options.onProgress?.({ phase: "stages_ready", message: "All model stages reported ready." });
    const rootProcess = compilation.launch.launchOrder.find((process) => process.kind === "root-engine");
    if (!rootProcess) throw new Error("distributed_root_process_is_missing");
    const rootAgent = agents.get(rootProcess.anchor.memberId);
    runtimeProxy = rootAgent?.createRuntimeProxy
      ? await rootAgent.createRuntimeProxy(rootProcess.apiEndpoint.port)
      : null;
    const apiBaseUrl = runtimeProxy
      ? `http://${runtimeProxy.host}:${runtimeProxy.port}`
      : `http://${config.runtime.apiAdvertiseHost}:${config.runtime.apiEndpoint.port}`;
    options.onProgress?.({ phase: "checking_health", message: "Checking the distributed pipeline health." });
    const healthIdentity = { model: config.model.publicName,
      artifactIdentity: compilation.profile.source.artifactIdentity,
      stages: compilation.boundaries.length - 1, boundaries: compilation.boundaries };
    const health = await verifyRootHealth(apiBaseUrl, healthIdentity);
    options.onProgress?.({ phase: "running_canary", message: "Running a real inference canary across the network." });
    const canary = await runCanary(apiBaseUrl, config, activationTiming);
    const execution = requireDenseExecutionTelemetry(compilation, supervisor.snapshot());
    if (config.coordinator) {
      options.onProgress?.({ phase: "publishing_model", message: "Canary passed. Publishing the model to the network." });
      const workerConfig = buildCellWorkerConfig(
        config,
        compilation,
        apiBaseUrl,
        health.pipeline_snapshot_identity as string,
        execution,
      );
      const token = optionalSecret(environment, config.coordinator.networkTokenEnv);
      const legacyCredentialPath = resolve(
        cwd,
        environment.MYCELLIOS_WORKER_CREDENTIAL_PATH
          ?? "runtime/worker-admission-credential.json",
      );
      const cellIdentity = automaticCellIdentity(config, compilation);
      const cellCredentialPath = automaticCellCredentialPath(legacyCredentialPath, cellIdentity);
      const createCellWorker = (credentialPath: string) => new WorkerAgent(workerConfig, {
        coordinatorUrl: config.coordinator!.url,
        admissionSigner: workerAdmissionSigner(
          loadOrCreateWorkerAdmissionCredential(credentialPath),
        ),
        ...(workerAgentVersion ? { agentVersion: workerAgentVersion } : {}),
        ...(workerBuildIdentity ? { buildIdentity: workerBuildIdentity } : {}),
        ...(token ? { networkToken: token } : {}),
        identity: { kind: "cell", id: cellIdentity },
      });
      // An existing installation may have enrolled its first cell with the
      // historical shared key. New cell identities get their own key.
      const useLegacyKey = existsSync(legacyCredentialPath) && !existsSync(cellCredentialPath);
      worker = createCellWorker(useLegacyKey ? legacyCredentialPath : cellCredentialPath);
      workerPromise = worker.start();
      try {
        await waitForWorkerRegistration(worker, workerPromise, 30_000);
      } catch (error) {
        const reusedLegacyKey = useLegacyKey
          && error instanceof WorkerRegistrationError
          && error.status === 409
          && error.code === "worker_credential_reused";
        if (!reusedLegacyKey) throw error;
        await worker.stop();
        await workerPromise.catch(() => undefined);
        worker = createCellWorker(cellCredentialPath);
        workerPromise = worker.start();
        await waitForWorkerRegistration(worker, workerPromise, 30_000);
      }
    }
    if (options.cellIsPublished && worker) {
      const cell = {
        workerId: worker.workerId!, model: config.model.publicName,
        modelDigest: compilation.profile.source.artifactIdentity,
        activationId: health.pipeline_snapshot_identity as string,
      };
      const deadline = Date.now() + EVIDENCE_CHALLENGE_TTL_MS;
      // Registration alone leaves the deployment pending. Keep heartbeats and
      // reservations alive while the coordinator independently measures it.
      for (;;) {
        shutdownSignal?.throwIfAborted();
        const snapshot = supervisor.snapshot();
        if (snapshot.state !== "running") throw new Error(snapshot.failure ?? "distributed_pipeline_failed");
        if (!worker.isReady || worker.workerId !== cell.workerId) throw new Error("coordinator_worker_stopped");
        if (await options.cellIsPublished(cell)) break;
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error("coordinator_cell_verification_timeout");
        await delay(Math.min(500, remaining), undefined, { signal: shutdownSignal });
      }
      shutdownSignal?.throwIfAborted();
    }
    const result: AutoDistributionRunResult = {
      ...compilation,
      health,
      canaryText: canary.text,
      canaryMetrics: canary.metrics,
      canaryEvidence: canary.evidenceSamples,
      ...(canary.startupObservation === undefined ? {} : { activationStartupObservation: canary.startupObservation }),
      ...(execution === undefined ? {} : { observedExecution: execution }),
      workerId: worker?.workerId ?? null,
    };
    await options.onActivated?.(result, createRootRecoveryProbe(apiBaseUrl,
      healthIdentity, health.pipeline_snapshot_identity as string, shutdownSignal));
    await writeRuntimeStatus(config, result, cwd, "running");
    options.onProgress?.({
      phase: "active",
      message: `Model active. Canary measured ${canary.metrics.measuredTokensPerSecond.toFixed(2)} tokens/s.`,
    });
    await waitForShutdown(supervisor, workerPromise, shutdownSignal);
    return result;
  } catch (error) {
    const failureSnapshot = supervisor.snapshot();
    options.onProgress?.(activationFailureProgress(error, failureSnapshot));
    await writeRuntimeFailure(config, error, failureSnapshot, cwd).catch(() => undefined);
    throw error;
  } finally {
    for (const unsubscribe of preparationUnsubscribers) unsubscribe();
    unsubscribeTelemetry();
    if (worker) await worker.stop().catch(() => undefined);
    await supervisor.stop("auto_distribute_shutdown").catch(() => undefined);
    await runtimeProxy?.close().catch(() => undefined);
    await Promise.all(
      [...new Set(agents.values())].map(async (agent) => Promise.resolve((await agent.close?.())).catch(() => undefined)),
    );
  }
}

function requestedLaunchDevice(
  process: PythonPipelineLaunchDescription["launchOrder"][number],
): string | undefined {
  if (process.kind === "cell-member") return process.device;
  const index = process.command.args.findIndex((argument) => argument === "--device");
  const device = index >= 0 ? process.command.args[index + 1] : undefined;
  return device?.trim() || undefined;
}

export function activationFailureProgress(
  error: unknown,
  supervisor: LaunchSupervisorSnapshot,
): AutoDistributionProgressEvent {
  const rawError = error instanceof Error ? error.message : String(error);
  const failedProcess = supervisor.processes.find((process) => process.state === "failed")
    ?? (supervisor.state === "starting" ? supervisor.processes.find((process) => process.output) : undefined);
  const output = `${failedProcess?.output?.stdout ?? ""}\n${failedProcess?.output?.stderr ?? ""}`;
  const exitCode = Number(/(?:code=|code\s+)(\d+)/i.exec(rawError)?.[1] ?? Number.NaN);
  const requestedDevice = /"requested_device"\s*:\s*"([^"]+)"/i.exec(output)?.[1];
  const layers = /"layers"\s*:\s*\[\s*(\d+)\s*,\s*(\d+)\s*\]/i.exec(output);
  const details = [
    failedProcess ? `Node: ${failedProcess.nodeId}` : null,
    failedProcess ? `Process: ${failedProcess.processId} · stage ${failedProcess.stageIndex}` : null,
    requestedDevice ? `Requested device: ${requestedDevice}` : null,
    layers ? `Assigned layers: ${layers[1]}–${layers[2]}` : null,
    Number.isFinite(exitCode) ? windowsExitCodeDetail(exitCode) : null,
    ...runtimeOutputDetails(output),
  ].filter((detail): detail is string => detail !== null);
  const accessViolation = exitCode === 3_221_225_477;
  return {
    phase: "failed",
    message: accessViolation
      ? "The Windows accelerator runtime crashed while loading this model stage (memory access violation)."
      : failedProcess
        ? `The model stage failed ${failedProcess.readyAtMs === undefined ? "before readiness" : "after readiness"}: ${rawError}`
        : `Distributed activation failed after stage readiness: ${rawError}`,
    ...(failedProcess ? { nodeId: failedProcess.nodeId, processId: failedProcess.processId } : {}),
    ...(requestedDevice ? { device: requestedDevice } : {}),
    details,
  };
}

function windowsExitCodeDetail(exitCode: number): string {
  if (exitCode === 3_221_225_477) {
    return "Windows exit code: 3221225477 · 0xC0000005 · native memory access violation";
  }
  return `Process exit code: ${exitCode}`;
}

function runtimeOutputDetails(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("Fetching "))
    .filter((line) => !line.startsWith("{"))
    .slice(-3)
    .map((line) => `Runtime: ${line.slice(0, 320)}`);
}

function automaticCellIdentity(
  config: AutoDistributionConfig,
  compilation: AutoDistributionCompilation,
): string {
  const topology = config.nodes.map((node) => node.id).sort().join(",");
  const digest = createHash("sha256")
    .update(`${config.model.publicName}\n${compilation.profile.source.artifactIdentity}\n${topology}`)
    .digest("hex")
    .slice(0, 32);
  return `cell-${digest}`;
}

export function automaticCellCredentialPath(basePath: string, cellIdentity: string): string {
  if (!/^cell-[a-f0-9]{32}$/.test(cellIdentity)) {
    throw new Error("automatic_cell_identity_invalid");
  }
  return resolve(`${basePath}.cells`, `${cellIdentity}.json`);
}

function validateCompiledProfile(value: unknown): CompiledModelProfile {
  if (!isRecord(value) || value.schema !== MODEL_PROFILE_SCHEMA) {
    throw new Error("unsupported_model_profile_schema");
  }
  const source = value.source;
  const compatibility = value.compatibility;
  const inspection = value.inspection;
  if (!isRecord(source) || !isRecord(compatibility) || !isRecord(inspection) || !isRecord(value.model)) {
    throw new Error("model_profile_is_incomplete");
  }
  if (
    typeof source.model !== "string" ||
    (source.revision !== null && typeof source.revision !== "string") ||
    (source.snapshotCommit !== null && typeof source.snapshotCommit !== "string") ||
    typeof source.snapshotIdentityUint64Hex !== "string" ||
    !/^[0-9a-f]{16}$/.test(source.snapshotIdentityUint64Hex) ||
    typeof source.artifactIdentity !== "string" ||
    !/^sha256:[0-9a-f]{64}$/.test(source.artifactIdentity) ||
    typeof source.canonicalSource !== "string" ||
    (source.canonicalRevision !== null && typeof source.canonicalRevision !== "string") ||
    typeof source.format !== "string" ||
    typeof compatibility.selectiveSafetensors !== "boolean" ||
    typeof compatibility.requiresAdapter !== "boolean" ||
    (compatibility.adapterId !== null && typeof compatibility.adapterId !== "string") ||
    !Array.isArray(compatibility.reasons) ||
    !compatibility.reasons.every((reason) => typeof reason === "string")
  ) {
    throw new Error("model_profile_fields_are_invalid");
  }
  return value as unknown as CompiledModelProfile;
}

function assertCompatibleProfile(profile: CompiledModelProfile): void {
  if (
    profile.source.format !== "safetensors" ||
    !profile.compatibility.selectiveSafetensors ||
    profile.compatibility.adapterId === null
  ) {
    throw new Error(
      `model_is_not_automatically_distributable:${profile.compatibility.reasons.join(";") || "unsupported_format_or_architecture"}`,
    );
  }
}

function runtimeTopology(config: AutoDistributionConfig): RuntimeTopology {
  const gguf = config.runtime.nativeGgufSource;
  const llamaCpp = gguf?.executor === "llama-cpp";
  const nodes: RuntimeTopology["nodes"] = config.nodes.map((node) => ({
    id: node.id,
    region: node.region,
    memoryBytes: node.memoryMiB * MIB,
    reserveBytes: node.reserveMiB * MIB,
    ...(node.hostMemoryMiB !== undefined ? { hostMemoryBytes: node.hostMemoryMiB * MIB } : {}),
    ...(node.deviceMemorySharesHost !== undefined ? { deviceMemorySharesHost: node.deviceMemorySharesHost } : {}),
    decodeScale: node.decodeScale,
    prefillScale: node.prefillScale,
    codecScale: node.codecScale,
    ...(node.maxStageLayers !== undefined ? { maxStageLayers: node.maxStageLayers } : {}),
    ...(node.stageRoles !== undefined ? { stageRoles: [...node.stageRoles] } : {}),
    batchGain: 0.1,
    maxBatchSpeedup: 1.5,
    powerWatts: node.powerWatts,
    availability: node.availability,
    endpoint: { ...node.endpoint },
    backend: {
      engine: llamaCpp ? "llama.cpp" : "python-transformers",
      version: "1",
      modelFormats: llamaCpp ? ["gdlp-layer-gguf"] : gguf ? ["gguf"] : ["safetensors"],
      executionModes: ["layer-range"],
    },
    capabilities: {
      // The worker selects and proves its own device before activation.
      deviceKinds: llamaCpp ? ["unspecified"] : ["cpu"],
      computeApis: llamaCpp ? ["llama.cpp"] : ["torch"],
      weightDtypes: llamaCpp ? ["gguf-quantized"] : ["fp16", "bf16", "fp32"],
      activationCodecs: llamaCpp
        ? ["fp32", "fp16", "int8", "int8-grouped", "int8-hadamard"] : ["fp16", "int8"],
      features: llamaCpp ? ["layer-range", "rank-local-kv", "rollback"] : ["layer-range", "kv-reuse", "kv-transfer"],
    },
  }));
  const overrides = new Map(config.links.map((link) => [`${link.from}\0${link.to}`, link]));
  const links: DirectedLinkProfile[] = [];
  for (const from of nodes) {
    for (const to of nodes) {
      if (from.id === to.id) continue;
      const override = overrides.get(`${from.id}\0${to.id}`);
      if (override) {
        const { evidence, ...link } = override;
        links.push({
          ...link,
          ...(evidence ? { evidence: { ...evidence } } : {}),
        });
      } else if (!config.distribution.measuredLinksOnly) {
        // Arista sin medir. Antes se rellenaba con `sameRegion ? 1 : 35`, que
        // premiaba justo al enlace del que no sabemos nada: un nodo sin sonda
        // entraba en el plan por delante de uno medido a 40 ms. La etiqueta de
        // región tampoco autoriza el optimismo — dos nodos etiquetados `us`
        // midieron 65 y 132 ms en Exp15. Sin muestra, se cobra el centinela.
        const sameRegion = from.region === to.region;
        links.push({
          from: from.id,
          to: to.id,
          oneWayLatencyMs: UNMEASURED_RTT_MS,
          jitterP95Ms: sameRegion ? 0.25 : 5,
          bandwidthMbps: sameRegion ? 1_000 : 100,
          lossRate: 0,
          availability: 0.999,
        });
      }
    }
  }
  return { nodes, links };
}

function distributionWorkload(config: AutoDistributionConfig): DistributionWorkload {
  return {
    ...config.workload,
    maxStages: Math.min(config.distribution.maximumStages, config.nodes.length, 8),
    maxQualityLoss: config.distribution.allowLossyActivation ? 1 : 0,
  };
}

/** Dynamic programming chooses exact contiguous boundaries without pre-split weights. */
function exactStagePlan(request: RuntimePlanRequest, count: number, defaultManifest: ReturnType<typeof buildRuntimePipelineManifest>): DistributionPlan {
  const topology = distributionTopology(request.topology);
  const codec = request.workload.llamaCppSlots && !request.allowLossyActivation ? "fp32" : "fp16";
  const preferred = defaultManifest.plans.decode.stages.map((stage) => stage.anchor.memberId);
  const remaining = request.topology.nodes
    .filter((node) => !preferred.includes(node.id))
    .sort((left, right) => left.decodeScale - right.decodeScale || right.memoryBytes - left.memoryBytes)
    .map((node) => node.id);
  const preferredOrder = [...preferred, ...remaining].slice(0, count);
  const orders = uniqueOrders([
    preferredOrder,
    // Orden por LATENCIA de la cadena. Sin este candidato, los otros cuatro
    // órdenes se derivan solo de `decodeScale` y `memoryBytes`, de modo que con
    // nodos de cómputo parecido todos degeneran en orden de declaración y un
    // nodo cercano no llega a enumerarse nunca. `evaluateDistributionPlan` sí
    // puntúa `tpotMs`, pero no puede rescatar una opción que nadie propuso: la
    // enumeración es la que decide, no la puntuación.
    latencyGreedyOrder(request, preferred[0], count),
    request.topology.nodes.map((node) => node.id).slice(0, count),
    request.topology.nodes
      .slice()
      .sort((left, right) => left.decodeScale - right.decodeScale || right.memoryBytes - left.memoryBytes)
      .map((node) => node.id)
      .slice(0, count),
    request.topology.nodes
      .slice()
      .sort((left, right) => right.memoryBytes - right.reserveBytes - (left.memoryBytes - left.reserveBytes))
      .map((node) => node.id)
      .slice(0, count),
    // The fastest single-node placement can be a valid tail while the next
    // candidate only certifies head. Also consider its alternates for a pair.
    ...(count === 2 ? remaining.slice(0, 8).flatMap(node => [
      [preferredOrder[0]!, node],
      [node, preferredOrder[0]!],
    ]) : []),
  ]);
  let best: { plan: DistributionPlan; score: number } | null = null;
  const costModelRejectionReasons = new Set<string>();
  let placementRejected = false;
  for (const order of orders) {
    const stages = balancedExactPlacement(request, order);
    if (!stages) {
      placementRejected = true;
      continue;
    }
    const plan: DistributionPlan = {
      algorithm: "auto-balanced-exact-stages",
      codec,
      microBatchSize: Math.max(1, Math.min(1, request.workload.concurrentSequences)),
      prefillChunkTokens: Math.max(1, Math.min(64, request.workload.promptTokens)),
      stages,
    };
    const metrics = evaluateDistributionPlan(
      request.model,
      topology,
      request.workload,
      plan,
    );
    if (!metrics.feasible) {
      costModelRejectionReasons.add(metrics.infeasibleReason ?? "cost_model_rejected");
      continue;
    }
    const score = metrics.tpotMs + metrics.ttftMs * 0.05;
    if (!best || score < best.score) best = { plan, score };
  }
  if (!best) {
    // The requested count is a lower bound. A one-way ring can require a
    // third machine, even when one of the nodes can hold the entire model.
    const alternative = new TopologyBeamPlanner({
      ...automaticSearchOptions(request.workload), candidateCodecs: [codec],
    }, count).plan(request.model, topology, request.workload);
    if (alternative) return alternative;
    const reason = [...costModelRejectionReasons].sort()[0]
      ?? (placementRejected ? "no_balanced_exact_placement" : "unknown");
    throw new Error(`no_feasible_automatic_${count}_stage_pipeline:${reason}`);
  }
  return best.plan;
}

/**
 * Encadena los nodos por vecino más cercano según el RTT medido de la arista.
 *
 * Una tubería de etapas paga cada frontera en serie, así que el orden importa
 * tanto como el conjunto: los mismos tres nodos en distinto orden dan TPOT muy
 * distintos. Esto es un heurístico de vecino más cercano, no un óptimo — el
 * óptimo es un camino hamiltoniano mínimo y no compensa resolverlo aquí, porque
 * el candidato solo tiene que ser lo bastante bueno para que
 * `evaluateDistributionPlan` lo puntúe frente a los órdenes por cómputo.
 *
 * Arranca en el nodo raíz preferido, porque la etapa 0 es la que habla con la
 * API y moverla tiene otros costes que este heurístico no ve.
 */
function latencyGreedyOrder(
  request: RuntimePlanRequest,
  root: string | undefined,
  count: number,
): string[] {
  const ids = request.topology.nodes.map((node) => node.id);
  if (ids.length === 0) return [];
  const cost = new Map<string, number>();
  for (const link of request.topology.links) {
    cost.set(`${link.from}\0${link.to}`, link.oneWayLatencyMs);
  }
  const linkMs = (from: string, to: string): number =>
    // Una arista no declarada se cobra como no medida, igual que en
    // `runtimeTopology`. No declarar un enlace no puede salir barato.
    cost.get(`${from}\0${to}`) ?? UNMEASURED_RTT_MS;

  const start = root && ids.includes(root) ? root : ids[0]!;
  const ordered = [start];
  const pending = new Set(ids.filter((id) => id !== start));
  while (pending.size > 0 && ordered.length < count) {
    const tail = ordered.at(-1)!;
    let best: string | null = null;
    let bestMs = Number.POSITIVE_INFINITY;
    for (const candidate of pending) {
      const ms = linkMs(tail, candidate);
      if (ms < bestMs) {
        bestMs = ms;
        best = candidate;
      }
    }
    if (best === null) break;
    ordered.push(best);
    pending.delete(best);
  }
  return ordered.slice(0, count);
}

function balancedExactPlacement(
  request: RuntimePlanRequest,
  order: string[],
): StagePlacement[] | null {
  const nodeById = new Map(request.topology.nodes.map((node) => [node.id, node]));
  const layers = request.model.layers.length;
  const stages = order.length;
  if (stages < 2 || stages > layers) return null;
  type Cell = { score: number; previous: number };
  const dp: Array<Map<number, Cell>> = Array.from({ length: stages + 1 }, () => new Map());
  dp[0]!.set(0, { score: 0, previous: -1 });
  for (let stageIndex = 0; stageIndex < stages; stageIndex += 1) {
    const node = nodeById.get(order[stageIndex]!);
    if (!node) return null;
    for (const [start, state] of dp[stageIndex]!) {
      const remainingStages = stages - stageIndex - 1;
      const maximumEnd = Math.min(layers - remainingStages, start + (node.maxStageLayers ?? layers));
      for (let end = start + 1; end <= maximumEnd; end += 1) {
        const placement = { nodeId: node.id, layerStart: start, layerEnd: end };
        const memory = stageMemoryBytes(
          request.model,
          placement,
          request.workload,
          stageIndex === 0,
          stageIndex === stages - 1,
        );
        if (memory > node.memoryBytes - node.reserveBytes) continue;
        const work = request.model.layers
          .slice(start, end)
          .reduce((sum, layer) => sum + layer.decodeMsAtUnit, 0) * node.decodeScale;
        const score = Math.max(state.score, work);
        const existing = dp[stageIndex + 1]!.get(end);
        if (!existing || score < existing.score) {
          dp[stageIndex + 1]!.set(end, { score, previous: start });
        }
      }
    }
  }
  if (!dp[stages]!.has(layers)) return null;
  const result: StagePlacement[] = [];
  let end = layers;
  for (let stageIndex = stages; stageIndex > 0; stageIndex -= 1) {
    const cell = dp[stageIndex]!.get(end)!;
    result.unshift({
      nodeId: order[stageIndex - 1]!,
      layerStart: cell.previous,
      layerEnd: end,
    });
    end = cell.previous;
  }
  return result;
}

function stageBoundaries(manifest: RuntimePipelineManifestV2): number[] {
  const stages = manifest.plans.decode.stages;
  return [stages[0]!.layerStart, ...stages.map((stage) => stage.layerEnd)];
}

async function createLaunchAgents(
  config: AutoDistributionConfig,
  cwd: string,
  environment: NodeJS.ProcessEnv,
  launch: PythonPipelineLaunchDescription,
  options: AutoDistributionRunOptions,
): Promise<Map<string, LaunchAgent>> {
  const agents = new Map<string, LaunchAgent>();
  const local = new LocalProcessAgent({
    id: "auto-distribute-local",
    cwd,
    allowedExecutables: [launch.configuration.pythonExecutable],
    env: {
      PYTHONPATH: absoluteFrom(cwd, config.runtime.pythonPath),
      HF_HOME: absoluteFrom(cwd, config.runtime.hfHome),
      TOKENIZERS_PARALLELISM: "false",
      ...browserLayerRuntimeEnvironment(environment),
    },
  });
  for (const node of config.nodes) {
    if (node.agent.kind === "local") {
      agents.set(node.id, local);
      continue;
    }
    if (node.agent.kind === "managed") {
      const agent = await options.resolveManagedAgent?.(node.id, launch);
      if (!agent) throw new Error(`managed_launch_agent_is_unavailable:${node.id}`);
      agents.set(node.id, agent);
      continue;
    }
    const token = optionalSecret(environment, node.agent.authTokenEnv);
    const agent = new HttpLaunchAgent({
      endpoint: node.agent.endpoint,
      id: `auto-${node.id}`,
      requestTimeoutMs: node.agent.requestTimeoutMs,
      ...(token ? { authToken: token } : {}),
    });
    const health = await agent.health();
    if (health.nodeId !== null && health.nodeId !== node.id) {
      throw new Error(`launch_agent_node_mismatch:${node.id}:${health.nodeId}`);
    }
    agents.set(node.id, agent);
  }
  return agents;
}

export async function runCanary(
  apiBaseUrl: string,
  config: AutoDistributionConfig,
  activationTiming?: { activationStart: number; startedAt: number },
): Promise<{
  text: string;
  metrics: AutoDistributionCanaryMetrics;
  evidenceSamples: AutoDistributionCanarySample[];
  startupObservation?: ActivationStartupObservation;
}> {
  const firstRequestStart = performance.now();
  const first = await runCanarySample(apiBaseUrl, config);
  const firstRequestEnd = performance.now();
  const startupObservation = activationTiming === undefined ? undefined : activationStartupObservation({
    ...activationTiming, firstRequestStart, firstRequestEnd, measuredAt: first.measuredAt, metrics: first.metrics });
  const measured = [];
  for (let index = 0; index < 3; index += 1) {
    measured.push(await runCanarySample(apiBaseUrl, config));
  }
  return {
    ...measured[0]!,
    ...(startupObservation === undefined ? {} : { startupObservation }),
    evidenceSamples: measured.map(({ metrics, measuredAt }) => ({
      sampleId: randomUUID(),
      outputTokens: metrics.completionTokens,
      activeMs: Math.max(1, Math.round(metrics.pipelineMs)),
      ttftMs: Math.max(0, Math.round(metrics.ttftMs)),
      completed: true,
      totalRequestMs: metrics.totalRequestMs!, measuredAt,
      requestSha256: metrics.requestSha256!,
      ...(metrics.reusedKvTokens === undefined ? {} : { reusedKvTokens: metrics.reusedKvTokens }),
      ...(metrics.outputTokenIdsSha256 === undefined ? {} : {
        outputSha256: metrics.outputTokenIdsSha256, outputHashScheme: metrics.outputTokenHashScheme,
      }),
    })),
  };
}

export async function runCanarySample(
  apiBaseUrl: string,
  config: AutoDistributionConfig,
): Promise<{ text: string; metrics: AutoDistributionCanaryMetrics; measuredAt: number }> {
  const started = performance.now();
  const requestBody = JSON.stringify({
    model: config.model.publicName,
    messages: [{ role: "user", content: config.canary.prompt }],
    temperature: 0, max_tokens: config.canary.maxTokens, stream: false,
  });
  const response = await fetch(`${apiBaseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: requestBody,
    signal: AbortSignal.timeout(config.canary.timeoutMs),
  });
  if (!response.ok) throw new Error(`distributed_canary_http_${response.status}`);
  const value = (await response.json()) as unknown;
  const totalRequestMs = performance.now() - started;
  const measuredAt = Date.now() / 1000;
  const text = isRecord(value) && Array.isArray(value.choices) && isRecord(value.choices[0]) &&
    isRecord(value.choices[0].message) && typeof value.choices[0].message.content === "string"
    ? value.choices[0].message.content.trim()
    : "";
  if (!text) throw new Error("distributed_canary_returned_empty_text");
  const usage = isRecord(value) ? value.usage : null;
  const distribution = isRecord(value) ? value.distribution_metrics : null;
  if (
    !isRecord(usage) ||
    !Number.isInteger(usage.completion_tokens) ||
    (usage.completion_tokens as number) < 1 ||
    !isRecord(distribution) ||
    typeof distribution.ttft_ms !== "number" ||
    !Number.isFinite(distribution.ttft_ms) ||
    distribution.ttft_ms < 0 ||
    typeof distribution.tpot_ms !== "number" ||
    !Number.isFinite(distribution.tpot_ms) ||
    distribution.tpot_ms < 0 ||
    typeof distribution.pipeline_ms !== "number" ||
    !Number.isFinite(distribution.pipeline_ms) ||
    distribution.pipeline_ms <= 0
  ) {
    throw new Error("distributed_canary_metrics_are_invalid");
  }
  const completionTokens = usage.completion_tokens as number;
  const tokenHash = distribution.output_token_ids_sha256;
  const tokenHashScheme = distribution.output_token_ids_hash_scheme;
  const reusedKvTokens = distribution.reused_kv_tokens;
  if (reusedKvTokens !== undefined && (typeof reusedKvTokens !== "number"
      || !Number.isSafeInteger(reusedKvTokens) || reusedKvTokens < 0)) {
    throw new Error("distributed_canary_reused_kv_invalid");
  }
  if ((tokenHash !== undefined || tokenHashScheme !== undefined)
      && (typeof tokenHash !== "string" || !/^(?:sha256:)?[a-f0-9]{64}$/.test(tokenHash)
          || tokenHashScheme !== "gdlp-output-token-ids-v1")) {
    throw new Error("distributed_canary_output_token_hash_invalid");
  }
  return {
    text, measuredAt,
    metrics: {
      totalRequestMs,
      requestSha256: createHash("sha256").update(requestBody).digest("hex"),
      ...(reusedKvTokens === undefined ? {} : { reusedKvTokens }),
      ...(tokenHash === undefined ? {} : {
        outputTokenIdsSha256: (tokenHash as string).replace(/^sha256:/, ""),
        outputTokenHashScheme: "gdlp-output-token-ids-v1" as const,
      }),
      completionTokens,
      ttftMs: distribution.ttft_ms,
      tpotMs: distribution.tpot_ms,
      pipelineMs: distribution.pipeline_ms,
      measuredTokensPerSecond:
        distribution.tpot_ms > 0
          ? 1_000 / distribution.tpot_ms
          : (completionTokens * 1_000) / distribution.pipeline_ms,
    },
  };
}

export function buildCellWorkerConfig(
  config: AutoDistributionConfig,
  compilation: AutoDistributionCompilation,
  apiBaseUrl: string,
  activationId: string,
  execution?: NonNullable<ModelDeployment["execution"]>,
): WorkerConfig {
  const stages = compilation.manifest.plans.decode.stages;
  const assigned = new Set(stages.flatMap(stage => stage.members.map(member => member.nodeId)));
  const peakMiB = Math.max(512, Math.ceil(stages.reduce((sum, stage) => sum + stage.memoryBytes, 0) / MIB));
  const offeredMiB = Math.floor(config.nodes.filter(node => assigned.has(node.id))
    .reduce((sum, node) => sum + node.memoryMiB - node.reserveMiB, 0));
  if (peakMiB > offeredMiB) throw new Error("coordinator_cell_memory_exhausted");
  return workerConfigSchema.parse({
    region: config.coordinator!.region,
    capacityScope: "cell",
    offeredVramMb: offeredMiB,
    limits: {
      maxConcurrency: config.coordinator!.maxConcurrency,
      pauseWhenForeground: false,
    },
    adapter: {
      kind: "mycellios-pipeline",
      model: config.model.publicName,
      baseUrl: apiBaseUrl,
    },
    deployment: {
      modelDigest: compilation.profile.source.artifactIdentity,
      activationId,
      peakVramMb: peakMiB,
      contextLimit: config.workload.contextTokens,
      internalPipeline: {
        stageCount: stages.length,
        boundaries: [...compilation.boundaries],
      },
      ...(execution ? { execution } : {}),
    },
  });
}

/** A measured dense policy may not activate with missing or conflicting execution evidence. */
export function requireDenseExecutionTelemetry(
  compilation: AutoDistributionCompilation, snapshot: LaunchSupervisorSnapshot,
): NonNullable<ModelDeployment["execution"]> | undefined {
  if (compilation.launch.launchOrder.some((process) => process.dense !== undefined)) {
    const records = new Map(snapshot.processes.map((process) => [process.processId, process]));
    if (snapshot.state !== "running" || snapshot.failure !== null
        || snapshot.launchId !== compilation.launch.launchId
        || snapshot.pipelineId !== compilation.launch.pipelineId
        || compilation.launch.launchOrder.some((launch) => {
          const observed = records.get(launch.processId);
          return !observed || observed.state !== "ready" || observed.exit !== undefined
            || observed.nodeId !== launch.anchor.memberId || observed.kind !== launch.kind
            || observed.stageIndex !== launch.stageIndex;
        })) throw new Error("dense_activation_supervisor_identity_invalid");
  }
  const execution = collectExecutionTelemetry(compilation, snapshot);
  if (!execution && compilation.launch.launchOrder.some((process) => process.dense !== undefined)) {
    throw new Error("dense_activation_execution_evidence_invalid");
  }
  return execution;
}

export function collectExecutionTelemetry(
  compilation: AutoDistributionCompilation,
  snapshot: LaunchSupervisorSnapshot,
): NonNullable<ModelDeployment["execution"]> | undefined {
  const processes = new Map(snapshot.processes.map((process) => [process.processId, process]));
  if (processes.size !== snapshot.processes.length) return undefined;
  const stages: NonNullable<NonNullable<ModelDeployment["execution"]>["stages"]> = [];
  for (const launch of compilation.launch.launchOrder) {
    if (launch.kind === "cell-member") continue;
    const process = processes.get(launch.processId);
    const evidence = parseExecutionEvidence(process?.output);
    if (!evidence) return undefined;
    const backend = executionBackend(evidence.backend);
    if (!backend || !new Set(["cpu", "cuda", "rocm", "directml", "mps", "xpu"]).has(backend)) return undefined;
    if (
      typeof evidence.accelerated !== "boolean"
      || typeof evidence.requested_device !== "string"
      || !evidence.requested_device.trim()
      || typeof evidence.device !== "string"
      || !evidence.device.trim()
      || (evidence.device_kind !== "cpu" && evidence.device_kind !== "gpu")
      || typeof evidence.device_name !== "string"
      || !evidence.device_name.trim()
      || typeof evidence.precision !== "string"
      || !evidence.precision.trim()
      || typeof evidence.weight_bytes !== "number"
      || !Number.isSafeInteger(evidence.weight_bytes)
      || evidence.weight_bytes <= 0
    ) return undefined;
    const gpu = evidence.accelerated === true && backend !== "cpu";
    if (launch.dense && (evidence.precision !== launch.dense.precision
        || (launch.dense.executionTarget === "cpu"
          ? backend !== "cpu" || gpu || evidence.requested_device.trim().toLowerCase() !== "cpu"
          : !gpu))) return undefined;
    if (backend === "cpu" && (
      evidence.accelerated !== false
      || evidence.device_kind !== "cpu"
      || !evidence.device.trim().toLowerCase().startsWith("cpu")
    )) return undefined;
    const expectedDevicePrefix = backend === "directml" ? "privateuseone:" : backend === "rocm" ? "cuda" : backend;
    if (backend !== "cpu" && (
      evidence.accelerated !== true
      || evidence.device_kind !== "gpu"
      || !evidence.device.trim().toLowerCase().startsWith(expectedDevicePrefix)
    )) return undefined;
    const residency = backend === "directml" && isRecord(evidence.denseTiering)
      ? evidence.denseTiering.currentVramWeightBytes : evidence.allocated_bytes;
    if (gpu && (
      typeof residency !== "number"
      || !Number.isFinite(residency) || residency <= 0
    )) return undefined;
    if (!gpu && backend !== "cpu") return undefined;
    const requested = evidence.requested_device.trim().toLowerCase();
    const fallback = !gpu && requested !== "cpu";
    stages.push({
      nodeId: launch.anchor.memberId,
      stageIndex: launch.stageIndex,
      layerStart: launch.layerStart,
      layerEnd: launch.layerEnd,
      deviceType: gpu ? "gpu" : "cpu",
      backend,
      deviceName: evidence.device_name.trim().slice(0, 256),
      precision: evidence.precision.trim().slice(0, 64),
      fallback,
      ...(fallback
        ? { fallbackReason: "No compatible native accelerator passed the execution probe; this stage is running on CPU." }
        : {}),
    });
  }
  if (stages.length !== compilation.manifest.plans.decode.stages.length) return undefined;
  stages.sort((left, right) => left.stageIndex - right.stageIndex);
  const gpuStages = stages.filter((stage) => stage.deviceType === "gpu");
  const cpuStages = stages.filter((stage) => stage.deviceType === "cpu");
  const deviceType = gpuStages.length > 0 && cpuStages.length > 0
    ? "mixed"
    : gpuStages.length > 0 ? "gpu" : "cpu";
  const preferred = gpuStages[0] ?? cpuStages[0]!;
  const deviceNames = [...new Set(stages.map((stage) => stage.deviceName))];
  const fallbackReasons = [...new Set(stages.flatMap((stage) => stage.fallbackReason ? [stage.fallbackReason] : []))];
  return {
    deviceType,
    backend: preferred.backend,
    deviceName: deviceNames.join(" + ").slice(0, 256),
    precision: [...new Set(stages.map((stage) => stage.precision))].join(" + ").slice(0, 64),
    fallback: stages.some((stage) => stage.fallback),
    ...(fallbackReasons.length > 0 ? { fallbackReason: fallbackReasons.join(" ").slice(0, 1_024) } : {}),
    stages,
  };
}

function parseExecutionEvidence(
  output: { stdout: string; stderr: string } | undefined,
): Record<string, unknown> | undefined {
  if (!output) return undefined;
  const lines = `${output.stdout}\n${output.stderr}`.split(/\r?\n/).reverse();
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) continue;
    try {
      const decoded = JSON.parse(trimmed) as unknown;
      if (!isRecord(decoded) || !isRecord(decoded.execution)) continue;
      if (executionBackend(decoded.execution.backend)) return decoded.execution;
      const nestedStages = decoded.execution.stages;
      if (!Array.isArray(nestedStages)) continue;
      const nested = nestedStages.find((stage) => isRecord(stage) && isRecord(stage.execution));
      if (!isRecord(nested) || !isRecord(nested.execution)) continue;
      return {
        ...nested.execution,
        ...(nested.execution.requested_device === undefined
          && typeof decoded.execution.requested_device === "string"
          ? { requested_device: decoded.execution.requested_device }
          : {}),
      };
    } catch {
      // Runtime output may contain ordinary non-JSON diagnostics.
    }
  }
  return undefined;
}

function executionBackend(value: unknown): NonNullable<ModelDeployment["execution"]>["backend"] | null {
  return value === "cpu" || value === "cuda" || value === "rocm"
    || value === "directml" || value === "mps" || value === "xpu" || value === "vulkan" || value === "webgpu"
    ? value
    : null;
}

async function waitForWorkerRegistration(
  worker: WorkerAgent,
  startPromise: Promise<void>,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!worker.workerId || !worker.isReady) {
    if (Date.now() >= deadline) throw new Error("coordinator_worker_registration_timeout");
    await Promise.race([
      new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 100)),
      startPromise.then(() => {
        throw new Error("coordinator_worker_stopped_before_registration");
      }),
    ]);
  }
}

async function waitForShutdown(
  supervisor: PythonLaunchSupervisor,
  workerPromise: Promise<void> | null,
  shutdownSignal?: AbortSignal,
): Promise<void> {
  let finishSignal: (() => void) | null = null;
  const signal = new Promise<void>((resolveSignal) => {
    finishSignal = resolveSignal;
  });
  const finish = () => finishSignal?.();
  process.once("SIGINT", finish);
  process.once("SIGTERM", finish);
  shutdownSignal?.addEventListener("abort", finish, { once: true });
  if (shutdownSignal?.aborted) finish();
  const terminal = supervisor.waitForTerminal().then((snapshot) => {
    if (snapshot.state === "failed") throw new Error(snapshot.failure ?? "distributed_pipeline_failed");
  });
  try {
    await Promise.race([
      signal,
      terminal,
      ...(workerPromise
        ? [workerPromise.then(() => { throw new Error("coordinator_worker_stopped"); })]
        : []),
    ]);
  } finally {
    process.removeListener("SIGINT", finish);
    process.removeListener("SIGTERM", finish);
    shutdownSignal?.removeEventListener("abort", finish);
  }
}

async function writeRuntimeStatus(
  config: AutoDistributionConfig,
  result: AutoDistributionRunResult,
  cwd: string,
  state: "running",
): Promise<void> {
  const directory = resolve(cwd, config.artifactsDirectory ?? `runtime/auto-distribute/${config.model.publicName}`);
  await mkdir(directory, { recursive: true });
  await writeJson(resolve(directory, "status.json"), {
    schema: "gdlp-auto-distribute-status/1",
    state,
    model: config.model.publicName,
    adapterId: result.profile.compatibility.adapterId,
    pipelineId: result.manifest.pipelineId,
    boundaries: result.boundaries,
    workerId: result.workerId,
    canaryText: result.canaryText,
    canaryMetrics: result.canaryMetrics,
    ...(result.canaryEvidence === undefined ? {} : { canaryEvidence: result.canaryEvidence }),
    ...(result.activationStartupObservation === undefined ? {} : { activationStartupObservation: result.activationStartupObservation }),
    startedAt: new Date().toISOString(),
  });
}

async function writeRuntimeFailure(
  config: AutoDistributionConfig,
  error: unknown,
  supervisor: ReturnType<PythonLaunchSupervisor["snapshot"]>,
  cwd: string,
): Promise<void> {
  const directory = resolve(cwd, config.artifactsDirectory ?? `runtime/auto-distribute/${config.model.publicName}`);
  await mkdir(directory, { recursive: true });
  await writeJson(resolve(directory, "status.json"), {
    schema: "gdlp-auto-distribute-status/1",
    state: "failed",
    error: error instanceof Error ? error.message : String(error),
    supervisor,
    failedAt: new Date().toISOString(),
  });
}

function optionalSecret(environment: NodeJS.ProcessEnv, name: string | undefined): string | undefined {
  if (!name) return undefined;
  const value = environment[name]?.trim();
  if (!value) throw new Error(`required_secret_environment_is_missing:${name}`);
  return value;
}

function uniqueOrders(orders: string[][]): string[][] {
  const seen = new Set<string>();
  return orders.filter((order) => {
    const key = order.join("\0");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function absoluteFrom(cwd: string, path: string): string {
  return isAbsolute(path) ? path : resolve(cwd, path);
}

async function runCaptured(
  executable: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  return new Promise<string>((resolveRun, rejectRun) => {
    const child = spawn(executable, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.once("error", rejectRun);
    child.once("close", (code) => {
      if (code !== 0) {
        rejectRun(new Error(`model_profiler_failed:${code}:${Buffer.concat(stderr).toString("utf8").trim()}`));
        return;
      }
      resolveRun(Buffer.concat(stdout).toString("utf8"));
    });
  });
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function autoDistributionDigest(compilation: AutoDistributionCompilation): string {
  return `sha256:${createHash("sha256").update(JSON.stringify(compilation.launch)).digest("hex")}`;
}
