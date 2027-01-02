import { mountPublicCatalogRoutes } from "./public-catalog-routes.js";
import { startReferenceSync } from "./artificial-analysis.js";
import { vastBodyLimits, visibleModels } from "./managed-vast.js";
import { registerGguf } from "./standalone-gguf.js";
import { Tripwires } from "./tripwires.js";
import { CoordinatorHandoff } from "./coordinator-handoff.js";
import { NodeOwnerPolicy } from "./node-owner-policy.js";
import { isSaladGroupNode } from "../contracts/salad-group.js";
import { registerSaladGroupRoutes, signedGroupPaths } from "./salad-group-routes.js";
import { SaladGroupStore } from "./salad-group-store.js";
import { SEALED_LEASES_HEADER } from "../contracts/sealed-lease.js";
import { rateLimitClientKey, rateLimitKeyGenerator } from "./rate-limit-key.js";
import {
  automaticRetryLabel,
  DEFAULT_AUTOMATIC_ACTIVATION_RETRY_DELAYS_MS,
  nextAutomaticActivationRetry,
  type AutomaticActivationRetryState,
} from "./activation-retry.js";
export {
  DEFAULT_AUTOMATIC_ACTIVATION_RETRY_DELAYS_MS,
  nextAutomaticActivationRetry,
  type AutomaticActivationRetryState,
} from "./activation-retry.js";
import { eventAgentAccess } from "./event-demo-agent-access.js";
import { isTranscriptionModel } from "../contracts/transcription.js";
import { registerSpanishSpeechDiscovery, missingSpeechFunding } from "./spanish-speech-discovery.js";
import { registerLongFormTranscriptionRoutes } from "./long-form-transcription.js";
import { completedParts, createInferenceSettlement, pieceSummary, withPieceReceipts } from "./settle-completed-inference.js";
import { beginContributionUsage } from "./contribution-funding.js";
import { ContributionCreditWallet } from "../economy/contribution-credit-wallet.js";
import { bindFreeNative } from "./managed-free-native.js";
import { initializeManagedProvider, isManagedModel } from "./managed-provider.js";
import { mycelliosModelCatalog } from "./model-credit-pricing.js";
import { Referrals } from "../economy/referrals.js";
import { grantWelcomeCredits } from "../economy/welcome-credits.js";
import { mountReferralRoutes } from "./referral-routes.js";
import { AsyncTaskScope, coalesceAsync } from "../core/async-task-scope.js";
import { accountNodes } from "./account-nodes.js";
import { flatMapAsync } from "../core/async-collections.js";
import { InferenceRouteRecovery } from "./inference-route-recovery.js";
import { networkInventory } from "../contracts/network-inventory.js";
import {
  NETWORK_TELEMETRY_INTERVAL_MS,
  NETWORK_TELEMETRY_RETENTION_DAYS,
  networkHistoryRanges,
  networkHistoryResponse,
  networkTelemetrySample,
} from "./network-history.js";
import websocket from "@fastify/websocket";
import staticFiles from "@fastify/static";
import rateLimit from "@fastify/rate-limit";
import { resolveChatIdempotencyKey, parseIdempotencyKey, waitForChatCapacity, parseChatRequest } from "./chat-admission.js";
import { AutomaticBenchmarkPriority, waitForBenchmarkCancellation } from "./automatic-benchmark-priority.js";
import {
  claimSupportAssistantRequest,
  supportAssistantClientRateKey,
  supportAssistantRateKey,
  type SupportAssistantRateState,
} from "./support-assistant-rate.js";
import { SUPPORT_OMNIROUTE_MODEL, streamOmniRouteSupport } from "./support-assistant-omniroute.js";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { createHash, createPublicKey, generateKeyPairSync, randomUUID, timingSafeEqual } from "node:crypto";
import {
  createReadStream,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { z, ZodError } from "zod";
import { registerNativeReplicaQualifications } from "./native-replica-qualification.js";
import { activeNodeOwnerAccountId } from "./memory-embedding-owner-scope.js";
import { registerNodeReplicaRoutes } from "./node-replica-demand.js";
import {
  StableBenchmarkActivationTracker,
  type BenchmarkActivation,
} from "../benchlab/activation-tracker.js";
import { loadBenchmarkRuns } from "../benchlab/history.js";
import {
  buildCoordinatorBenchmarkTelemetrySnapshot,
  buildCoordinatorBenchmarkInventory,
  coordinatorBenchmarkActivations,
  coordinatorBenchmarkModelIdentity,
  runAndPersistCoordinatorSuite,
  type CoordinatorBenchmarkModel,
} from "../benchlab/coordinator-suite.js";
import {
  chatCompletionRequestSchema,
  workerRegistrationSchema,
} from "../contracts/schemas.js";
import {
  redactDiagnosticDetails,
  redactDiagnosticText,
  remoteDiagnosticBatchSchema,
  remoteDiagnosticQuerySchema,
} from "../contracts/remote-diagnostics.js";
import {
  WORKER_PROTOCOL_MAX,
  WORKER_PROTOCOL_MIN,
  workerAdmissionChallengeRequestSchema,
  workerAdmissionIdentitySchema,
  workerCredentialRotationChallengeRequestSchema,
  workerCredentialRotationProofSchema,
  workerCredentialRecoveryChallengeRequestSchema,
  workerCredentialRecoveryProofSchema,
} from "../contracts/worker-admission.js";
import { contributionAckEnvelopeSchema } from "../contracts/worker-protocol.js";
import {
  type NativeBuildIdentity,
} from "../contracts/build-identity.js";
import {
  developmentLabCreateRequestSchema,
  developmentLabIdSchema,
  developmentLabRedeemRequestSchema,
  developmentLabReinviteRequestSchema,
} from "../contracts/development-lab.js";
import { MAX_COMPONENT_ARTIFACT_BYTES } from "../contracts/component-update-policy.js";
import type { ChatCompletionRequest } from "../contracts/types.js";
import {
  assertCoordinatorNetworkSecurity,
  isCoordinatorLoopbackHost,
  type CoordinatorConfig,
} from "../core/config.js";
import {
  readNativeRuntimeBuildMetadata,
  type NativeRuntimeBuildMetadata,
} from "../core/native-build-identity.js";
import { workerRegistrationDigest } from "../core/worker-admission-digest.js";
import { Scheduler } from "../scheduler/scheduler.js";
import { MeshDatabase } from "../storage/database.js";
import { EconomicLedger } from "../economy/economic-ledger.js";
import { PhysicalContributionEvidenceAuthority } from "../economy/physical-contribution-evidence.js";
import { sha256CanonicalEvidence } from "../core/json.js";
import {
  MeshStore,
  type StoredRequestedModel,
  type StoredWorker,
} from "../storage/store.js";
import { SupabasePersistence } from "../storage/supabase-sync.js";
import {
  buildSupportAssistantMessages,
  resolveSupportAssistantModel,
  supportAssistantChatRequestSchema,
  supportAssistantSettingsUpdateSchema,
} from "../support/assistant.js";
import { MeshService, MeshServiceError, type JobStreamEvent } from "./mesh-service.js";
import { MobileComputeHub, type MobileWorkerSnapshot } from "./mobile-compute-hub.js";
import { initializeBrowserCompute } from "./browser-compute-init.js";
import { initializeGuestChat } from "./guest-chat-routes.js";
import { queueExistingMobileArtifacts } from "./mobile-artifact-backup.js";
import {
  verifyGitHubReleaseUploadToken,
  type GitHubReleaseClaims,
} from "./github-oidc.js";
import type { ModelActivationManager } from "./model-activation-manager.js";
import {
  inspectHubModelCapacity,
  requestedModelCapacityViews,
  searchHubModelCatalog,
  shouldQueueAutomaticActivation,
  type ModelActivationProgressEvent,
} from "./model-catalog.js";
import {
  MAX_RELEASE_CHUNK_SIZE_BYTES,
  NativeReleaseTransactionStore,
  parseReleaseChunkMetadata,
  parseReleaseTransactionIdentity,
  validateReleaseAssetName,
  type ReleaseAssetChannel,
} from "./release-upload.js";
import {
  ComponentReleaseStore,
  ComponentReleaseStoreError,
} from "./component-release-store.js";
import {
  DevelopmentLabStore,
  DevelopmentLabStoreError,
} from "./development-lab-store.js";
import { WorkerHub } from "./worker-hub.js";
import { ActivationCheckpointTransferAuthority } from "./activation-checkpoint-transfer.js";
import { ActivationCheckpointStore } from "../distribution/activation-checkpoint-store.js";
import { ExecutionReceiptStore } from "./execution-receipt-store.js";
import { ModelCertificationRegistry } from "./model-certification-registry.js";
import {
  modelHasGpuFallback,
  verifiedGpuCapacityCanRepairModel,
} from "./connected-executor-activation.js";
import {
  ContentHubClient,
  registerContentHubRoutes,
} from "./content-hub.js";
import { registerAndroidAssetLinks } from "./android-asset-links.js";
import { registerPublicDownloadRoutes } from "./public-download-routes.js";
import { registerInstallerCatalogRoutes } from "./installer-catalog-routes.js";
import { registerCanonicalLandingHostRedirect, registerLandingEntryRoutes } from "./landing-entry-routes.js";
import { allowAgentFraming, ContentSecurityPolicyHeader, EMBEDDABLE_PUBLIC_PATHS } from "./content-security-policy.js";
import { registerSiteAnalyticsRoutes, SiteAnalytics } from "./site-analytics.js";
import { DevFreeAccess } from "./dev-free-access.js";
import { isDevCredential, SupabaseAuthService } from "./supabase-auth.js";
import {
  DeploymentControlPlane,
  type DeploymentOperation,
} from "./deployment-control-plane.js";
import { stripWorkerDeclaredEvidence } from "./evidence-authority.js";
import { activeEngineRuntimeActivationPlans } from "./engine-runtime-profile-scheduler.js";
import {
  activationFailureIsTransient,
  activationFailureMessageAfterRuntimeChange,
  classifyActivationIncident,
  formatExhaustedActivationFailure,
  type ActivationIncident,
} from "../contracts/activation-incident.js";
import type { AuthenticatedNetworkUser } from "./supabase-auth.js";
import {
  API_KEY_PREFIX,
  ApiAccessError,
  ApiAccessManager,
  fileAccountLimitOverrides,
  apiAccountJson,
  apiKeyJson,
  apiUsageJson,
  type ApiRequestPrincipal,
} from "./api-access.js";
import { StudioAgentError, StudioAgentStore } from "./studio-agent-store.js";
import { StudioContextStore } from "./studio-context-store.js";
import { StudioAgentRuntime, type StudioInference } from "./studio-agent-runtime.js";
import {
  studioAgentCreateSchema,
  studioInvocationSchema,
  studioKnowledgeIngestSchema,
  studioMemoryFactCreateSchema,
  studioRollbackRequestSchema,
  studioAgentUpdateSchema,
  studioPublishRequestSchema,
} from "../contracts/studio.js";
import {
  WorkerAdmissionAuthority,
  WorkerAdmissionError,
  admissionCredentialSummary,
  selectWorkerProtocolVersion,
  workerAdmissionPublicKeyFingerprint,
} from "./worker-admission.js";
import { NodeEnrollmentStore } from "./node-enrollment-store.js";
import { NodeCommandStore } from "./node-command-store.js";
import { NodeReconciliationStore } from "./node-reconciliation-store.js";
import { registerNodeRuntimeUpdateRoutes } from "./node-runtime-update-routes.js";
import { NodeOwnershipTransferStore } from "./node-ownership-transfer-store.js";
import {
  nodeCommandResultSchema,
  nodeCommandSchema,
  nodeEnrollmentCreateSchema,
  nodeEnrollmentRedeemSchema,
} from "../contracts/node-control.js";
import {
  WORKER_SESSION_TOKEN_PREFIX,
  issueWorkerSessionToken,
  verifyWorkerSessionToken,
} from "./worker-session-token.js";
import { FleetContributionController } from "./fleet-contribution-control.js";
import { BillingManager } from "./billing.js";
import { StablecoinBillingInbound, StripeBillingInbound } from "./billing-inbound.js";
import {
  registerBillingInboundRoutes,
  type BillingInboundRoutesOptions,
} from "./billing-http.js";
import {
  BillingCheckoutError,
  BillingCheckoutService,
  StripeRestGateway,
  type BillingCheckoutServiceConfig,
  type StripeCheckoutGateway,
} from "./billing-checkout.js";
import {
  StablecoinCheckoutService,
  type StablecoinCheckoutConfig,
  type StablecoinPaymentGateway,
} from "./stablecoin-checkout.js";
import { BillingOperationsMonitor } from "./billing-operations.js";
import { SellerEarningsError, SellerEarningsManager } from "./seller-earnings.js";
import { PayoutError, PayoutManager, type PayoutBatch, type PayoutPolicy } from "./payouts.js";
import {
  SellerDestinationError,
  SellerDestinationManager,
  type SellerDestinationAttestation,
} from "./seller-destinations.js";
import {
  PayoutDispatchService,
  type PayoutGateway,
} from "./payout-dispatch.js";
import { StripeConnectPayoutGateway } from "./stripe-connect-payout.js";
import {
  PayoutSettlementError,
  PayoutSettlementVerifier,
  type PayoutSettlementAttestation,
} from "./payout-settlement.js";
import {
  SporeConversionError,
  SporeConversionQuoteStore,
  SporeConversionQuoteVerifier,
  type SporeConversionQuote,
} from "./spore-conversion.js";

export function automaticActivationFailureIsTransient(message: string): boolean {
  return activationFailureIsTransient(message);
}

function sellerPayoutJson(batch: PayoutBatch): Omit<PayoutBatch, "destinationReference"> {
  const { destinationReference: _privateDestinationReference, ...safe } = batch;
  return safe;
}

function safeSporeQuote(quote: SporeConversionQuote) {
  const { signature, sellerId: _sellerId, ...safe } = quote;
  return {
    ...safe,
    signatureDigest: createHash("sha256").update(signature, "utf8").digest("hex"),
  };
}

export { NETWORK_TELEMETRY_INTERVAL_MS, NETWORK_TELEMETRY_RETENTION_DAYS };
const SIGNED_WORKER_ADMISSION_PATHS = new Set([
  ...signedGroupPaths,
  "/internal/v1/nodes/enrollments/redeem",
  "/internal/v1/workers/admission-challenge",
  "/internal/v1/workers/credential-rotation-challenge",
  "/internal/v1/workers/credential-rotation",
  "/internal/v1/workers/register",
]);
const WORKER_CONNECT_PATH = "/internal/v1/workers/connect";
const WORKER_NODE_CONTROL_PATH = /^\/internal\/v1\/nodes\/([^/]+)\/(?:commands(?:\/results)?|snapshot|replicas)$/;

export interface CoordinatorRuntime {
  app: FastifyInstance;
  database: MeshDatabase;
  store: MeshStore;
  scheduler: Scheduler;
  hub: WorkerHub;
  mobileHub: MobileComputeHub;
  service: MeshService;
  apiAccess: ApiAccessManager;
  studioAgents: StudioAgentStore;
  studioContext: StudioContextStore;
  studioRuntime: StudioAgentRuntime;
  billing: BillingManager;
  billingCheckout: BillingCheckoutService | null;
  stablecoinCheckout: StablecoinCheckoutService | null;
  billingOperations: BillingOperationsMonitor;
  sellerEarnings: SellerEarningsManager;
  sellerPayouts: PayoutManager | null;
  sellerDestinations: SellerDestinationManager;
  payoutDispatch: PayoutDispatchService | null;
  sporeConversionQuotes: SporeConversionQuoteStore | null;
  economicLedger: EconomicLedger;
  executionReceipts: ExecutionReceiptStore;
  physicalContributionEvidence: PhysicalContributionEvidenceAuthority;
  persistence: SupabasePersistence | null;
  deploymentController: DeploymentControlPlane;
  handoff: CoordinatorHandoff; // Overlapping-coordinator leadership, fenced recovery and drain.
  close(): Promise<void>;
}

export interface CoordinatorActivationContext {
  store: MeshStore;
  hub: WorkerHub;
  scheduler: Scheduler;
  deploymentController: DeploymentControlPlane;
}

export async function createCoordinator(
  config: CoordinatorConfig,
  options: {
    logger?: boolean;
    ggufTrust?: Parameters<typeof registerGguf>[1];
    activationManager?: ModelActivationManager;
    activationManagerFactory?: (context: CoordinatorActivationContext) => ModelActivationManager;
    releaseTokenVerifier?: (token: string) => Promise<GitHubReleaseClaims>;
    mobileDisconnectedRetentionMs?: number;
    automaticActivationRetryDelaysMs?: readonly number[];
    buildIdentity?: NativeBuildIdentity | null;
    runtimeMetadata?: NativeRuntimeBuildMetadata;
    benchmarkStorageRoot?: string;
    releaseTransactionRoot?: string;
    releaseChunkBodyLimitBytes?: number;
    supabaseAuthService?: SupabaseAuthService;
    billingInbound?: Omit<BillingInboundRoutesOptions, "manager">;
    billingCheckout?: {
      gateway: StripeCheckoutGateway;
      config: BillingCheckoutServiceConfig;
    };
    stablecoinCheckout?: {
      gateway: StablecoinPaymentGateway;
      config: StablecoinCheckoutConfig;
    };
    sellerPayoutPolicy?: PayoutPolicy;
    sellerDestinationVerifierKeys?: ReadonlyMap<string, string>;
    stablePayoutGateway?: PayoutGateway;
    sporePayoutGateway?: PayoutGateway;
    payoutSettlementVerifier?: PayoutSettlementVerifier;
    modelCapacityInspector?: typeof inspectHubModelCapacity;
    modelCapacityKey?: (source: string) => string | null;
    engineRuntimeProfileReconciliation?: boolean;
    studioInference?: StudioInference;
    globalRateLimitMax?: number;
  } = {},
): Promise<CoordinatorRuntime> {
  assertCoordinatorNetworkSecurity(config);
  const runtimeMetadata = options.runtimeMetadata
    ?? readNativeRuntimeBuildMetadata(resolve(import.meta.dirname, "../.."));
  const coordinatorBuildIdentity = options.buildIdentity === undefined
    ? runtimeMetadata.buildIdentity
    : options.buildIdentity;
  if (
    coordinatorBuildIdentity
    && coordinatorBuildIdentity.version !== runtimeMetadata.version
  ) {
    throw new Error(
      `coordinator_build_version_mismatch:${coordinatorBuildIdentity.version}:${runtimeMetadata.version}`,
    );
  }
  const runtimeVersion = runtimeMetadata.version;
  const runtimeRevision = runtimeMetadata.revision;
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 2 * 1024 * 1024 });
  const background = new AsyncTaskScope((task, error) => app.log.error({ task, error }, "coordinator background task failed"));
  registerCanonicalLandingHostRedirect(app);
  app.setErrorHandler(async (error, request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: { code: "invalid_request", message: "Request validation failed", details: error.issues },
      });
    }
    if (error instanceof ComponentReleaseStoreError) {
      const path = request.url.split("?", 1)[0] ?? request.url;
      return (await sendComponentReleaseError(
        reply,
        error,
        request.method === "GET" && path.startsWith("/updates/v1/")
          ? "public"
          : "admin",
      ));
    }
    if (error instanceof MeshServiceError) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof ApiAccessError) {
      if (error.retryAfterSeconds !== undefined) {
        reply.header("retry-after", error.retryAfterSeconds);
      }
      return reply.code(error.statusCode).send({
        error: { code: error.code, message: error.message },
      });
    }
    if (error instanceof BillingCheckoutError) {
      return reply.code(error.statusCode).send({
        error: { code: error.code, message: error.message },
      });
    }
    if (
      error instanceof PayoutError
      || (error instanceof Error
        && error.name === "PayoutError"
        && typeof (error as Error & { code?: unknown }).code === "string")
    ) {
      const payoutError = error as PayoutError;
      const statusCode = payoutError.code === "payout_not_found" ? 404
        : payoutError.code === "payout_gateway_unavailable" ? 503
          : payoutError.code.startsWith("invalid_") ? 400
            : 409;
      return reply.code(statusCode).send({
        error: { code: payoutError.code, message: payoutError.message },
      });
    }
    if (error instanceof SellerEarningsError) {
      return reply.code(400).send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof WorkerAdmissionError) {
      return reply.code(error.statusCode).send({
        error: { code: error.code, message: error.message },
      });
    }
    const statusCode = (error as { statusCode?: number }).statusCode;
    if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
      return reply.send(error);
    }
    app.log.error(error);
    return reply.code(500).send({
      error: { code: "internal_error", message: "The coordinator could not process the request" },
    });
  });

  await app.register(rateLimit, {
    global: true,
    max: options.globalRateLimitMax ?? 600,
    timeWindow: "1 minute",
    hook: "onRequest",
    keyGenerator: rateLimitKeyGenerator(config.rateLimitTrustedProxies),
  });
  const apiAccessEnabled = config.apiAccessEnabled ?? false;
  const isAccountNodeRoute = (path: string): boolean =>
    path === "/v1/nodes"
    || path.startsWith("/v1/nodes/")
    || path.startsWith("/v1/node-ownership-transfers/");
  const contentSecurityPolicy = new ContentSecurityPolicyHeader(Date.now, Boolean(config.turnstileSiteKey));
  app.addHook("onRequest", async (request, reply) => {
    // The public UI and mobile worker must never be embeddable as drive-by
    // compute or run injected scripts. Apply the policy to every response so it
    // remains true even when a reverse proxy does not add security headers.
    const path = request.url.split("?", 1)[0] ?? request.url, embeddable = EMBEDDABLE_PUBLIC_PATHS.has(path);
    reply.header("Content-Security-Policy", embeddable ? allowAgentFraming(contentSecurityPolicy.header()) : contentSecurityPolicy.header());
    if (!embeddable) reply.header("X-Frame-Options", "DENY");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "strict-origin-when-cross-origin");
    reply.header("Strict-Transport-Security", "max-age=31536000"); // ignored on plain HTTP
    if (path.startsWith("/v1/") || path.startsWith("/public/v1/")) {
      reply.header("Access-Control-Allow-Origin", "*");
      reply.header("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
      reply.header(
        "Access-Control-Allow-Headers",
        "Authorization,Content-Type,Idempotency-Key",
      );
      reply.header(
        "Access-Control-Expose-Headers",
        "X-Network-Request-Id,X-Network-Session-Id,X-RateLimit-Limit,"
        + "X-RateLimit-Remaining,X-RateLimit-Reset,X-Token-Balance",
      );
      reply.header("Vary", "Origin");
      if (request.method === "OPTIONS") return reply.code(204).send();
    }
  });
  const internalToken = config.internalToken ?? config.modelAdminToken ?? config.networkToken;
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?", 1)[0] ?? request.url;
    if (!path.startsWith("/internal/v1/mobile/experts/")
      && !path.startsWith("/internal/v1/mobile/layers/")) return;
    if (!internalToken) {
      return reply.code(503).send({
        error: {
          code: "internal_administration_not_configured",
          message: "Mobile expert administration requires MYCELLIOS_INTERNAL_TOKEN.",
        },
      });
    }
    const received = parseBearerToken(request.headers.authorization);
    if (!received || !constantTimeEqual(received, internalToken)) {
      return reply.code(401).send({ error: { code: "invalid_internal_token" } });
    }
  });
  if (config.networkToken) {
    const expectedToken = config.networkToken;
    app.addHook("onRequest", async (request, reply) => {
      const path = request.url.split("?", 1)[0] ?? request.url;
      if (
        !path.startsWith("/internal/v1/")
        && !(path.startsWith("/v1/") && !apiAccessEnabled)
      ) return;
      if (path.startsWith("/internal/v1/releases/")) return;
      if (path === "/v1/auth/me") return;
      // Account-owned node operations use the user's renewable Supabase
      // session. They must reach the account authenticator below instead of
      // being mistaken for requests that require the static network secret.
      if (isAccountNodeRoute(path)) return;
      const received = parseBearerToken(request.headers.authorization);
      // Remote public workers prove possession of a stable device key on these
      // routes. Registration returns a narrowly scoped session token for the
      // worker WebSocket; the global network secret never leaves the server.
      if (SIGNED_WORKER_ADMISSION_PATHS.has(path)) {
        if (!received || constantTimeEqual(received, expectedToken)) return;
        return reply.code(401).send({ error: { code: "invalid_network_token" } });
      }
      // Mobile expert administration has its own stronger control-plane
      // credential above. Requiring both secrets in one Authorization header
      // would make the route impossible to use when the tokens differ.
      if (path.startsWith("/internal/v1/mobile/experts/")
        || path.startsWith("/internal/v1/mobile/layers/")) return;
      if (
        (path === WORKER_CONNECT_PATH || WORKER_NODE_CONTROL_PATH.test(path))
        && received?.startsWith(`${WORKER_SESSION_TOKEN_PREFIX}.`)
      ) return;
      if (!received || !constantTimeEqual(received, expectedToken)) {
        return reply.code(401).send({ error: { code: "invalid_network_token" } });
      }
    });
  }
  const supabaseAuth = options.supabaseAuthService ?? (config.supabaseUrl && config.supabaseServiceRoleKey
    ? new SupabaseAuthService(config.supabaseUrl, config.supabaseServiceRoleKey, fetch, config.supabaseTrustedOAuthClientIds, config.supabaseTrustedOAuthIssuer)
    : null);
  const authorizedAdministrativeRequests = new WeakSet<FastifyRequest>();
  const markAdministrativeRequestAuthorized = (
    request: FastifyRequest,
  ): true => {
    authorizedAdministrativeRequests.add(request);
    return true;
  };
  const authorizeAdministrativeMutation = async (
    request: FastifyRequest,
    reply: FastifyReply,
    allowedRoles: readonly NonNullable<AuthenticatedNetworkUser["role"]>[] =
      ["owner", "admin", "operator"],
  ): Promise<boolean> => {
    if (authorizedAdministrativeRequests.has(request)) return true;
    const expected = config.modelAdminToken;
    if (!expected && isTrustedLocalRequest(request)) {
      return markAdministrativeRequestAuthorized(request);
    }
    const legacyHeader = request.headers["x-mycellios-admin-token"];
    const legacyToken = typeof legacyHeader === "string"
      ? legacyHeader.trim()
      : Array.isArray(legacyHeader) ? legacyHeader[0]?.trim() : undefined;
    const bearer = parseBearerToken(request.headers.authorization);
    if (expected && (
      (legacyToken && constantTimeEqual(legacyToken, expected))
      || (bearer && constantTimeEqual(bearer, expected))
    )) return markAdministrativeRequestAuthorized(request);
    if (bearer && supabaseAuth) {
      try {
        const user = await supabaseAuth.authenticate(bearer);
        if (user?.role && allowedRoles.includes(user.role)) {
          return markAdministrativeRequestAuthorized(request);
        }
        if (user) {
          void reply.code(403).send({
            error: {
              code: "insufficient_network_role",
              message: "Your Mycellios account does not have permission to administer the shared network.",
            },
          });
          return false;
        }
      } catch (error) {
        app.log.warn(
          { error: error instanceof Error ? error.message : String(error) },
          "Supabase authorization lookup failed",
        );
      }
    }
    if (!expected && !supabaseAuth) {
      void reply.code(503).send({
        error: {
          code: "model_administration_not_configured",
          message: "Remote network administration requires Supabase Auth or MYCELLIOS_MODEL_ADMIN_TOKEN.",
        },
      });
      return false;
    }
    void reply.code(401).send({
      error: {
        code: "invalid_model_admin_token",
        message: "Sign in with an authorized Mycellios account or enter the administrator token.",
      },
    });
    return false;
  };
  const requireRecentAdministrativeReauth = (
    request: FastifyRequest,
    reply: FastifyReply,
  ): boolean => {
    const configuredSecret = config.modelAdminToken;
    const legacyHeader = request.headers["x-mycellios-admin-token"];
    const legacyToken = typeof legacyHeader === "string"
      ? legacyHeader.trim()
      : Array.isArray(legacyHeader) ? legacyHeader[0]?.trim() : undefined;
    const bearer = parseBearerToken(request.headers.authorization);
    if (configuredSecret && (
      (legacyToken && constantTimeEqual(legacyToken, configuredSecret))
      || (bearer && constantTimeEqual(bearer, configuredSecret))
    )) return true;
    if (!bearer && isTrustedLocalRequest(request)) return true;
    if (bearer && recentAal2ClaimsAreValid(bearer)) return true;
    void reply.code(403).send({ error: {
      code: "recent_aal2_reauthentication_required",
      message: "Publishing update artifacts or channels requires a recent MFA-backed sign-in.",
    } });
    return false;
  };
  app.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer", bodyLimit: 512 * 1024 * 1024 },
    (_request, body, done) => done(null, body),
  );
  if (config.storageBackend === "postgres" && !config.databaseUrl) throw new Error("mycellios_postgres_database_url_required");
  const database = config.storageBackend === "postgres"
    ? await MeshDatabase.openPostgres(config.databaseUrl!, config.databaseSchema)
    : await MeshDatabase.open(config.databasePath);
  const handoff = await CoordinatorHandoff.start(app, database, config, runtimeRevision, runtimeVersion);
  if (
    !isCoordinatorLoopbackHost(config.host)
    && (!config.economicReceiptSigningKeyId || !config.economicReceiptSigningPrivateKey)
  ) throw new Error("receipt_signing_key_required_for_public_coordinator");
  const developmentEconomicKey = config.economicReceiptSigningPrivateKey
    ? null
    : generateKeyPairSync("ed25519").privateKey;
  const receiptSigning = {
    keyId: config.economicReceiptSigningKeyId ?? "economic-loopback-ephemeral",
    privateKey: config.economicReceiptSigningPrivateKey ?? developmentEconomicKey!,
  };
  const economicLedger = new EconomicLedger(database, { receiptSigning });
  if (config.referralRewardsEnabled && !config.contributionCreditFunding) throw new Error("Referral rewards require the credit wallet");
  const creditWallet = config.contributionCreditFunding ? new ContributionCreditWallet(database, economicLedger, config.referralRewardsEnabled) : null;
  const referrals = config.referralRewardsEnabled ? new Referrals(database, config.referralEmailPepper ?? "") : null;
  await referrals?.initialize();
  if (creditWallet) await creditWallet.initialize();
  const executionReceipts = new ExecutionReceiptStore(database, receiptSigning);
  const modelCertifications = config.modelCertificationPinnedKeys?.length
    ? new ModelCertificationRegistry(database, config.modelCertificationPinnedKeys) : null;
  const physicalContributionEvidence = new PhysicalContributionEvidenceAuthority(database);
  (await economicLedger.registerDefaultInternalPricing(config.voluntaryFreeReplicas));
  const workerAdmission = new WorkerAdmissionAuthority(database);
  const nodeOwnerPolicy = NodeOwnerPolicy.fromEnvironment(database);
  const tripwires = Tripwires.fromEnvironment(process.env, app.log); tripwires?.register(app);
  const nodeEnrollments = new NodeEnrollmentStore(database, undefined, nodeOwnerPolicy);
  const nodeCommands = new NodeCommandStore(database);
  const nodeReconciliation = new NodeReconciliationStore(database, nodeCommands);
  const nodeOwnershipTransfers = new NodeOwnershipTransferStore(database, undefined, nodeOwnerPolicy);
  const workerSessionPrincipals = new WeakMap<FastifyRequest, string>();
  const workerSessionContexts = new WeakMap<FastifyRequest, {
    workerId: string; identityKind: "device" | "cell"; identityId: string;
    credentialFingerprint: string; generation: number | null;
  }>();
  if (config.networkToken) {
    app.addHook("onRequest", async (request, reply) => {
      const path = request.url.split("?", 1)[0] ?? request.url;
      const nodeControlPath = WORKER_NODE_CONTROL_PATH.exec(path);
      if (path !== WORKER_CONNECT_PATH && !nodeControlPath) return;
      const token = parseBearerToken(request.headers.authorization);
      if (token && constantTimeEqual(token, config.networkToken!)) return;
      const claims = token ? verifyWorkerSessionToken(config.networkToken!, token) : null;
      const credential = claims
        ? (await database.getWorkerAdmissionCredential(claims.identityKind, claims.identityId))
        : null;
      const ownership = claims?.identityKind === "device"
        ? (await database.getNodeOwnership("device", claims.identityId))
        : null;
      if (
        !claims
        || !credential
        || credential.status !== "active"
        || credential.fingerprint !== claims.credentialFingerprint
        || (claims.identityKind === "device" && (
          !ownership || ownership.status !== "active" || ownership.credentialFingerprint !== claims.credentialFingerprint
        ))
      ) {
        return reply.code(401).send({
          error: { code: "invalid_worker_session_token" },
        });
      }
      if (nodeControlPath && (claims.identityKind !== "device" || claims.identityId !== decodeURIComponent(nodeControlPath[1]!))) {
        return reply.code(403).send({ error: { code: "worker_session_wrong_node" } });
      }
      workerSessionPrincipals.set(request, nodeControlPath ? claims.identityId : claims.workerId);
      workerSessionContexts.set(request, {
        workerId: claims.workerId, identityKind: claims.identityKind, identityId: claims.identityId,
        credentialFingerprint: claims.credentialFingerprint,
        generation: ownership?.generation ?? null,
      });
    });
  }
  const apiAccess = new ApiAccessManager(database, {
    starterTokens: config.apiStarterTokens ?? 25_000,
    requestsPerMinute: config.apiRequestsPerMinute ?? 30,
    maxConcurrent: config.apiMaxConcurrent ?? 2,
    maxActiveKeys: config.apiMaxActiveKeys ?? 10,
  }, undefined, Boolean(creditWallet), config.databasePath === ":memory:"
    ? undefined
    : fileAccountLimitOverrides(join(dirname(config.databasePath), "api-account-limits.json")));
  const studioAgents = new StudioAgentStore(database);
  const managedGateway = await initializeManagedProvider(config, database, creditWallet, apiAccess);
  const studioContext = new StudioContextStore(database);
  const billing = new BillingManager(database, apiAccess);
  const sellerEarnings = new SellerEarningsManager(database, new Map());
  const sellerDestinationVerifierKeys = options.sellerDestinationVerifierKeys
    ?? new Map(config.sellerPayout?.destinationVerifierKeys.map(
      (entry) => [entry.keyId, entry.publicKey] as const,
    ) ?? []);
  const sellerDestinations = new SellerDestinationManager(database, sellerDestinationVerifierKeys);
  const configuredSellerPayoutPolicy = options.sellerPayoutPolicy ?? (config.sellerPayout
    ? {
        minimumUsdMicros: config.sellerPayout.minimumUsdMicros,
        spore: config.sellerPayout.spore,
      }
    : null);
  const sellerPayouts = configuredSellerPayoutPolicy
    ? new PayoutManager(database, {
        ...configuredSellerPayoutPolicy,
        requireVerifiedDestination: true,
      })
    : null;
  const stablePayoutGateway = options.stablePayoutGateway ?? (config.stripeConnectPayout
    ? new StripeConnectPayoutGateway(config.stripeConnectPayout)
    : null);
  const payoutSettlementVerifier = options.payoutSettlementVerifier ?? (config.sellerPayout
    ? new PayoutSettlementVerifier(
        new Map(config.sellerPayout.settlementVerifierKeys.map(
          (entry) => [entry.keyId, entry.publicKey] as const,
        )),
        config.sellerPayout.settlementEvidenceMaxAgeMs,
      )
    : null);
  const sporeConversionQuotes = config.sellerPayout?.sporeConversion
    ? new SporeConversionQuoteStore(database, new SporeConversionQuoteVerifier({
        trustedOracleKeys: new Map(config.sellerPayout.sporeConversion.trustedOracleKeys.map(
          (entry) => [entry.keyId, entry.publicKey] as const,
        )),
        approvedAssets: new Map(config.sellerPayout.sporeConversion.approvedAssets.map(
          (asset) => [`${asset.chainId}:${asset.assetId}`, { tokenDecimals: asset.tokenDecimals }] as const,
        )),
        maxQuoteAgeMs: config.sellerPayout.sporeConversion.maxQuoteAgeMs,
      }))
    : null;
  const payoutGateways = {
    ...(stablePayoutGateway ? { stable: stablePayoutGateway } : {}),
    ...(options.sporePayoutGateway ? { spore: options.sporePayoutGateway } : {}),
  };
  const payoutDispatch = sellerPayouts && Object.keys(payoutGateways).length > 0
    ? new PayoutDispatchService(database, sellerPayouts, payoutGateways, sporeConversionQuotes)
    : null;
  const billingOperations = new BillingOperationsMonitor(database, {
    stablecoinAllocationStuckMs: 5 * 60_000,
    payoutDispatchStuckMs: 15 * 60_000,
    payoutSettlementStuckMs: 7 * 24 * 60 * 60_000,
  });
  const configuredBillingInbound = {
    ...(config.stripeWebhookSecrets && config.stripeWebhookLivemode !== undefined
      ? {
          stripe: new StripeBillingInbound({
            endpointSecrets: config.stripeWebhookSecrets,
            expectedLivemode: config.stripeWebhookLivemode,
          }),
        }
      : {}),
    ...(config.stablecoinWatcher
      ? {
          stablecoin: new StablecoinBillingInbound({
            trustedWatcherKeys: new Map(config.stablecoinWatcher.trustedWatcherKeys.map(
              (entry) => [entry.keyId, entry.publicKey],
            )),
            chains: new Map(config.stablecoinWatcher.chains.map(
              (entry) => [entry.chainId, {
                asset: entry.asset,
                minimumConfirmations: entry.minimumConfirmations,
              }],
            )),
          }),
        }
      : {}),
    ...options.billingInbound,
  };
  await registerBillingInboundRoutes(app, {
    manager: billing,
    ...configuredBillingInbound,
  });
  const configuredCheckout = options.billingCheckout ?? (config.stripeCheckout
    ? {
        gateway: new StripeRestGateway({ secretKey: config.stripeCheckout.secretKey }),
        config: {
          planId: "mycellios-go",
          planVersion: 1,
          subscriptionPriceId: config.stripeCheckout.subscriptionPriceId,
          successUrl: config.stripeCheckout.successUrl,
          cancelUrl: config.stripeCheckout.cancelUrl,
          portalReturnUrl: config.stripeCheckout.portalReturnUrl,
          topUpPacks: config.stripeCheckout.topUpPacks,
        },
      }
    : null);
  if (config.stripeCheckout) {
    (await billing.registerPlan({
      planId: "mycellios-go",
      version: 1,
      priceCurrency: "EUR",
      priceMicros: 10_000_000,
      includedTokens: config.stripeCheckout.includedTokens,
      status: "active",
    }));
  }
  const billingCheckout = configuredCheckout
    ? new BillingCheckoutService(
        database,
        billing,
        configuredCheckout.gateway,
        configuredCheckout.config,
      )
    : null;
  const stablecoinCheckout = options.stablecoinCheckout
    ? new StablecoinCheckoutService(
        database,
        billing,
        options.stablecoinCheckout.gateway,
        options.stablecoinCheckout.config,
      )
    : null;
  const apiPrincipals = new WeakMap<FastifyRequest, ApiRequestPrincipal>();
  const principalFor = (request: FastifyRequest): ApiRequestPrincipal => {
    const principal = apiPrincipals.get(request);
    if (!principal) {
      throw new ApiAccessError(
        "authentication_required",
        "Sign in or provide a Mycellios API key.",
        401,
      );
    }
    return principal;
  };
  const devFree = config.devFreeEnabled && supabaseAuth && managedGateway
    && config.managedProvider?.upstream !== "openrouter"
    ? new DevFreeAccess(supabaseAuth, managedGateway.textGateway) : null;
  app.addHook("preHandler", async (request, reply) => {
    const token = parseBearerToken(request.headers.authorization);
    if (token && isDevCredential(token)) {
      if (!devFree) return reply.code(401).send({ error: { code: "invalid_dev_credential" } });
      return devFree.handle(token, request, reply);
    }
    if (request.method === "OPTIONS") return;
    const path = request.url.split("?", 1)[0] ?? request.url;
    if (!path.startsWith("/v1/") || path === "/v1/auth/me" ||
        (config.referralRewardsEnabled && /^\/v1\/referrals\/visit\/[A-Za-z0-9_-]{43}$/.test(path))) return;
    if (!apiAccessEnabled && !isAccountNodeRoute(path)) return;
    if (!token) {
      return reply.code(401).send({
        error: {
          code: "authentication_required",
          message: "Sign in or provide a Mycellios API key.",
        },
      });
    }
    if (config.networkToken && constantTimeEqual(token, config.networkToken)) {
      apiPrincipals.set(request, { kind: "system" });
      return;
    }
    if (token.startsWith(API_KEY_PREFIX)) {
      const principal = (await apiAccess.authenticateKey(token));
      if (!principal) {
        tripwires?.observeKey(token, request);
        return reply.code(401).send({
          error: { code: "invalid_api_key", message: "The Mycellios API key is invalid or revoked." },
        });
      }
      if (!(await eventAgentAccess(config.eventDemo, database, principal, request)))
        return reply.code(403).send({ error: { code: "demo_access_expired_or_unavailable" } });
      apiPrincipals.set(request, principal);
      return;
    }
    if (!supabaseAuth) {
      return reply.code(503).send({
        error: {
          code: "account_authentication_unavailable",
          message: "Account authentication is not configured on this coordinator.",
        },
      });
    }
    try {
      const user = await supabaseAuth.authenticate(token);
      if (!user) {
        return reply.code(401).send({
          error: { code: "invalid_access_token", message: "The account session is invalid or expired." },
        });
      }
      (await apiAccess.getOrCreateAccount(user.id));
      if (creditWallet) await grantWelcomeCredits(database, {
        userId: user.id, emailVerified: user.emailVerified === true,
      });
      apiPrincipals.set(request, {
        kind: "user",
        userId: user.id,
        email: user.email,
        emailVerified: user.emailVerified === true,
        role: user.role,
      });
    } catch (error) {
      app.log.warn(
        { error: error instanceof Error ? error.message : String(error) },
        "Account authentication lookup failed",
      );
      return reply.code(503).send({
        error: {
          code: "account_authentication_unavailable",
          message: "The account service could not validate this request.",
        },
      });
    }
  });
  managedGateway?.mount(app, principalFor);
  if (referrals) mountReferralRoutes(app, { service: referrals,
    // The receipt and Agent sign-in must share the canonical browser origin.
    publicOrigin: "https://www.mycellios.com",
    account: request => { const principal = principalFor(request); return principal.kind === "user" ? principal : null; } });
  const store = new MeshStore(database);
  await handoff.register(store);
  const persistence = config.supabaseUrl && config.supabaseServiceRoleKey
    ? new SupabasePersistence(store, {
        url: config.supabaseUrl,
        serviceRoleKey: config.supabaseServiceRoleKey,
        required: config.supabasePersistenceRequired ?? false, flushEnabled: handoff.leaderAtStartup,
      })
    : null;
  await persistence?.initialize();
  const deploymentController = new DeploymentControlPlane(store);
  if (handoff.leaderAtStartup) (await deploymentController.initialize());
  await app.register(websocket, { options: { maxPayload: 10 * 1024 * 1024 } });
  registerGguf(app, options.ggufTrust);
  const mobileAssetsPath = resolveMobileAssetsPath(config.mobileAssetsPath, runtimeMetadata.root);
  if (mobileAssetsPath) {
    contentSecurityPolicy.addRoot(mobileAssetsPath);
    await app.register(staticFiles, {
      root: mobileAssetsPath,
      prefix: "/browser/",
      decorateReply: false,
      index: "index.html",
      cacheControl: false,
      setHeaders: setPublicAssetCacheHeaders,
    });
    await app.register(staticFiles, {
      root: mobileAssetsPath,
      prefix: "/mobile/",
      decorateReply: false,
      index: "index.html",
      cacheControl: false,
      setHeaders: setPublicAssetCacheHeaders,
    });
    app.get("/browser", async (_request, reply) => reply.redirect("/browser/"));
    app.get("/mobile", async (_request, reply) => reply.redirect("/mobile/"));
  }
  const nodeUpdatesPath = resolveNodeUpdatesPath(
    config.nodeUpdatesPath,
    runtimeMetadata.root,
  );
  const releaseDownloadsPath = resolveReleaseDownloadsPath(
    config.releaseDownloadsPath,
    config.landingAssetsPath,
    runtimeMetadata.root,
  );
  const publicAssetVersion = runtimeVersion;
  const uploadUpdatesRoot = releaseAssetRoot(
    "updates",
    config.nodeUpdatesPath,
    config.releaseDownloadsPath,
    config.landingAssetsPath,
    runtimeMetadata.root,
  );
  const uploadDownloadsRoot = releaseAssetRoot(
    "downloads",
    config.nodeUpdatesPath,
    config.releaseDownloadsPath,
    config.landingAssetsPath,
    runtimeMetadata.root,
  );
  const releaseTransactions = coordinatorBuildIdentity && runtimeRevision
    ? new NativeReleaseTransactionStore({
      storageRoot: options.releaseTransactionRoot
        ?? releaseTransactionStorageRoot(
          uploadUpdatesRoot,
          uploadDownloadsRoot,
          runtimeMetadata.root,
        ),
      legacyUpdatesRoot: nodeUpdatesPath,
      legacyDownloadsRoot: releaseDownloadsPath,
      sourceId: coordinatorBuildIdentity.sourceId,
      revision: runtimeRevision,
      version: runtimeVersion,
    })
    : null;
  await releaseTransactions?.initialize();
  const componentReleases =
    config.componentUpdatesPath && config.componentUpdatePinnedKeys
      ? new ComponentReleaseStore({
          root: config.componentUpdatesPath,
          verification: {
            pinnedKeys: config.componentUpdatePinnedKeys,
          },
        })
      : null;
  registerSaladGroupRoutes(app, new SaladGroupStore(database, nodeOwnerPolicy), (request) => {
    const principal = principalFor(request);
    return principal.kind === "user" ? principal.userId : null;
  });
  // Snapshot reconciliation and owner-consented verified runtime updates (specs/node-runtime-auto-update).
  await registerNodeRuntimeUpdateRoutes(app, { database, commands: nodeCommands, reconciliation: nodeReconciliation, releases: componentReleases,
    workerSessionNode: (request) => workerSessionPrincipals.get(request), accountId: (request) => { const principal = principalFor(request); return principal.kind === "user" ? principal.userId : null; },
    workerInMaintenance: async (nodeId) => (await store.listWorkers()).some((worker) => worker.identityKind === "device" && worker.identityId === nodeId && hub.isWorkerInMaintenance(worker.id)) });
  const developmentLabs = config.componentUpdatesPath
    ? new DevelopmentLabStore({ root: config.componentUpdatesPath })
    : null;
  await developmentLabs?.initialize();
  const componentTargetSchema = z
    .object({
      channel: z.enum(["dev", "stable"]),
      platform: z.enum(["win32", "linux", "darwin"]),
      arch: z.enum(["x64", "arm64"]),
    })
    .strict();
  app.get(
    "/updates/v1/:channel/:platform/:arch/manifest.json",
    async (request, reply) => {
      if (!componentReleases) return reply.code(404).send();
      const target = componentTargetSchema.parse(request.params);
      let manifest;
      try {
        manifest = await componentReleases.readPublishedManifest(target, {
          verifyArtifacts: false,
        });
      } catch (error) {
        return (await sendComponentReleaseError(reply, error, "public"));
      }
      if (!manifest) return reply.code(404).send();
      reply.header("Cache-Control", "no-cache, no-store, must-revalidate");
      return reply.send(manifest);
    },
  );
  app.get(
    "/updates/v1/artifacts/:digest",
    async (request, reply) => {
      if (!componentReleases) return reply.code(404).send();
      const { digest } = z
        .object({ digest: z.string().regex(/^[0-9a-f]{64}$/) })
        .strict()
        .parse(request.params);
      let artifact;
      try {
        artifact = await componentReleases.openArtifact({
          sha256: `sha256:${digest}`,
        });
      } catch (error) {
        return (await sendComponentReleaseError(reply, error, "public"));
      }
      reply.header("Cache-Control", "public, max-age=31536000, immutable");
      reply.header("ETag", `"sha256:${digest}"`);
      reply.header("Content-Length", artifact.bytes);
      reply.type("application/octet-stream");
      return reply.send(artifact.handle.createReadStream({ autoClose: true }));
    },
  );
  app.put(
    "/public/v1/admin/component-updates/artifacts/:digest",
    {
      bodyLimit: MAX_COMPONENT_ARTIFACT_BYTES,
      onRequest: async (request, reply) => {
        if (!await authorizeAdministrativeMutation(request, reply)) return reply;
        if (!requireRecentAdministrativeReauth(request, reply)) return reply;
      },
    },
    async (request, reply) => {
      if (!authorizedAdministrativeRequests.has(request)) return;
      if (!componentReleases) {
        return reply.code(503).send({
          error: {
            code: "component_updates_not_configured",
            message:
              "Configure MYCELLIOS_COMPONENT_UPDATES_DIST and a pinned channel public key.",
          },
        });
      }
      const { digest } = z
        .object({ digest: z.string().regex(/^[0-9a-f]{64}$/) })
        .strict()
        .parse(request.params);
      if (!Buffer.isBuffer(request.body) || request.body.length < 1) {
        return reply.code(400).send({
          error: { code: "component_update_artifact_body_invalid" },
        });
      }
      let stored;
      try {
        stored = await componentReleases.putArtifact({
          sha256: `sha256:${digest}`,
          bytes: request.body.length,
          body: request.body,
        });
      } catch (error) {
        return (await sendComponentReleaseError(reply, error, "admin"));
      }
      return reply.code(stored.alreadyStored ? 200 : 201).send({
        data: stored,
      });
    },
  );
  app.put(
    "/public/v1/admin/component-updates/:channel/:platform/:arch/manifest",
    {
      bodyLimit: 2 * 1024 * 1024,
      onRequest: async (request, reply) => {
        if (!await authorizeAdministrativeMutation(request, reply)) return reply;
        if (!requireRecentAdministrativeReauth(request, reply)) return reply;
      },
    },
    async (request, reply) => {
      if (!authorizedAdministrativeRequests.has(request)) return;
      if (!componentReleases) {
        return reply.code(503).send({
          error: {
            code: "component_updates_not_configured",
            message:
              "Configure MYCELLIOS_COMPONENT_UPDATES_DIST and a pinned channel public key.",
          },
        });
      }
      const target = componentTargetSchema.parse(request.params);
      let published;
      try {
        published = await componentReleases.publishManifest({
          target,
          manifest: request.body,
        });
        await componentReleases.collectGarbage().catch((error: unknown) => {
          app.log.warn(
            { error: error instanceof Error ? error.message : String(error) },
            "Component release garbage collection failed",
          );
        });
      } catch (error) {
        return (await sendComponentReleaseError(reply, error, "admin"));
      }
      return reply.code(published.alreadyPublished ? 200 : 201).send({
        data: {
          manifestId: published.manifest.manifestId,
          sequence: published.manifest.sequence,
          alreadyPublished: published.alreadyPublished,
          previousManifestId: published.previousManifestId,
        },
      });
    },
  );
  const developmentLabParamsSchema = z.object({
    labId: developmentLabIdSchema,
  }).strict();
  const developmentLabTargetSchema = z.object({
    labId: developmentLabIdSchema,
    channel: z.literal("dev"),
    platform: z.enum(["win32", "linux", "darwin"]),
    arch: z.enum(["x64", "arm64"]),
  }).strict();
  const developmentLabDigestSchema = z.object({
    labId: developmentLabIdSchema,
    digest: z.string().regex(/^[0-9a-f]{64}$/),
  }).strict();
  const labFeedBaseUrl = (
    request: FastifyRequest,
    labId: string,
  ): string => {
    const configured = config.publicApiBaseUrl?.trim().replace(/\/+$/, "");
    const base = configured
      || `${request.protocol}://${request.headers.host ?? request.hostname}`;
    return new URL(
      `development-labs/${encodeURIComponent(labId)}/`,
      `${base}/`,
    ).toString();
  };

  app.post(
    "/public/v1/admin/development-labs",
    {
      onRequest: async (request, reply) => {
        if (!await authorizeAdministrativeMutation(request, reply)) return reply;
      },
    },
    async (request, reply) => {
      if (!authorizedAdministrativeRequests.has(request)) return;
      if (!developmentLabs) {
        return reply.code(503).send({
          error: { code: "development_labs_not_configured" },
        });
      }
      const input = developmentLabCreateRequestSchema.parse(request.body);
      try {
        const created = await developmentLabs.createLab(input);
        return reply.code(201).send({
          data: {
            ...created.lab,
            feedBaseUrl: labFeedBaseUrl(request, created.lab.labId),
            invitation: {
              token: created.token,
              expiresAt: created.expiresAt,
            },
          },
        });
      } catch (error) {
        return (await sendDevelopmentLabError(reply, error));
      }
    },
  );

  app.post(
    "/development-labs/:labId/public/v1/admin/invitations",
    {
      onRequest: async (request, reply) => {
        if (!await authorizeAdministrativeMutation(request, reply)) return reply;
      },
    },
    async (request, reply) => {
      if (!authorizedAdministrativeRequests.has(request)) return;
      if (!developmentLabs) {
        return reply.code(503).send({
          error: { code: "development_labs_not_configured" },
        });
      }
      const { labId } = developmentLabParamsSchema.parse(request.params);
      const input = developmentLabReinviteRequestSchema.parse(
        request.body ?? {},
      );
      try {
        const created = await developmentLabs.createInvitation(
          labId,
          input.ttlSeconds,
        );
        return reply.code(201).send({
          data: {
            ...created.lab,
            feedBaseUrl: labFeedBaseUrl(request, created.lab.labId),
            invitation: {
              token: created.token,
              expiresAt: created.expiresAt,
            },
          },
        });
      } catch (error) {
        return (await sendDevelopmentLabError(reply, error));
      }
    },
  );

  app.post(
    "/development-labs/:labId/public/v1/admin/revoke",
    {
      onRequest: async (request, reply) => {
        if (!await authorizeAdministrativeMutation(request, reply)) return reply;
      },
    },
    async (request, reply) => {
      if (!authorizedAdministrativeRequests.has(request)) return;
      if (!developmentLabs) {
        return reply.code(503).send({
          error: { code: "development_labs_not_configured" },
        });
      }
      const { labId } = developmentLabParamsSchema.parse(request.params);
      try {
        return reply.send({
          data: await developmentLabs.revokeLab(labId),
        });
      } catch (error) {
        return (await sendDevelopmentLabError(reply, error));
      }
    },
  );

  app.post(
    "/development-labs/v1/join",
    async (request, reply) => {
      if (!developmentLabs) {
        return reply.code(503).send({
          error: { code: "development_labs_not_configured" },
        });
      }
      const input = developmentLabRedeemRequestSchema.parse(request.body);
      try {
        const lab = await developmentLabs.redeemInvitation(
          input.labId,
          input.token,
        );
        reply.header("Cache-Control", "no-store");
        return reply.send({
          data: {
            ...lab,
            feedBaseUrl: labFeedBaseUrl(request, lab.labId),
          },
        });
      } catch (error) {
        return (await sendDevelopmentLabError(reply, error));
      }
    },
  );

  app.get(
    "/development-labs/:labId/updates/v1/:channel/:platform/:arch/manifest.json",
    async (request, reply) => {
      if (!developmentLabs) return reply.code(404).send();
      const params = developmentLabTargetSchema.parse(request.params);
      try {
        const releases = await developmentLabs.releaseStore(params.labId);
        const manifest = await releases.readPublishedManifest({
          channel: params.channel,
          platform: params.platform,
          arch: params.arch,
        }, { verifyArtifacts: false });
        if (!manifest) return reply.code(404).send();
        reply.header("Cache-Control", "no-cache, no-store, must-revalidate");
        return reply.send(manifest);
      } catch (error) {
        if (error instanceof DevelopmentLabStoreError) {
          return (await sendDevelopmentLabError(reply, error));
        }
        return (await sendComponentReleaseError(reply, error, "public"));
      }
    },
  );

  app.get(
    "/development-labs/:labId/updates/v1/artifacts/:digest",
    async (request, reply) => {
      if (!developmentLabs) return reply.code(404).send();
      const { labId, digest } = developmentLabDigestSchema.parse(
        request.params,
      );
      try {
        const releases = await developmentLabs.releaseStore(labId);
        const artifact = await releases.openArtifact({
          sha256: `sha256:${digest}`,
        });
        reply.header("Cache-Control", "public, max-age=31536000, immutable");
        reply.header("ETag", `"sha256:${digest}"`);
        reply.header("Content-Length", artifact.bytes);
        reply.type("application/octet-stream");
        return reply.send(
          artifact.handle.createReadStream({ autoClose: true }),
        );
      } catch (error) {
        if (error instanceof DevelopmentLabStoreError) {
          return (await sendDevelopmentLabError(reply, error));
        }
        return (await sendComponentReleaseError(reply, error, "public"));
      }
    },
  );

  app.put(
    "/development-labs/:labId/public/v1/admin/component-updates/artifacts/:digest",
    {
      bodyLimit: MAX_COMPONENT_ARTIFACT_BYTES,
      onRequest: async (request, reply) => {
        if (!await authorizeAdministrativeMutation(request, reply)) return reply;
        if (!requireRecentAdministrativeReauth(request, reply)) return reply;
      },
    },
    async (request, reply) => {
      if (!authorizedAdministrativeRequests.has(request)) return;
      if (!developmentLabs) {
        return reply.code(503).send({
          error: { code: "development_labs_not_configured" },
        });
      }
      const { labId, digest } = developmentLabDigestSchema.parse(
        request.params,
      );
      if (!Buffer.isBuffer(request.body) || request.body.length < 1) {
        return reply.code(400).send({
          error: { code: "component_update_artifact_body_invalid" },
        });
      }
      try {
        const releases = await developmentLabs.releaseStore(labId);
        const stored = await releases.putArtifact({
          sha256: `sha256:${digest}`,
          bytes: request.body.length,
          body: request.body,
        });
        return reply.code(stored.alreadyStored ? 200 : 201).send({
          data: stored,
        });
      } catch (error) {
        if (error instanceof DevelopmentLabStoreError) {
          return (await sendDevelopmentLabError(reply, error));
        }
        return (await sendComponentReleaseError(reply, error, "admin"));
      }
    },
  );
  app.put(
    "/development-labs/:labId/public/v1/admin/component-updates/:channel/:platform/:arch/manifest",
    {
      bodyLimit: 2 * 1024 * 1024,
      onRequest: async (request, reply) => {
        if (!await authorizeAdministrativeMutation(request, reply)) return reply;
        if (!requireRecentAdministrativeReauth(request, reply)) return reply;
      },
    },
    async (request, reply) => {
      if (!authorizedAdministrativeRequests.has(request)) return;
      if (!developmentLabs) {
        return reply.code(503).send({
          error: { code: "development_labs_not_configured" },
        });
      }
      const params = developmentLabTargetSchema.parse(request.params);
      try {
        const releases = await developmentLabs.releaseStore(params.labId);
        const published = await releases.publishManifest({
          target: {
            channel: params.channel,
            platform: params.platform,
            arch: params.arch,
          },
          manifest: request.body,
        });
        await releases.collectGarbage().catch((error: unknown) => {
          app.log.warn(
            { error: error instanceof Error ? error.message : String(error) },
            "Development lab component garbage collection failed",
          );
        });
        return reply.code(published.alreadyPublished ? 200 : 201).send({
          data: {
            manifestId: published.manifest.manifestId,
            sequence: published.manifest.sequence,
            alreadyPublished: published.alreadyPublished,
            previousManifestId: published.previousManifestId,
          },
        });
      } catch (error) {
        if (error instanceof DevelopmentLabStoreError) {
          return (await sendDevelopmentLabError(reply, error));
        }
        return (await sendComponentReleaseError(reply, error, "admin"));
      }
    },
  );
  app.get("/updates/node/:fileName", async (request, reply) => {
    const { fileName } = z.object({
      fileName: z.string().min(1).max(160),
    }).parse(request.params);
    return (await serveReleaseAsset(
      request,
      reply,
      await releasePublicAssetPath(
        releaseTransactions,
        "updates",
        fileName,
        nodeUpdatesPath,
      ),
    ));
  });
  app.get("/downloads/:fileName", async (request, reply) => {
    const { fileName } = z.object({
      fileName: z.string().min(1).max(160),
    }).parse(request.params);
    return (await serveReleaseAsset(
      request,
      reply,
      await releasePublicAssetPath(
        releaseTransactions,
        "downloads",
        fileName,
        releaseDownloadsPath,
      ),
    ));
  });
  registerInstallerCatalogRoutes(app, config.releaseDownloadsPath);
  registerPublicDownloadRoutes(app, {
    version: publicAssetVersion,
    downloadsRoot: releaseDownloadsPath,
    transactions: releaseTransactions,
  });
  const activationCheckpoints = new ActivationCheckpointStore(async (keyId) => {
    const credential = (await database.listWorkerAdmissionCredentials(10_000))
      .find((candidate) => candidate.fingerprint === keyId);
    if (!credential || credential.status !== "active" || credential.algorithm !== "ed25519") {
      return undefined;
    }
    try {
      return createPublicKey({
        key: Buffer.from(credential.publicKey, "base64url"),
        format: "der",
        type: "spki",
      });
    } catch {
      return undefined;
    }
  }, {
    maxEntries: 8,
    maxEntryBytes: 512 * 1024 * 1024,
    maxTotalBytes: 1024 * 1024 * 1024,
  });
  const hub = (await WorkerHub.create(store, {
    activationCheckpointTransfers: new ActivationCheckpointTransferAuthority(
      activationCheckpoints,
    ),
  }));
  const fleetContribution = new FleetContributionController(store, hub);
  const trustedProxies = new Set(config.rateLimitTrustedProxies ?? []), siteAnalytics = new SiteAnalytics(database); await siteAnalytics.initialize();
  registerSiteAnalyticsRoutes(app, { analytics: siteAnalytics, adminToken: config.modelAdminToken, clientAddress: (request) => rateLimitClientKey(request.ip, request.headers["x-forwarded-for"], trustedProxies) });
  hub.attach(app, {
    clientAddress: (request) => rateLimitClientKey(request.ip, request.headers["x-forwarded-for"], trustedProxies),
    authorizedWorkerId: (request) => workerSessionPrincipals.get(request) ?? null,
    authorizedSession: (request) => workerSessionContexts.get(request) ?? null,
    sessionIsCurrent: async (session) => {
      const credential = (await database.getWorkerAdmissionCredential(session.identityKind, session.identityId));
      if (!credential || credential.status !== "active" || credential.fingerprint !== session.credentialFingerprint) return false;
      if (session.identityKind !== "device") return true;
      const ownership = (await database.getNodeOwnership("device", session.identityId));
      return Boolean(ownership && ownership.status === "active"
        && ownership.credentialFingerprint === session.credentialFingerprint
        && ownership.generation === session.generation);
    },
  });
  const scheduler = new Scheduler(store, {
    runtimeLinkObservations: () => hub.runtimeLinkObservations(),
    strictRuntimeLinks: true, currentWorkerSessionId: id => hub.currentWorkerSessionId(id),
  });
  const { mobileHub, browserInference } = await initializeBrowserCompute(app, { config, database, wallet: creditWallet,
    api: apiAccess, apiEnabled: apiAccessEnabled, principal: principalFor, workerAdmission, trusted: isTrustedLocalRequest,
    disconnectedRetentionMs: options.mobileDisconnectedRetentionMs, persistence, gateway: managedGateway?.textGateway });
  await initializeGuestChat(app, config.guestChat, database, managedGateway?.textGateway,
    (request) => rateLimitClientKey(request.ip, request.headers["x-forwarded-for"], trustedProxies));
  if (persistence && config.mobileExpertArtifactsPath) {
    (await queueExistingMobileArtifacts(persistence, config.mobileExpertArtifactsPath));
  }
  const service = (await MeshService.create(store, scheduler, hub, config.requestTimeoutMs, { modelRequestTimeoutsMs: config.modelRequestTimeoutsMs,
    leaseRejectionHold: process.env.MYCELLIOS_LEASE_REJECTION_HOLD === "1", recoverOrphanedJobsOnStart: !handoff.fenced }));
  await handoff.recoverAtStartup();
  service.on("lease_rejection_anomaly", (anomaly) => app.log.warn({ event: "lease_rejection_anomaly", ...anomaly },
    "A worker rejected an anomalous share of offers after receiving their content"));
  if (!handoff.fenced || handoff.leaderAtStartup) await apiAccess.reconcileRestartedZeroTokenUsage();
  const attachExecutionReceipt = async (
    event: Extract<JobStreamEvent, { type: "completed" }>,
    modelId: string,
    routeClass: "replica" | "pipeline",
  ): Promise<Extract<JobStreamEvent, { type: "completed" }>> => {
    if (!event.result.networkTrace || !event.result.recovery || !event.result.privacy) throw new Error("execution_receipt_evidence_is_incomplete");
    const job = (await store.getJob(event.result.jobId));
    if (!job || job.status !== "completed") throw new Error("execution_receipt_job_is_not_completed");
    const receiptBody = {
      schema: "mycellios-execution-receipt/1",
      jobId: event.result.jobId,
      modelIdHash: sha256CanonicalEvidence({ kind: "model", id: modelId }),
      routeClass,
      metrics: {
        inputTokens: event.result.metrics.inputTokens,
        outputTokens: event.result.metrics.outputTokens,
        ttftMs: event.result.metrics.ttftMs,
        activeMs: event.result.metrics.activeMs,
      },
      networkTraceDigest: sha256CanonicalEvidence(event.result.networkTrace),
      recovery: event.result.recovery,
      privacy: event.result.privacy,
      completedAt: job.updatedAt,
    } as const;
    const receipt = (await executionReceipts.record(receiptBody, {
      trace: event.result.networkTrace,
      regionForWorker: async (workerId) => (await store.getWorker(workerId))?.capabilities.region ?? null,
    }));
    return { ...event, result: { ...event.result, executionReceiptId: receipt.receiptId } };
  };
  bindFreeNative(database, { ledger: economicLedger, service, receipt: attachExecutionReceipt, models: () => scheduler.listAvailableModels({connectedWorkerIds: hub.connectedWorkerIds()}, config) });
  registerNativeReplicaQualifications(app, { adminToken: config.modelAdminToken, networkToken: config.networkToken,
    hub, store, service, attachReceipt: attachExecutionReceipt });
  registerNodeReplicaRoutes(app, { database, service, sessionPrincipal: (request) => workerSessionPrincipals.get(request) });
  registerLongFormTranscriptionRoutes(app, { requireCredential: apiAccessEnabled, hasQualifiedNano: () => scheduler.hasQualifiedNanoTranscription(workerId => hub.currentWorkerSessionId(workerId)) });
  registerSpanishSpeechDiscovery(app, () => creditWallet ? scheduler.hasQualifiedZonos(workerId => hub.currentWorkerSessionId(workerId)) : Promise.resolve(false), model => economicLedger.resolvePricingPolicy(model, "remote-replica", Date.now()));
  const studioInference: StudioInference = options.studioInference ?? (async (request) => {
    const chat: ChatCompletionRequest = {
      model: request.model,
      messages: request.messages,
      max_tokens: request.maxOutputTokens,
      deadline_ms: request.deadlineMs,
      privacy: { trust: "trusted-only", boundary: "trusted-edges" },
    };
    if (!(await service.hasCapacity(chat))) throw new StudioAgentError("studio_waiting_for_capacity", "No compatible Mycellios route is available.", 503);
    const usage = apiAccessEnabled ? (await apiAccess.beginUsage(request.ownerId, null, chat)) : null;
    let handle: Awaited<ReturnType<MeshService["submit"]>>;
    try {
      handle = (await service.submit(chat, request.sessionId, `studio-${randomUUID()}`));
    } catch (error) {
      if (usage) (await apiAccess.failUsage(usage.id, "submission_failed"));
      throw error;
    }
    if (usage) (await apiAccess.attachJob(usage.id, handle.jobId, handle.sessionId));
    const conversationId = (await store.startInferenceConversation(handle.sessionId, request.model, request.messages));
    let completed: Extract<JobStreamEvent, { type: "completed" }> | null = null;
    let routeClass: "replica" | "pipeline" = "replica";
    try {
      for await (const event of handle.events) {
        if (event.type === "accepted") routeClass = event.route.routeClass;
        if (event.type === "token") request.onToken?.(event.token.text);
        if (event.type === "failed") throw new StudioAgentError(event.code, event.message, 502);
        if (event.type === "completed") completed = (await attachExecutionReceipt(event, request.model, routeClass));
      }
      if (!completed) throw new StudioAgentError("studio_inference_missing_result", "Inference ended without a result.", 502);
    } catch (error) {
      if (usage) (await apiAccess.failUsage(usage.id, error instanceof StudioAgentError ? error.code : "studio_inference_failed"));
      (await store.appendInferenceMessage({
        conversationId,
        jobId: handle.jobId,
        role: "assistant",
        content: "",
        status: "failed",
        metadata: { failure_code: error instanceof StudioAgentError ? error.code : "studio_inference_failed" },
      }));
      throw error;
    }
    if (usage) {
      (await apiAccess.completeUsage(usage.id, completed.result.metrics.inputTokens, completed.result.metrics.outputTokens));
      if (completed.result.networkTrace) (await settleCompletedInference({
        userId: request.ownerId,
        jobId: handle.jobId,
        modelId: request.model,
        routeClass,
        inputTokens: completed.result.metrics.inputTokens,
        outputTokens: completed.result.metrics.outputTokens,
        networkTrace: completed.result.networkTrace,
        recovery: completed.result.recovery ?? { mode: "none", attempts: 1, replayedTokenEvents: 0 },
        executionReceiptId: completed.result.executionReceiptId!,
      }));
    }
    (await store.appendInferenceMessage({
      conversationId,
      jobId: handle.jobId,
      role: "assistant",
      content: completed.result.text,
      status: "completed",
      inputTokens: completed.result.metrics.inputTokens,
      outputTokens: completed.result.metrics.outputTokens,
      routeClass,
      latencyMs: completed.result.metrics.activeMs,
      metadata: { execution_receipt_id: completed.result.executionReceiptId ?? null },
    }));
    void persistence?.flush();
    return { text: completed.result.text, inputTokens: completed.result.metrics.inputTokens, outputTokens: completed.result.metrics.outputTokens, receiptId: completed.result.executionReceiptId ?? null };
  });
  const studioRuntime = new StudioAgentRuntime(database, studioAgents, studioContext, studioInference);
  const supportAssistantRateLimits = new Map<string, SupportAssistantRateState>();
  const supportAssistantClientRateLimits = new Map<string, SupportAssistantRateState>();
  const supportAssistantGlobalRateLimits = new Map<string, SupportAssistantRateState>();
  const publicCatalogRateLimits = new Map<string, PublicCatalogRateState>();
  const studioPublicRateLimits = new Map<string, PublicCatalogRateState>();
  let activeSupportAssistantRequests = 0;
  let activePublicCatalogRequests = 0;
  const activationManager = options.activationManager ?? options.activationManagerFactory?.({
    store,
    hub,
    scheduler,
    deploymentController,
  });
  if (handoff.leaderAtStartup) await activationManager?.initialize();
  const benchmarkWorkspace = runtimeMetadata.root;
  const benchmarkStorageRoot =
    options.benchmarkStorageRoot?.trim()
    || process.env.MYCELLIOS_BENCHMARK_ROOT?.trim()
    || resolve(runtimeMetadata.root, "benchmarks");
  const benchmarkHistoryDirectory = resolve(benchmarkStorageRoot, "history");
  for (const run of loadBenchmarkRuns(benchmarkWorkspace, benchmarkHistoryDirectory)) {
    (await store.queueBenchmarkRun(run));
  }
  void persistence?.flush();
  type PersistedBenchmark = Awaited<ReturnType<typeof runAndPersistCoordinatorSuite>>;
  interface QueuedAutomaticBenchmark {
    model: CoordinatorBenchmarkModel;
    activation: BenchmarkActivation;
  }
  let benchmarkRunInFlight: Promise<PersistedBenchmark> | null = null;
  const automaticBenchmarkPriority = new AutomaticBenchmarkPriority();
  let benchmarkDeferralTimer: NodeJS.Timeout | null = null;
  const automaticBenchmarkQueue: QueuedAutomaticBenchmark[] = [];
  const queuedAutomaticBenchmarkActivations = new Set<string>();
  const benchmarkActivationTracker = new StableBenchmarkActivationTracker(3, 12_000);
  const automaticBenchmarkRetryAttempts = new Map<string, number>();
  const automaticBenchmarkRetryTimers = new Set<NodeJS.Timeout>();
  const benchmarkTargetForModel = async (modelId: string): Promise<CoordinatorBenchmarkModel> => {
    const requested = (await store.getRequestedModel(modelId));
    const connectedWorkerIds = hub.connectedWorkerIds();
    return coordinatorBenchmarkModelIdentity(
      {
        id: modelId,
        source: requested?.source ?? modelId,
        revision: requested?.revision ?? null,
      },
      (await store.listWorkers()),
      connectedWorkerIds,
    );
  };
  const benchmarkableActiveModelIds = async (): Promise<string[]> => {
    const connectedWorkerIds = hub.connectedWorkerIds();
    const realDeploymentModels = new Set(
      (await store.listWorkers())
        .filter((worker) => connectedWorkerIds.has(worker.id))
        .flatMap((worker) => worker.capabilities.deployments)
        .filter((deployment) => deployment.adapter === "mycellios-pipeline")
        .map((deployment) => deployment.model),
    );
    return (await scheduler
      .listAvailableModels({ connectedWorkerIds }))
      .map((model) => model.id)
      .filter((modelId) => realDeploymentModels.has(modelId));
  };
  const currentBenchmarkActivations = async (): Promise<BenchmarkActivation[]> =>
    coordinatorBenchmarkActivations(
      new Set((await benchmarkableActiveModelIds())),
      (await store.listWorkers()),
      hub.connectedWorkerIds(),
      coordinatorBuildIdentity,
    );
  const startCoordinatorBenchmark = (
    model: CoordinatorBenchmarkModel,
    trigger: "automatic-model-start" | "manual",
    metadata: {
      label?: string;
      activation?: BenchmarkActivation;
    } = {},
  ): Promise<PersistedBenchmark> => runAndPersistCoordinatorSuite({
    cwd: benchmarkWorkspace,
    ...(benchmarkHistoryDirectory ? { historyDirectory: benchmarkHistoryDirectory } : {}),
    coordinatorUrl: `http://127.0.0.1:${config.port}`,
    model,
    inventory: async (routedWorkerIds) => buildCoordinatorBenchmarkInventory(
      model.id,
      (await store.listWorkers()),
      hub.connectedWorkerIds(),
      routedWorkerIds,
    ),
    telemetrySnapshot: async () => buildCoordinatorBenchmarkTelemetrySnapshot(
      (await store.listWorkers()),
      hub.connectedWorkerIds(),
    ),
    resolveWorkerId: async (jobId) => (await store.getJob(jobId))?.workerId ?? null,
    ...(config.networkToken ? { networkToken: config.networkToken } : {}),
    buildIdentity: coordinatorBuildIdentity,
    ...(metadata.label ? { label: metadata.label } : {}),
    version: runtimeVersion,
    ...(metadata.activation ? { activation: metadata.activation } : {}),
    ...(metadata.activation
      ? {
          validateActivation: async (
            activation: BenchmarkActivation,
            routedWorkerIds: ReadonlySet<string>,
          ) => {
            const current = (await currentBenchmarkActivations()).find(
              (candidate) => candidate.activationId === activation.activationId,
            );
            if (!current) {
              throw new Error(
                `benchmark_activation_drifted:${activation.activationId}`,
              );
            }
            const currentParticipantIds = new Set(
              current.participants.map((participant) => participant.workerId),
            );
            for (const workerId of routedWorkerIds) {
              if (!currentParticipantIds.has(workerId)) {
                throw new Error(
                  `benchmark_routed_worker_drifted:${workerId}:${activation.activationId}`,
                );
              }
            }
          },
        }
      : {}),
    trigger,
    ...(trigger === "automatic-model-start" ? { fetchImpl: automaticBenchmarkPriority.fetch } : {}),
  }).then(async (result) => {
    (await store.queueBenchmarkRun(result.run));
    void persistence?.flush();
    return result;
  });
  const drainAutomaticBenchmarkQueue = (): void => {
    if (benchmarkRunInFlight) return;
    const next = automaticBenchmarkQueue[0];
    if (next && automaticBenchmarkPriority.deferred(next.model.id)) {
      if (benchmarkDeferralTimer) return;
      const timer = setTimeout(() => {
        benchmarkDeferralTimer = null;
        automaticBenchmarkRetryTimers.delete(timer);
        drainAutomaticBenchmarkQueue();
      }, 5_000);
      automaticBenchmarkRetryTimers.add(timer);
      benchmarkDeferralTimer = timer;
      return;
    }
    const queued = automaticBenchmarkQueue.shift();
    if (!queued) return;
    const { model, activation } = queued;
    benchmarkRunInFlight = startCoordinatorBenchmark(
      model,
      "automatic-model-start",
      { activation },
    );
    void benchmarkRunInFlight
      .then(({ run }) => {
        app.log.info(
          { modelId: model.id, benchmarkRunId: run.runId, status: run.status },
          "automatic model-start benchmark saved",
        );
        if (run.status === "failed") {
          scheduleAutomaticBenchmarkRetry(queued);
        } else {
          automaticBenchmarkRetryAttempts.delete(activation.activationId);
        }
      })
      .catch((error: unknown) => {
        app.log.error(
          { modelId: model.id, error: error instanceof Error ? error.message : String(error) },
          "automatic model-start benchmark could not be saved",
        );
        scheduleAutomaticBenchmarkRetry(queued);
      })
      .finally(() => {
        queuedAutomaticBenchmarkActivations.delete(activation.activationId);
        benchmarkRunInFlight = null;
        drainAutomaticBenchmarkQueue();
      });
  };
  const queueAutomaticBenchmark = async (activation: BenchmarkActivation): Promise<void> => {
    if (queuedAutomaticBenchmarkActivations.has(activation.activationId)) return;
    const model = (await benchmarkTargetForModel(activation.modelId));
    if (model.digest !== activation.modelDigest) {
      app.log.warn(
        {
          modelId: activation.modelId,
          activationId: activation.activationId,
          observedDigest: model.digest,
          activationDigest: activation.modelDigest,
        },
        "automatic benchmark skipped because model identity changed before queueing",
      );
      return;
    }
    queuedAutomaticBenchmarkActivations.add(activation.activationId);
    automaticBenchmarkPriority.deferAfterActivation(model.id);
    automaticBenchmarkQueue.push({ model, activation });
    drainAutomaticBenchmarkQueue();
  };
  function scheduleAutomaticBenchmarkRetry(queued: QueuedAutomaticBenchmark): void {
    const attempts = automaticBenchmarkRetryAttempts.get(
      queued.activation.activationId,
    ) ?? 0;
    if (attempts >= 2) return;
    automaticBenchmarkRetryAttempts.set(queued.activation.activationId, attempts + 1);
    const delayMs = attempts === 0 ? 30_000 : 120_000;
    const timer = setTimeout(() => background.run("server:1867", async () => {
      automaticBenchmarkRetryTimers.delete(timer);
      const current = (await currentBenchmarkActivations()).find(
        (activation) => activation.activationId === queued.activation.activationId,
      );
      if (current) (await queueAutomaticBenchmark(current));
    }, "setTimeout"), delayMs);
    timer.unref();
    automaticBenchmarkRetryTimers.add(timer);
  }
  const automaticRepairState = new Map<string, { attempts: number; nextAttemptAt: number }>();
  const automaticRepairInFlight = new Set<string>();
  const inferenceRouteFailures = new Map<string, { count: number; lastAt: number }>();
  const automaticActivationRetryDelaysMs = (
    options.automaticActivationRetryDelaysMs
    ?? DEFAULT_AUTOMATIC_ACTIVATION_RETRY_DELAYS_MS
  ).map((delay) => Math.max(0, Math.round(delay)));
  const automaticActivationRetryState = new Map<string, AutomaticActivationRetryState>(
    (await deploymentController.listStates())
      .filter((state) => state.nextRetryAt !== null && state.lastError !== null)
      .map((state) => [
        state.modelId,
        {
          retryCount: Math.max(0, state.retryCount - 1),
          nextAttemptAt: state.nextRetryAt!,
          lastError: state.lastError!,
          updatedAt: state.updatedAt,
          launching: false,
        },
      ]),
  );
  const automaticActivationRetryProgressForModel = (
    modelId: string,
  ): readonly ModelActivationProgressEvent[] => {
    const retry = automaticActivationRetryState.get(modelId);
    if (!retry) return [];
    const incident = classifyActivationIncident({
      message: retry.lastError,
      retryCount: retry.retryCount,
      retryLaunching: retry.launching,
      nextRetryAt: retry.nextAttemptAt,
      maximumAttempts: automaticActivationRetryDelaysMs.length,
    });
    const retryNumber = retry.launching ? retry.retryCount : retry.retryCount + 1;
    const secondsRemaining = Math.max(0, Math.ceil((retry.nextAttemptAt - Date.now()) / 1_000));
    const waitMessage = secondsRemaining > 0
      ? `${automaticRetryLabel(retryNumber, automaticActivationRetryDelaysMs)} starts in ${secondsRemaining}s.`
      : `${automaticRetryLabel(retryNumber, automaticActivationRetryDelaysMs)} is ready and waiting for healthy capacity and a free activation slot.`;
    return [{
      phase: retry.launching ? "retrying" : "retry_wait",
      message: retry.launching
        ? `${automaticRetryLabel(retryNumber, automaticActivationRetryDelaysMs)} is starting.`
        : `${incident.title}. ${waitMessage}`,
      at: new Date(retry.updatedAt).toISOString(),
      state: "running",
      details: [retry.lastError],
    }];
  };
  const activationProgressForModel = async (
    modelId: string,
  ): Promise<readonly ModelActivationProgressEvent[]> => {
    const managerProgress = (await activationManager?.activationProgressForModel?.(modelId)) ?? [];
    const retryProgress = automaticActivationRetryProgressForModel(modelId);
    if (retryProgress.length === 0) return managerProgress;
    return [...managerProgress, ...retryProgress]
      .map((event, index) => ({ event, index, at: Date.parse(event.at) }))
      .sort((left, right) => {
        const leftAt = Number.isFinite(left.at) ? left.at : Number.MAX_SAFE_INTEGER;
        const rightAt = Number.isFinite(right.at) ? right.at : Number.MAX_SAFE_INTEGER;
        return leftAt - rightAt || left.index - right.index;
      })
      .map(({ event }) => event);
  };
  const activationStatusMessageForModel = (modelId: string): string | null => {
    const retry = automaticActivationRetryState.get(modelId);
    if (!retry) return activationManager?.waitingMessageForModel?.(modelId) ?? null;
    const incident = classifyActivationIncident({
      message: retry.lastError,
      retryCount: retry.retryCount,
      retryLaunching: retry.launching,
      nextRetryAt: retry.nextAttemptAt,
      maximumAttempts: automaticActivationRetryDelaysMs.length,
    });
    const retryNumber = retry.launching ? retry.retryCount : retry.retryCount + 1;
    if (retry.launching) {
      return `${automaticRetryLabel(retryNumber, automaticActivationRetryDelaysMs)} is starting.`;
    }
    const secondsRemaining = Math.max(0, Math.ceil((retry.nextAttemptAt - Date.now()) / 1_000));
    return secondsRemaining > 0
      ? `${incident.title}. ${automaticRetryLabel(retryNumber, automaticActivationRetryDelaysMs)} starts in ${secondsRemaining}s.`
      : `${automaticRetryLabel(retryNumber, automaticActivationRetryDelaysMs)} is ready and waiting for healthy capacity and a free activation slot.`;
  };
  const activationIncidentForModel = async (
    modelId: string,
  ): Promise<ActivationIncident | null> => {
    const retry = automaticActivationRetryState.get(modelId);
    const stored = (await store.getRequestedModel(modelId));
    const message = retry?.lastError ?? stored?.activationError;
    if (!message) return null;
    return classifyActivationIncident({
      message,
      ...(retry
        ? {
            retryCount: retry.retryCount,
            retryLaunching: retry.launching,
          }
        : {}),
      nextRetryAt: retry?.nextAttemptAt ?? null,
      maximumAttempts: automaticActivationRetryDelaysMs.length,
    });
  };
  const handleRequestedModelActivationFailure = async (
    error: unknown,
    operation: DeploymentOperation,
  ): Promise<void> => {
    const { modelId } = operation;
    const message = error instanceof Error ? error.message : String(error);
    const transient = automaticActivationFailureIsTransient(message);
    const retriesStarted = automaticActivationRetryState.get(modelId)?.retryCount ?? 0;
    const now = Date.now();
    const nextRetry = transient
      ? nextAutomaticActivationRetry(retriesStarted, message, now, automaticActivationRetryDelaysMs)
      : null;
    const exhausted = transient && !nextRetry;
    const recorded = await deploymentController.recordActivationFailure(
      operation.id,
      exhausted ? "activation_retries_exhausted" : transient ? "transient_activation_failure" : "activation_failed",
      exhausted ? formatExhaustedActivationFailure(retriesStarted, runtimeVersion, message) : message,
      nextRetry?.nextAttemptAt ?? null,
      now,
    );
    if (!recorded) return;
    if (nextRetry) automaticActivationRetryState.set(modelId, nextRetry);
    else automaticActivationRetryState.delete(modelId);
  };
  let claimingRequestedActivation = false;
  const launchRequestedModel = async (model: StoredRequestedModel): Promise<boolean> => {
    if (!handoff.singletonActive() || !activationManager || claimingRequestedActivation || activationManager.isManaging(model.id) || activationManager.isBusy()) {
      return false;
    }
    claimingRequestedActivation = true;
    try {
      if (activationManager.readyToClaim && !(await activationManager.readyToClaim(model))) return false;
      (await deploymentController.ensureModel(model));
      (await deploymentController.setDesiredState(
        model.id,
        model.autoActivate ? "active" : "inactive",
      ));
      const state = (await deploymentController.getState(model.id));
      const operation = (await deploymentController.claimOperation(
        model.id,
        state?.observedState === "active" || state?.observedState === "degraded"
          ? "repair"
          : "activate",
        { leaseMs: 90_000 },
      ));
      if (!operation) return false;
      try {
        void activationManager.activate(model)
          .then(async () => {
            if ((await deploymentController.getState(model.id))?.observedState === "active") {
              automaticActivationRetryState.delete(model.id);
            }
          })
          .catch((error: unknown) => background.run("requested-models:activation-failure",
            () => handleRequestedModelActivationFailure(error, operation)));
        return true;
      } catch (error) {
        await handleRequestedModelActivationFailure(error, operation);
        return true;
      }
    } finally { claimingRequestedActivation = false; }
  };
  const reconcileAutomaticGpuRepair = (
    model: StoredRequestedModel,
    activeModelIds: ReadonlySet<string>,
    workers: readonly StoredWorker[],
    connectedWorkerIds: ReadonlySet<string>,
  ) => {
    if (!activationManager || !model.autoActivate || !activeModelIds.has(model.id)) return;
    const degraded = modelHasGpuFallback(model.id, workers, connectedWorkerIds);
    if (!degraded) {
      automaticRepairState.delete(model.id);
      return;
    }
    if (
      automaticRepairInFlight.has(model.id)
      || !activationManager.isManaging(model.id)
      || !verifiedGpuCapacityCanRepairModel(model, workers, connectedWorkerIds)
    ) return;
    const now = Date.now();
    const previous = automaticRepairState.get(model.id) ?? { attempts: 0, nextAttemptAt: 0 };
    if (now < previous.nextAttemptAt) return;
    const repairDelays = [30_000, 120_000, 300_000] as const;
    const delay = repairDelays[Math.min(previous.attempts, repairDelays.length - 1)]!;
    automaticRepairState.set(model.id, {
      attempts: previous.attempts + 1,
      nextAttemptAt: now + delay,
    });
    automaticRepairInFlight.add(model.id);
    void (async () => {
      // Keep the CPU fallback online until verified GPU capacity is ready, then
      // recycle the managed topology. The normal activation path runs a fresh
      // health check and real inference canary before publishing it again.
      const stopped = await activationManager.deactivate(model.id);
      if (!stopped) return;
      (await deploymentController.releaseRoutesForModel(model.id));
      (await deploymentController.adoptObservedState(model.id, "degraded"));
      const latest = (await store.getRequestedModel(model.id));
      if (!latest?.autoActivate) return;
      (await store.setRequestedModelActivation(model.id, true));
      (await launchRequestedModel((await store.getRequestedModel(model.id))!));
    })().catch((error: unknown) => {
      app.log.warn({ modelId: model.id, error }, "automatic GPU repair could not be started");
    }).finally(() => {
      automaticRepairInFlight.delete(model.id);
    });
  };
  const startInferenceRouteRepair = async (modelId: string, reason: string): Promise<void> => {
    const requested = (await store.getRequestedModel(modelId));
    if (
      !handoff.singletonActive() || !activationManager ||
      !requested?.autoActivate ||
      automaticRepairInFlight.has(modelId) ||
      !activationManager.isManaging(modelId)
    ) return;
    automaticRepairInFlight.add(modelId);
    void (async () => {
      app.log.warn({ modelId, reason }, "rebuilding an unresponsive distributed model route");
      const stopped = await activationManager.deactivate(modelId);
      if (!stopped) return;
      (await deploymentController.releaseRoutesForModel(modelId));
      (await deploymentController.adoptObservedState(modelId, "degraded"));
      const latest = (await store.getRequestedModel(modelId));
      if (!latest?.autoActivate) return;
      (await store.setRequestedModelActivation(modelId, true));
      (await launchRequestedModel((await store.getRequestedModel(modelId))!));
    })().catch((error: unknown) => {
      app.log.warn(
        { modelId, reason, error: error instanceof Error ? error.message : String(error) },
        "automatic inference route repair could not be started",
      );
    }).finally(() => {
      automaticRepairInFlight.delete(modelId);
    });
  };
  const modelsDependingOnExecutor = async (workerId: string, disconnectedNodeId?: string): Promise<string[]> => {
    const nodeId = (await store.getWorker(workerId))?.capabilities.distributedExecutor?.nodeId ?? disconnectedNodeId;
    if (!nodeId) return [];
    return [...new Set(
      (await store.listWorkers())
        .filter((worker) => worker.identityKind === "cell")
        .flatMap((worker) => worker.capabilities.deployments)
        .filter((deployment) => deployment.execution?.stages?.some(
          (stage) => stage.nodeId === nodeId,
        ))
        .map((deployment) => deployment.model),
    )];
  };
  const inferenceRouteRecovery = new InferenceRouteRecovery(hub, activationManager,
    modelsDependingOnExecutor, startInferenceRouteRepair);
  const refreshingProfiles = new Set<string>();
  const refreshCapacity = async (request: StoredRequestedModel) => {
    const { id, source, revision, contextTokens, minimumNodes } = request;
    refreshingProfiles.add(id);
    try {
      let profile;
      try {
        profile = await (options.modelCapacityInspector ?? inspectHubModelCapacity)({
          source, revision, contextTokens, minimumNodes,
        });
      } catch (error) {
        await store.refreshRequestedModelProfile(request, null, error instanceof Error ? error.message : String(error));
        return;
      }
      await store.refreshRequestedModelProfile(request, { ...profile }, null);
    } finally {
      refreshingProfiles.delete(id);
    }
  };
  const reconcileRequestedModels = coalesceAsync(async () => {
    if (!handoff.singletonActive()) return; // Followers' local views would overwrite the leader's model state.
    const workers = (await store.listWorkers());
    const connectedWorkerIds = hub.connectedWorkerIds();
    const now = Date.now();
    const activeModelIds = new Set(
      (await scheduler
        .listAvailableModels({ connectedWorkerIds }))
        .map((model) => model.id),
    );
    const benchmarkableRoutes = new Set((await benchmarkableActiveModelIds()));
    const benchmarkableModelIds = new Set(
      [...activeModelIds].filter((modelId) => benchmarkableRoutes.has(modelId)),
    );
    const activations = coordinatorBenchmarkActivations(
      benchmarkableModelIds,
      workers,
      connectedWorkerIds,
    );
    for (const activation of benchmarkActivationTracker.observe(activations, now)) {
      (await queueAutomaticBenchmark(activation));
    }
    let requests = (await store.listRequestedModels());
    for (const request of requests) {
      (await deploymentController.ensureModel(request, now));
      (await deploymentController.setDesiredState(
        request.id,
        request.autoActivate ? "active" : "inactive",
        now,
      ));
      const operation = (await deploymentController.activeOperationForModel(request.id));
      if (operation && activationManager?.isManaging(request.id)) {
        (await deploymentController.renewOperation(operation.id, 90_000, now));
      }
    }
    for (const request of requests) {
      const runtimeChangedFailure = request.activationError
        ? activationFailureMessageAfterRuntimeChange(
            request.activationError,
            runtimeVersion,
          )
        : null;
      if (
        request.autoActivate
        && request.activationError
        && (
          automaticActivationFailureIsTransient(request.activationError)
          || runtimeChangedFailure !== null
        )
      ) {
        if (runtimeChangedFailure !== null) {
          (await deploymentController.rearmAfterRuntimeChange(
            request.id,
            runtimeChangedFailure,
            now,
          ));
          const retry = nextAutomaticActivationRetry(
            0,
            runtimeChangedFailure,
            now,
            automaticActivationRetryDelaysMs,
          );
          if (retry) automaticActivationRetryState.set(request.id, retry);
        } else if (!automaticActivationRetryState.has(request.id)) {
          const retry = nextAutomaticActivationRetry(
            0,
            request.activationError,
            now,
            automaticActivationRetryDelaysMs,
          );
          if (retry) automaticActivationRetryState.set(request.id, retry);
        }
        (await store.clearRequestedModelActivationError(request.id));
      }
    }
    requests = (await store.listRequestedModels()).map(request => {
      const expected = options.modelCapacityKey?.(request.source) ?? null;
      if ((request.profile?.nativeCapacityKey ?? null) === expected) return request;
      // A new authority or sequence budget invalidates cached capacity.
      // Never block heartbeats/lease renewals on a remote manifest download.
      if (!refreshingProfiles.has(request.id) && (!request.profileError || now - request.updatedAt >= 60_000)) {
        refreshingProfiles.add(request.id);
        background.run("requested-models:capacity", () => refreshCapacity(request));
      }
      return { ...request, profile: null };
    });
    const views = (await requestedModelCapacityViews({
      requests,
      workers,
      connectedWorkerIds,
      activeModelIds,
      ...(activationManager
        ? { executionNodesForModel: (modelId: string) => activationManager.capacityNodesForModel(modelId) }
        : {}),
      ...(activationManager
        ? {
            activationProgressForModel,
            activationStatusMessageForModel,
          }
        : {}),
      activationIncidentForModel,
      activationAvailable: activationManager !== undefined,
    }));
    for (const view of views) {
      const stored = requests.find((request) => request.id === view.id)!;
      if (view.status === "active") {
        automaticActivationRetryState.delete(view.id);
        if (stored.activationError) (await store.clearRequestedModelActivationError(view.id));
        const operation = (await deploymentController.activeOperationForModel(view.id));
        if (operation) {
          (await deploymentController.completeOperation(
            operation.id,
            "active",
            { publication: "scheduler-observed-active" },
            now,
          ));
        } else {
          (await deploymentController.adoptObservedState(view.id, "active", now));
        }
        (await deploymentController.renewCommittedRoutesForModel(view.id, 90_000, now));
      } else if (
        view.status === "waiting_capacity"
        && !(await deploymentController.activeOperationForModel(view.id))
      ) {
        (await deploymentController.markWaitingCapacity(view.id, view.message, now));
      }
      if (shouldQueueAutomaticActivation(view)) {
        const retry = automaticActivationRetryState.get(view.id);
        if (retry) {
          if (
            retry.launching
            || Date.now() < retry.nextAttemptAt
            || !activationManager
            || activationManager.isManaging(view.id)
            || activationManager.isBusy()
          ) {
            continue;
          }
          const launchingRetry: AutomaticActivationRetryState = {
            ...retry,
            retryCount: retry.retryCount + 1,
            nextAttemptAt: Date.now(),
            updatedAt: Date.now(),
            launching: true,
          };
          automaticActivationRetryState.set(view.id, launchingRetry);
          (await store.setRequestedModelActivation(view.id, true));
          if (!(await launchRequestedModel((await store.getRequestedModel(view.id))!))) {
            automaticActivationRetryState.set(view.id, retry);
            (await store.setRequestedModelActivation(view.id, false));
          }
          continue;
        }
        (await store.setRequestedModelActivation(view.id, true));
        (await launchRequestedModel((await store.getRequestedModel(view.id))!));
      } else if (
        view.status === "activating" &&
        stored.activationRequestedAt !== null &&
        activationManager &&
        !activationManager.isManaging(view.id) &&
        !activationManager.isBusy()
      ) {
        (await launchRequestedModel(stored));
      } else if (
        stored.activationRequestedAt !== null &&
        (view.status === "waiting_capacity" || view.status === "incompatible" || view.status === "failed")
      ) {
        (await store.setRequestedModelActivation(view.id, false));
      }
    }
    for (const model of requests) {
      reconcileAutomaticGpuRepair(model, activeModelIds, workers, connectedWorkerIds);
    }
  });
  hub.on("envelope", (envelope) => {
    if (envelope.type === "contribution.ack") {
      const acknowledgement = contributionAckEnvelopeSchema.parse(envelope);
      fleetContribution.acknowledge(
        acknowledgement.workerId,
        acknowledgement.payload,
      );
    }
    if (envelope.type === "worker.heartbeat") queueMicrotask(() => background.run("requested-models:reconcile", reconcileRequestedModels));
  });
  hub.on("disconnect", (workerId, details) => background.run("server:2332", async () => {
    for (const modelId of (await modelsDependingOnExecutor(workerId, details?.nodeId))) {
      inferenceRouteRecovery.requestRepair(modelId, `pipeline_stage_disconnected:${workerId}`);
    }
    queueMicrotask(() => background.run("requested-models:reconcile", reconcileRequestedModels));
  }, "hub.on"));
  service.on("healthy", ({ model }) => background.run("server:2338", async () => {
    inferenceRouteFailures.delete(model);
    (await studioAgents.activateCompatibleWaiting(model));
  }, "service.on"));
  service.on("degraded", ({ model, code, jobId, workerId }) => background.run("server:2342", async () => {
    const now = Date.now();
    const previous = inferenceRouteFailures.get(model);
    const count = previous && now - previous.lastAt <= 5 * 60_000
      ? previous.count + 1
      : 1;
    inferenceRouteFailures.set(model, { count, lastAt: now });
    app.log.warn(
      { modelId: model, code, jobId, workerId, consecutiveFailures: count },
      "distributed inference route degraded before its first token",
    );
    const routeWorker = workerId ? (await store.getWorker(workerId)) : null;
    const definitelyBrokenCellRoute =
      code === "adapter_error" && routeWorker?.identityKind === "cell";
    if (definitelyBrokenCellRoute || count >= 2) {
      inferenceRouteFailures.delete(model);
      inferenceRouteRecovery.requestRepair(model, `${code}:${jobId}`);
    }
  }, "service.on"));
  const staleTimer = setInterval(() => background.run("server:2361", async () => {
    (await store.markStaleWorkers());
    (await hub.closeStaleConnections());
    mobileHub.expireDisconnectedWorkers();
    if (handoff.leadership.isLeader) (await activationManager?.refresh());
    if (options.engineRuntimeProfileReconciliation === true) {
      const activePlans = (await activeEngineRuntimeActivationPlans(
        (await store.listEngineRuntimeActivationPlans()),
        deploymentController,
      ));
      (await hub.reconcileEngineRuntimeProfileChallenges(activePlans.map((plan) => ({
        workerId: plan.workerId,
        request: plan.request,
      }))));
    }
    (await reconcileRequestedModels());
  }, "setInterval"), 5_000);
  staleTimer.unref();
  const captureNetworkTelemetry = async (now = Date.now()) => {
    (await reconcileRequestedModels());
    const snapshot = (await publicSnapshot(store, scheduler, hub, mobileHub, activationManager, {
      activationProgressForModel,
      activationStatusMessageForModel,
      activationIncidentForModel,
    }, runtimeVersion, coordinatorBuildIdentity));
    const capturedAt = Math.floor(now / NETWORK_TELEMETRY_INTERVAL_MS)
      * NETWORK_TELEMETRY_INTERVAL_MS;
    (await store.recordNetworkTelemetrySample(networkTelemetrySample(
      snapshot,
      capturedAt,
      (await store.countFailedJobs()),
    )));
    (await siteAnalytics.recordPresence([...hub.connectedWorkerIds()].map((id) => ({ id, country: hub.workerCountry(id) })))); // history is kept without limit
    return snapshot;
  };
  if (handoff.singletonActive()) (await captureNetworkTelemetry());
  const networkTelemetryTimer = setInterval(
    () => background.run("server:2396", async () => { if (handoff.singletonActive()) (await captureNetworkTelemetry()); }, "setInterval"),
    NETWORK_TELEMETRY_INTERVAL_MS,
  );
  networkTelemetryTimer.unref();
  const stopReferenceSync = startReferenceSync({
    databasePath: config.databasePath,
    active: () => handoff.singletonActive(),
    run: task => background.run("artificial-analysis", task),
    warn: () => app.log.warn("Artificial Analysis reference sync failed"),
  });
  const receiptTimer = managedGateway && setInterval(() => background.run("managed-receipts", async () => {
    await managedGateway.textGateway.recoverPendingText(() => handoff.singletonActive());
  }, "setInterval"), 30_000);
  receiptTimer?.unref();
  handoff.attach({ background, creditWallet, service, hub, mobileHub, persistence, apiAccess, takeover: async () => {
    (await deploymentController.initialize()); await activationManager?.initialize();
    if (handoff.singletonActive()) { (await captureNetworkTelemetry()); (await reconcileRequestedModels()); }
  } });

  app.get("/health", async () => {
    const workers = (await store.listWorkers());
    const mobileWorkers = mobileHub.listWorkers();
    return {
      status: "ok",
      version: runtimeVersion,
      revision: runtimeRevision,
      buildIdentity: coordinatorBuildIdentity,
      workers: {
        registered: workers.length + mobileWorkers.length,
        connected: hub.connectedWorkerIds().size + mobileHub.connectedCount(),
        online:
          workers.filter((worker) => worker.status === "online").length +
          mobileHub.onlineCount(),
        mobile: mobileWorkers.length,
      },
      mobilePwa: mobileAssetsPath ? "/browser/" : null,
      landing: config.landingAssetsPath ? "/" : null,
      nodeUpdates: nodeUpdatesPath ? "/updates/node/" : null,
      downloads: releaseDownloadsPath ? "/downloads/" : null,
      features: {
        distributedActivation: activationManager !== undefined,
        apiAccess: apiAccessEnabled,
      },
      coordinator: handoff.summary(),
      persistence: (await persistence?.status()) ?? {
        configured: false,
        connected: false,
        required: false,
        pendingChanges: (await database.pendingRemoteChangeCount()),
        pendingArtifacts: (await database.pendingArtifactBackupCount()),
        lastSuccessfulSyncAt: null,
        lastError: null,
      },
    };
  });

  registerAndroidAssetLinks(app);

  app.get("/public/v1/auth-config", async () => ({
    enabled: Boolean(config.supabaseUrl && config.supabaseAnonKey),
    apiAccessEnabled,
    publicApiBaseUrl: config.publicApiBaseUrl ?? "/v1",
    starterTokens: apiAccess.limits.starterTokens,
    limits: {
      requestsPerMinute: apiAccess.limits.requestsPerMinute,
      maxConcurrent: apiAccess.limits.maxConcurrent,
      maxActiveKeys: apiAccess.limits.maxActiveKeys,
    },
    ...(config.supabaseUrl && config.supabaseAnonKey
      ? { url: config.publicSupabaseUrl ?? config.supabaseUrl, anonKey: config.supabaseAnonKey, turnstileSiteKey: config.turnstileSiteKey, emailCodeEnabled: config.emailCodeAuthEnabled === true && Boolean(config.turnstileSiteKey) }
      : {}),
  }));

  app.get("/v1/auth/me", async (request, reply) => {
    const token = parseBearerToken(request.headers.authorization);
    if (!token || !supabaseAuth) {
      return reply.code(401).send({ error: { code: "authentication_required" } });
    }
    const user = await supabaseAuth.authenticate(token);
    if (!user) return reply.code(401).send({ error: { code: "invalid_access_token" } });
    const account = (await apiAccess.getOrCreateAccount(user.id));
    return { user, account: apiAccountJson(account, apiAccess.limits) };
  });

  app.get("/v1/account", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind === "system") {
      return reply.code(403).send({
        error: {
          code: "account_identity_required",
          message: "Use an account session or account API key to inspect a balance.",
        },
      });
    }
    return { object: "account", ...apiAccountJson(
      (await apiAccess.getOrCreateAccount(principal.userId)),
      apiAccess.limits,
    ) };
  });

  const studioOwner = (request: FastifyRequest, reply: FastifyReply): string | null => {
    const principal = principalFor(request);
    if (principal.kind !== "user") {
      void reply.code(403).send({ error: {
        code: "account_session_required",
        message: "Studio agents can only be managed from a signed-in account session.",
      } });
      return null;
    }
    return principal.userId;
  };
  const studioError = (reply: FastifyReply, error: unknown) => {
    if (error instanceof StudioAgentError) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    }
    throw error;
  };

  app.get("/v1/studio/agents", async (request, reply) => {
    const ownerId = studioOwner(request, reply);
    if (!ownerId) return;
    return { object: "list", data: (await studioAgents.list(ownerId)) };
  });

  app.post("/v1/studio/agents", async (request, reply) => {
    const ownerId = studioOwner(request, reply);
    if (!ownerId) return;
    const input = studioAgentCreateSchema.parse(request.body);
    try {
      return reply.code(201).send((await studioAgents.create({ ownerId, ...input })));
    } catch (error) { return (await studioError(reply, error)); }
  });

  app.get("/v1/studio/agents/:agentId", async (request, reply) => {
    const ownerId = studioOwner(request, reply);
    if (!ownerId) return;
    const { agentId } = request.params as { agentId: string };
    const agent = (await studioAgents.get(agentId, ownerId));
    if (!agent) return reply.code(404).send({ error: { code: "studio_agent_not_found" } });
    return { agent, revisions: (await studioAgents.revisions(agentId, ownerId)), deployments: (await studioAgents.deployments(agentId, ownerId)) };
  });

  app.patch("/v1/studio/agents/:agentId/draft", async (request, reply) => {
    const ownerId = studioOwner(request, reply);
    if (!ownerId) return;
    const { agentId } = request.params as { agentId: string };
    const input = studioAgentUpdateSchema.parse(request.body);
    try { return (await studioAgents.update(agentId, ownerId, input.expectedVersion, input.configuration)); }
    catch (error) { return (await studioError(reply, error)); }
  });

  app.post("/v1/studio/agents/:agentId/publish", async (request, reply) => {
    const ownerId = studioOwner(request, reply);
    if (!ownerId) return;
    const { agentId } = request.params as { agentId: string };
    const input = studioPublishRequestSchema.parse(request.body);
    const agent = (await studioAgents.get(agentId, ownerId));
    const hasCapacity = Boolean(agent && (await service.hasCapacity({ model: agent.configuration.modelPolicy.preferredModel, messages: [{ role: "user", content: "capacity" }], max_tokens: 1 })));
    try { return (await studioAgents.publish({ agentId, ownerId, hasCapacity, ...input })); }
    catch (error) { return (await studioError(reply, error)); }
  });

  app.post("/v1/studio/agents/:agentId/rollback", async (request, reply) => {
    const ownerId = studioOwner(request, reply); if (!ownerId) return;
    const { agentId } = request.params as { agentId: string };
    const input = studioRollbackRequestSchema.parse(request.body);
    const revision = (await studioAgents.revision(input.revisionId, agentId, ownerId));
    const hasCapacity = (await service.hasCapacity({ model: revision.configuration.modelPolicy.preferredModel, messages: [{ role: "user", content: "capacity" }], max_tokens: 1 }));
    try { return (await studioAgents.rollback({ agentId, ownerId, hasCapacity, ...input })); } catch (error) { return (await studioError(reply, error)); }
  });

  app.delete("/v1/studio/agents/:agentId", async (request, reply) => {
    const ownerId = studioOwner(request, reply);
    if (!ownerId) return;
    const { agentId } = request.params as { agentId: string };
    try { return (await studioAgents.archive(agentId, ownerId)); }
    catch (error) { return (await studioError(reply, error)); }
  });

  app.post("/v1/studio/agents/:agentId/knowledge", async (request, reply) => {
    const ownerId = studioOwner(request, reply); if (!ownerId) return;
    const { agentId } = request.params as { agentId: string };
    try { return reply.code(201).send((await studioContext.ingestText({ ownerId, agentId, ...studioKnowledgeIngestSchema.parse(request.body) }))); }
    catch (error) { return (await studioError(reply, error)); }
  });

  app.delete("/v1/studio/agents/:agentId/knowledge/:sourceId", async (request, reply) => {
    const ownerId = studioOwner(request, reply); if (!ownerId) return;
    const { agentId, sourceId } = request.params as { agentId: string; sourceId: string };
    try { (await studioContext.deleteSource(ownerId, agentId, sourceId)); return reply.code(204).send(); }
    catch (error) { return (await studioError(reply, error)); }
  });

  app.get("/v1/studio/agents/:agentId/memory", async (request, reply) => {
    const ownerId = studioOwner(request, reply); if (!ownerId) return;
    const { agentId } = request.params as { agentId: string };
    const { subjectId = "owner" } = request.query as { subjectId?: string };
    try { return { object: "list", data: (await studioContext.listFacts(ownerId, agentId, subjectId)) }; }
    catch (error) { return (await studioError(reply, error)); }
  });

  app.post("/v1/studio/agents/:agentId/memory", async (request, reply) => {
    const ownerId = studioOwner(request, reply); if (!ownerId) return;
    const { agentId } = request.params as { agentId: string };
    try { return reply.code(201).send((await studioContext.addFact({ ownerId, agentId, ...studioMemoryFactCreateSchema.parse(request.body) }))); }
    catch (error) { return (await studioError(reply, error)); }
  });

  app.post("/v1/studio/agents/:agentId/memory/:factId/approve", async (request, reply) => {
    const ownerId = studioOwner(request, reply); if (!ownerId) return;
    const { agentId, factId } = request.params as { agentId: string; factId: string };
    try { return (await studioContext.approveFact(ownerId, agentId, factId)); } catch (error) { return (await studioError(reply, error)); }
  });

  app.delete("/v1/studio/agents/:agentId/memory/:factId", async (request, reply) => {
    const ownerId = studioOwner(request, reply); if (!ownerId) return;
    const { agentId, factId } = request.params as { agentId: string; factId: string };
    try { (await studioContext.deleteFact(ownerId, agentId, factId)); return reply.code(204).send(); } catch (error) { return (await studioError(reply, error)); }
  });

  app.delete("/v1/studio/deployments/:deploymentId", async (request, reply) => {
    const ownerId = studioOwner(request, reply); if (!ownerId) return;
    const { deploymentId } = request.params as { deploymentId: string };
    try { return (await studioAgents.revokeDeployment(deploymentId, ownerId)); } catch (error) { return (await studioError(reply, error)); }
  });

  app.post("/v1/studio/deployments/:deploymentId/telegram", async (request, reply) => {
    const ownerId = studioOwner(request, reply); if (!ownerId) return;
    const { deploymentId } = request.params as { deploymentId: string };
    const body = request.body as { secret?: unknown; allowedChats?: unknown };
    try {
      if (typeof body?.secret !== "string" || !Array.isArray(body.allowedChats) || body.allowedChats.some((item) => typeof item !== "string")) throw new StudioAgentError("studio_telegram_policy_invalid", "Telegram policy is invalid.");
      (await studioRuntime.configureTelegram({ deploymentId, ownerId, secret: body.secret, allowedChats: body.allowedChats as string[] }));
      return reply.code(204).send();
    } catch (error) { return (await studioError(reply, error)); }
  });

  const invokeStudio = async (
    reply: FastifyReply,
    input: z.infer<typeof studioInvocationSchema> & { publicId: string; channel: "web" | "api" },
  ) => {
    const { stream, ...invocation } = input;
    if (!stream) return studioRuntime.invoke(invocation);
    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const heartbeat = setInterval(() => {
      if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.write(`: mycellios-studio-heartbeat ${Date.now()}\n\n`);
    }, 10_000);
    heartbeat.unref();
    try {
      const result = await studioRuntime.invoke(invocation, (text) => {
        if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.write(`data: ${JSON.stringify({ type: "token", delta: text })}\n\n`);
      });
      if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.write(`data: ${JSON.stringify({ type: "completed", result })}\n\n`);
    } catch (error) {
      const code = error instanceof StudioAgentError ? error.code : "studio_inference_failed";
      const message = error instanceof Error ? error.message : "Studio inference failed.";
      if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.write(`data: ${JSON.stringify({ type: "error", error: { code, message } })}\n\n`);
    } finally {
      clearInterval(heartbeat);
      if (!reply.raw.destroyed && !reply.raw.writableEnded) {
        reply.raw.write("data: [DONE]\n\n");
        reply.raw.end();
      }
    }
  };

  app.post("/public/v1/studio/web/:publicId/invoke", async (request, reply) => {
    const { publicId } = request.params as { publicId: string };
    const rateKey = createHash("sha256").update(`${request.ip}\n${request.headers["user-agent"] ?? "unknown"}\n${publicId}`).digest("hex").slice(0, 24);
    const release = claimPublicCatalogRequest(studioPublicRateLimits, rateKey);
    if (!release) return reply.code(429).send({ error: { code: "studio_rate_limit_exceeded", message: "Too many Studio requests." } });
    try { return await invokeStudio(reply, { publicId, channel: "web", ...studioInvocationSchema.parse(request.body) }); }
    catch (error) { return (await studioError(reply, error)); }
    finally { release(); }
  });

  app.post("/v1/studio/api/:publicId/invoke", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind === "system") return reply.code(403).send({ error: { code: "account_identity_required" } });
    const { publicId } = request.params as { publicId: string };
    const deployment = (await studioAgents.deploymentByPublicId(publicId, "api"));
    if (!deployment || deployment.ownerId !== principal.userId) return reply.code(404).send({ error: { code: "studio_deployment_not_found" } });
    try { return await invokeStudio(reply, { publicId, channel: "api", ...studioInvocationSchema.parse(request.body) }); }
    catch (error) { return (await studioError(reply, error)); }
  });

  app.post("/public/v1/studio/telegram/:publicId", async (request, reply) => {
    const { publicId } = request.params as { publicId: string };
    const secret = typeof request.headers["x-telegram-bot-api-secret-token"] === "string" ? request.headers["x-telegram-bot-api-secret-token"] : "";
    const body = request.body as { update_id?: unknown; message?: { chat?: { id?: unknown }; text?: unknown } };
    try {
      if ((typeof body.update_id !== "string" && typeof body.update_id !== "number") || typeof body.message?.chat?.id !== "number" || typeof body.message.text !== "string") throw new StudioAgentError("studio_telegram_update_invalid", "Telegram update is invalid.");
      const result = await studioRuntime.handleTelegram({ publicId, secret, updateId: String(body.update_id), chatId: String(body.message.chat.id), text: body.message.text });
      return result.replayed
        ? { ok: true, replayed: true }
        : { method: "sendMessage", chat_id: body.message.chat.id, text: result.text };
    } catch (error) { return (await studioError(reply, error)); }
  });

  const billingSessionPrincipal = (request: FastifyRequest) => {
    const principal = principalFor(request);
    return principal.kind === "user" ? principal : null;
  };
  app.get("/v1/billing/account", async (request, reply) => {
    const principal = billingSessionPrincipal(request);
    if (!principal) {
      return reply.code(403).send({
        error: {
          code: "account_session_required",
          message: "Billing can only be viewed from a signed-in account session.",
        },
      });
    }
    const plan = (await billing.getPlan("mycellios-go", 1));
    const subscription = (await billing.getSubscription(principal.userId));
    return {
      object: "billing_account",
      checkoutAvailable: Boolean(billingCheckout),
      portalAvailable: Boolean((await billingCheckout?.hasCustomer(principal.userId))),
      topUpsAvailable: billingCheckout?.hasTopUpPacks() ?? false,
      tokenDebt: (await billing.getTokenDebt(principal.userId)),
      plan: plan ? {
        id: plan.planId,
        version: plan.version,
        currency: plan.priceCurrency,
        amountMicros: plan.priceMicros,
        includedTokens: plan.includedTokens,
        status: plan.status,
      } : null,
      subscription: subscription ? {
        planId: subscription.planId,
        planVersion: subscription.planVersion,
        provider: subscription.provider,
        status: subscription.status,
        periodStart: subscription.periodStart,
        periodEnd: subscription.periodEnd,
        statusChangedAt: subscription.statusChangedAt,
      } : null,
    };
  });
  const billingIdempotencyKey = (request: FastifyRequest): string | null =>
    parseIdempotencyKey(request.headers["idempotency-key"]) ?? null;
  const billingRouteContext = (request: FastifyRequest, reply: FastifyReply) => {
    const principal = billingSessionPrincipal(request);
    if (!principal) {
      void reply.code(403).send({
        error: {
          code: "account_session_required",
          message: "Billing can only be managed from a signed-in account session.",
        },
      });
      return null;
    }
    const idempotencyKey = billingIdempotencyKey(request);
    if (!idempotencyKey) {
      void reply.code(400).send({
        error: {
          code: "idempotency_key_required",
          message: "Billing mutations require an Idempotency-Key header.",
        },
      });
      return null;
    }
    if (!billingCheckout) {
      void reply.code(503).send({
        error: {
          code: "stripe_checkout_not_configured",
          message: "Stripe Checkout is not configured on this coordinator.",
        },
      });
      return null;
    }
    return { principal, idempotencyKey, checkout: billingCheckout };
  };

  app.post("/v1/billing/checkout/subscription", async (request, reply) => {
    const context = billingRouteContext(request, reply);
    if (!context) return;
    try {
      const result = await context.checkout.createSubscription({
        userId: context.principal.userId,
        email: context.principal.email,
        idempotencyKey: context.idempotencyKey,
      });
      return reply.code(result.duplicate ? 200 : 201).send({
        object: "billing_checkout_session",
        ...result,
      });
    } catch (error) {
      if (error instanceof BillingCheckoutError) {
        return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
      }
      throw error;
    }
  });

  app.post("/v1/billing/checkout/topup", async (request, reply) => {
    const context = billingRouteContext(request, reply);
    if (!context) return;
    const body = z.object({
      packId: z.string().min(1).max(64),
    }).strict().parse(request.body);
    try {
      const result = await context.checkout.createTopUp({
        userId: context.principal.userId,
        email: context.principal.email,
        packId: body.packId,
        idempotencyKey: context.idempotencyKey,
      });
      return reply.code(result.duplicate ? 200 : 201).send({
        object: "billing_checkout_session",
        ...result,
      });
    } catch (error) {
      if (error instanceof BillingCheckoutError) {
        return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
      }
      throw error;
    }
  });

  app.post("/v1/billing/portal", async (request, reply) => {
    const context = billingRouteContext(request, reply);
    if (!context) return;
    try {
      const result = await context.checkout.createPortal({
        userId: context.principal.userId,
        email: context.principal.email,
        idempotencyKey: context.idempotencyKey,
      });
      return reply.code(result.duplicate ? 200 : 201).send({
        object: "billing_portal_session",
        ...result,
      });
    } catch (error) {
      if (error instanceof BillingCheckoutError) {
        return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
      }
      throw error;
    }
  });

  const stablecoinRouteContext = (request: FastifyRequest, reply: FastifyReply) => {
    const principal = billingSessionPrincipal(request);
    if (!principal) {
      void reply.code(403).send({
        error: {
          code: "account_session_required",
          message: "Billing can only be managed from a signed-in account session.",
        },
      });
      return null;
    }
    const idempotencyKey = billingIdempotencyKey(request);
    if (!idempotencyKey) {
      void reply.code(400).send({
        error: {
          code: "idempotency_key_required",
          message: "Billing mutations require an Idempotency-Key header.",
        },
      });
      return null;
    }
    if (!stablecoinCheckout) {
      void reply.code(503).send({
        error: {
          code: "stablecoin_checkout_not_configured",
          message: "Stablecoin checkout is not configured on this coordinator.",
        },
      });
      return null;
    }
    return { principal, idempotencyKey, checkout: stablecoinCheckout };
  };

  app.post("/v1/billing/crypto/subscription", async (request, reply) => {
    const context = stablecoinRouteContext(request, reply);
    if (!context) return;
    try {
      const result = await context.checkout.createSubscription({
        userId: context.principal.userId,
        idempotencyKey: context.idempotencyKey,
      });
      return reply.code(result.duplicate ? 200 : 201).send({
        object: "stablecoin_payment_intent",
        ...result,
      });
    } catch (error) {
      if (error instanceof BillingCheckoutError) {
        return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
      }
      throw error;
    }
  });

  app.post("/v1/billing/crypto/topup", async (request, reply) => {
    const context = stablecoinRouteContext(request, reply);
    if (!context) return;
    const body = z.object({ packId: z.string().min(1).max(64) }).strict().parse(request.body);
    try {
      const result = await context.checkout.createTopUp({
        userId: context.principal.userId,
        packId: body.packId,
        idempotencyKey: context.idempotencyKey,
      });
      return reply.code(result.duplicate ? 200 : 201).send({
        object: "stablecoin_payment_intent",
        ...result,
      });
    } catch (error) {
      if (error instanceof BillingCheckoutError) {
        return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
      }
      throw error;
    }
  });

  const sellerSessionPrincipal = (request: FastifyRequest, reply: FastifyReply) => {
    const principal = billingSessionPrincipal(request);
    if (!principal) {
      void reply.code(403).send({
        error: {
          code: "account_session_required",
          message: "Seller finances can only be managed from a signed-in account session.",
        },
      });
      return null;
    }
    return principal;
  };

  app.get("/v1/seller", async (request, reply) => {
    const principal = sellerSessionPrincipal(request, reply);
    if (!principal) return;
    const available = (await sellerEarnings.listAvailable(principal.userId));
    return {
      object: "seller_account",
      sellerId: principal.userId,
      payoutPreference: (await sellerEarnings.getPayoutPreference(principal.userId)),
      availableUsdMicros: available.reduce((sum, earning) => sum + earning.amountUsdMicros, 0),
      debtUsdMicros: (await sellerEarnings.getSellerDebt(principal.userId)),
    };
  });

  app.get("/v1/seller/earnings", async (request, reply) => {
    const principal = sellerSessionPrincipal(request, reply);
    if (!principal) return;
    const query = z.object({
      limit: z.coerce.number().int().min(1).max(100).default(50),
    }).parse(request.query);
    return {
      object: "list",
      data: (await sellerEarnings.list(principal.userId, query.limit)),
    };
  });

  app.put("/v1/seller/payout-preference", async (request, reply) => {
    const principal = sellerSessionPrincipal(request, reply);
    if (!principal) return;
    const body = z.object({ method: z.enum(["stable", "spore"]) }).strict().parse(request.body);
    if (body.method === "spore") {
      if (!sellerPayouts) {
        return reply.code(503).send({
          error: {
            code: "seller_payouts_not_configured",
            message: "Seller payout policy is not configured on this coordinator.",
          },
        });
      }
      try {
        sellerPayouts.assertPayoutMethodEnabled("spore");
      } catch (error) {
        if (error instanceof PayoutError) {
          return reply.code(409).send({ error: { code: error.code, message: error.message } });
        }
        throw error;
      }
    }
    (await sellerEarnings.setPayoutPreference(principal.userId, body.method));
    return {
      object: "seller_payout_preference",
      sellerId: principal.userId,
      method: (await sellerEarnings.getPayoutPreference(principal.userId)),
      appliesTo: "future_earnings",
    };
  });

  app.get("/v1/seller/payout-destinations", async (request, reply) => {
    const principal = sellerSessionPrincipal(request, reply);
    if (!principal) return;
    const data = (await flatMapAsync((["stable", "spore"] as const), async (method) => {
      const destination = (await sellerDestinations.active(principal.userId, method));
      return destination ? [{
        id: destination.id,
        payoutMethod: destination.payoutMethod,
        destinationKind: destination.destinationKind,
        destinationFingerprint: destination.destinationFingerprint,
        verifiedAt: destination.verifiedAt,
        expiresAt: destination.expiresAt,
      }] : [];
    }));
    return { object: "list", data };
  });

  app.put("/v1/seller/payout-destinations", async (request, reply) => {
    const principal = sellerSessionPrincipal(request, reply);
    if (!principal) return;
    if (sellerDestinationVerifierKeys.size === 0) {
      return reply.code(503).send({ error: { code: "destination_verification_not_configured" } });
    }
    const body = z.object({
      schema: z.literal("mycellios.seller-destination.v1"),
      destinationId: z.string().min(1).max(192),
      sellerId: z.string().min(1).max(192),
      payoutMethod: z.enum(["stable", "spore"]),
      destinationKind: z.enum(["provider_account", "wallet"]),
      destinationReference: z.string().min(4).max(512),
      destinationFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
      verifiedAt: z.number().int().positive(),
      expiresAt: z.number().int().positive(),
      verifierKeyId: z.string().min(1).max(192),
      signature: z.string().min(16).max(1024),
    }).strict().parse(request.body) as SellerDestinationAttestation;
    if (body.sellerId !== principal.userId) {
      return reply.code(403).send({ error: { code: "destination_owner_conflict" } });
    }
    try {
      const destination = (await sellerDestinations.record(body));
      return reply.code(201).send({
        object: "seller_payout_destination",
        id: destination.id,
        payoutMethod: destination.payoutMethod,
        destinationKind: destination.destinationKind,
        destinationFingerprint: destination.destinationFingerprint,
        verifiedAt: destination.verifiedAt,
        expiresAt: destination.expiresAt,
      });
    } catch (error) {
      if (error instanceof SellerDestinationError) {
        return reply.code(409).send({ error: { code: error.code, message: error.message } });
      }
      throw error;
    }
  });

  app.delete("/v1/seller/payout-destinations/:method", async (request, reply) => {
    const principal = sellerSessionPrincipal(request, reply);
    if (!principal) return;
    const { method } = z.object({ method: z.enum(["stable", "spore"]) }).parse(request.params);
    if (!(await sellerDestinations.revoke(principal.userId, method))) {
      return reply.code(404).send({ error: { code: "payout_destination_not_found" } });
    }
    return reply.code(204).send();
  });

  app.get("/v1/seller/payouts", async (request, reply) => {
    const principal = sellerSessionPrincipal(request, reply);
    if (!principal) return;
    if (!sellerPayouts) {
      return reply.code(503).send({ error: { code: "seller_payouts_not_configured" } });
    }
    const query = z.object({
      limit: z.coerce.number().int().min(1).max(100).default(50),
    }).parse(request.query);
    return {
      object: "list",
      data: (await sellerPayouts.listSellerBatches(principal.userId, query.limit)).map(sellerPayoutJson),
    };
  });

  app.post("/v1/seller/payouts", async (request, reply) => {
    const principal = sellerSessionPrincipal(request, reply);
    if (!principal) return;
    if (!sellerPayouts) {
      return reply.code(503).send({ error: { code: "seller_payouts_not_configured" } });
    }
    const idempotencyKey = billingIdempotencyKey(request);
    if (!idempotencyKey) {
      return reply.code(400).send({ error: { code: "idempotency_key_required" } });
    }
    const body = z.object({
      payoutMethod: z.enum(["stable", "spore"]),
      earningIds: z.array(z.string().min(1).max(192)).min(1).max(1_000),
    }).strict().parse(request.body);
    let result;
    try {
      result = (await sellerPayouts.prepare({
        sellerId: principal.userId,
        payoutMethod: body.payoutMethod,
        earningIds: body.earningIds,
        idempotencyKey,
      }));
    } catch (error) {
      if (error instanceof PayoutError) {
        return reply.code(error.code.startsWith("invalid_") ? 400 : 409).send({
          error: { code: error.code, message: error.message },
        });
      }
      throw error;
    }
    return reply.code(result.duplicate ? 200 : 201).send({
      object: "seller_payout",
      duplicate: result.duplicate,
      batch: sellerPayoutJson(result.batch),
    });
  });

  app.get("/v1/seller/payouts/:batchId", async (request, reply) => {
    const principal = sellerSessionPrincipal(request, reply);
    if (!principal) return;
    if (!sellerPayouts) {
      return reply.code(503).send({ error: { code: "seller_payouts_not_configured" } });
    }
    const { batchId } = z.object({ batchId: z.string().min(1).max(192) }).parse(request.params);
    const batch = (await sellerPayouts.getBatch(batchId));
    if (!batch || batch.sellerId !== principal.userId) {
      return reply.code(404).send({ error: { code: "payout_not_found" } });
    }
    return { object: "seller_payout", batch: sellerPayoutJson(batch) };
  });

  app.get("/v1/seller/payouts/:batchId/spore-quote", async (request, reply) => {
    const principal = sellerSessionPrincipal(request, reply);
    if (!principal) return;
    if (!sellerPayouts || !sporeConversionQuotes) {
      return reply.code(503).send({ error: { code: "spore_conversion_not_configured" } });
    }
    const { batchId } = z.object({ batchId: z.string().min(1).max(192) }).parse(request.params);
    const batch = (await sellerPayouts.getBatch(batchId));
    if (!batch || batch.sellerId !== principal.userId || batch.payoutMethod !== "spore") {
      return reply.code(404).send({ error: { code: "payout_not_found" } });
    }
    const quote = (await sporeConversionQuotes.getByBatchId(batchId));
    if (!quote) return reply.code(404).send({ error: { code: "spore_quote_not_found" } });
    return {
      object: "spore_conversion_quote",
      quote: { ...safeSporeQuote(quote), expired: quote.expiresAt <= Date.now() },
    };
  });

  app.delete("/v1/seller/payouts/:batchId", async (request, reply) => {
    const principal = sellerSessionPrincipal(request, reply);
    if (!principal) return;
    if (!sellerPayouts) {
      return reply.code(503).send({ error: { code: "seller_payouts_not_configured" } });
    }
    const { batchId } = z.object({ batchId: z.string().min(1).max(192) }).parse(request.params);
    const existing = (await sellerPayouts.getBatch(batchId));
    if (!existing || existing.sellerId !== principal.userId) {
      return reply.code(404).send({ error: { code: "payout_not_found" } });
    }
    try {
      const result = (await sellerPayouts.cancelPrepared(batchId));
      return {
        object: "seller_payout",
        duplicate: result.duplicate,
        batch: sellerPayoutJson(result.batch),
      };
    } catch (error) {
      if (error instanceof PayoutError) {
        return reply.code(409).send({ error: { code: error.code, message: error.message } });
      }
      throw error;
    }
  });
  app.post("/v1/nodes/enrollments", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind !== "user") {
      return reply.code(403).send({ error: { code: "account_session_required" } });
    }
    const input = nodeEnrollmentCreateSchema.parse(request.body);
    if (input.accountId !== principal.userId) {
      return reply.code(403).send({ error: { code: "node_enrollment_account_mismatch" } });
    }
    try {
      return reply.code(201).send((await nodeEnrollments.issue({
        accountId: principal.userId,
        actor: {
          kind: "account",
          id: principal.userId,
          scopes: ["node:identity"],
        },
        expiresInSeconds: input.expiresInSeconds,
      })));
    } catch (error) {
      return (await sendNodeEnrollmentError(reply, error));
    }
  });

  app.post("/v1/nodes/enrollments/:enrollmentId/confirm", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind !== "user") {
      return reply.code(403).send({ error: { code: "account_session_required" } });
    }
    const { enrollmentId } = z.object({ enrollmentId: z.string().uuid() }).strict().parse(request.params);
    try {
      (await nodeEnrollments.confirm({
        enrollmentId,
        accountId: principal.userId,
        actorId: principal.userId,
      }));
      return reply.code(204).send();
    } catch (error) {
      return (await sendNodeEnrollmentError(reply, error));
    }
  });

  app.post("/v1/nodes/:identityId/credential-recovery-challenge", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind !== "user") return reply.code(403).send({ error: { code: "account_session_required" } });
    const { identityId } = z.object({ identityId: z.string().min(1).max(128) }).strict().parse(request.params);
    const input = workerCredentialRecoveryChallengeRequestSchema.parse(request.body);
    if (input.identity.id !== identityId) return reply.code(403).send({ error: { code: "worker_recovery_identity_mismatch" } });
    try {
      return reply.code(201).send((await workerAdmission.issueRecovery(input, principal.userId)));
    } catch (error) {
      if (!(error instanceof WorkerAdmissionError)) throw error;
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    }
  });

  app.post("/v1/nodes/:identityId/credential-recovery", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind !== "user") return reply.code(403).send({ error: { code: "account_session_required" } });
    const { identityId } = z.object({ identityId: z.string().min(1).max(128) }).strict().parse(request.params);
    const input = z.object({
      identity: workerAdmissionIdentitySchema,
      proof: workerCredentialRecoveryProofSchema,
    }).strict().parse(request.body);
    if (input.identity.kind !== "device" || input.identity.id !== identityId) return reply.code(403).send({ error: { code: "worker_recovery_identity_mismatch" } });
    try {
      return reply.code(200).send((await workerAdmission.verifyRecovery(input.identity, input.proof, principal.userId)));
    } catch (error) {
      if (!(error instanceof WorkerAdmissionError)) throw error;
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    }
  });

  app.post("/v1/nodes/:identityId/revoke", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind !== "user") return reply.code(403).send({ error: { code: "account_session_required" } });
    if (!requireRecentAal2(request, reply)) return;
    const { identityId } = z.object({ identityId: z.string().min(1).max(128) }).strict().parse(request.params);
    const body = z.object({
      expectedFingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/),
      reason: z.string().trim().min(3).max(300),
      confirmation: z.string().min(1).max(128),
    }).strict().parse(request.body);
    if (body.confirmation !== identityId) return reply.code(400).send({ error: { code: "node_revocation_confirmation_mismatch" } });
    if (isSaladGroupNode(identityId)) return reply.code(409).send({ error: { code: "node_group_managed" } });
    const ownership = (await database.getNodeOwnership("device", identityId));
    if (!ownership || ownership.accountId !== principal.userId) return reply.code(404).send({ error: { code: "node_not_found" } });
    const result = (await database.revokeWorkerAdmissionCredential({ identityKind: "device", identityId,
      expectedFingerprint: body.expectedFingerprint, reason: body.reason,
      actor: { kind: "account", id: principal.userId } }));
    if (result.state === "not_found") return reply.code(404).send({ error: { code: "worker_credential_unknown" } });
    if (result.state === "fingerprint_mismatch") return reply.code(409).send({ error: { code: "worker_credential_changed" } });
    let disconnected = 0;
    let affectedLeases = 0;
    for (const worker of (await store.listWorkers())) {
      if (worker.identityKind !== "device" || worker.identityId !== identityId) continue;
      affectedLeases += (await store.listActiveJobsForWorker(worker.id)).length;
      if ((await hub.removeWorker(worker.id, "node credential revoked"))) disconnected += 1;
    }
    return reply.code(200).send({ state: result.state, identityId,
      generation: (await database.getNodeOwnership("device", identityId))?.generation,
      disconnected, affectedLeases });
  });

  app.post("/v1/nodes/:identityId/ownership-transfers", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind !== "user") return reply.code(403).send({ error: { code: "account_session_required" } });
    if (!requireRecentAal2(request, reply)) return;
    const { identityId } = z.object({ identityId: z.string().min(1).max(128) }).strict().parse(request.params);
    const body = z.object({
      targetAccountId: z.string().min(1).max(128),
      expectedGeneration: z.number().int().positive(),
      confirmation: z.string().min(1).max(128),
      expiresInSeconds: z.number().int().min(300).max(86_400).default(900),
    }).strict().parse(request.body);
    if (body.confirmation !== identityId) return reply.code(400).send({ error: { code: "node_transfer_confirmation_mismatch" } });
    try {
      return reply.code(201).send((await nodeOwnershipTransfers.create({ nodeId: identityId,
        sourceAccountId: principal.userId, targetAccountId: body.targetAccountId,
        expectedGeneration: body.expectedGeneration, expiresInSeconds: body.expiresInSeconds })));
    } catch (error) {
      const code = error instanceof Error ? error.message : "node_transfer_failed";
      const status = code.endsWith("_mismatch") ? 404 : code.endsWith("_conflict") ? 409 : 400;
      return reply.code(status).send({ error: { code } });
    }
  });

  app.post("/v1/node-ownership-transfers/:transferId/accept", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind !== "user") return reply.code(403).send({ error: { code: "account_session_required" } });
    if (!requireRecentAal2(request, reply)) return;
    const { transferId } = z.object({ transferId: z.string().uuid() }).strict().parse(request.params);
    const body = z.object({ nodeId: z.string().min(1).max(128), transferToken: z.string().min(32).max(256), confirmation: z.string().min(1).max(128) }).strict().parse(request.body);
    if (body.confirmation !== body.nodeId) return reply.code(400).send({ error: { code: "node_transfer_confirmation_mismatch" } });
    try {
      const result = (await nodeOwnershipTransfers.accept({ transferId, transferToken: body.transferToken,
        targetAccountId: principal.userId, nodeId: body.nodeId }));
      for (const worker of (await store.listWorkers())) {
        if (worker.identityKind === "device" && worker.identityId === body.nodeId) (await hub.removeWorker(worker.id, "node ownership transferred"));
      }
      return reply.code(200).send(result);
    } catch (error) {
      const code = error instanceof Error ? error.message : "node_transfer_failed";
      const status = code === "node_transfer_unknown" ? 404
        : code === "node_transfer_expired" ? 410
          : code.endsWith("_conflict") || code === "node_transfer_already_accepted" ? 409 : 403;
      return reply.code(status).send({ error: { code } });
    }
  });

  app.post("/v1/nodes/:identityId/commands", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind !== "user") return reply.code(403).send({ error: { code: "account_session_required" } });
    const { identityId } = z.object({ identityId: z.string().min(1).max(256) }).strict().parse(request.params);
    if (isSaladGroupNode(identityId)) return reply.code(409).send({ error: { code: "node_group_managed" } });
    const ownership = (await database.getNodeOwnership("device", identityId));
    if (!ownership || ownership.accountId !== principal.userId || ownership.status !== "active") {
      return reply.code(404).send({ error: { code: "node_not_found" } });
    }
    const command = nodeCommandSchema.parse(request.body);
    if ((command.type === "uninstall" || command.type === "revoke") && !requireRecentAal2(request, reply)) return;
    if (command.nodeId !== identityId || command.actor.kind !== "account" || command.actor.id !== principal.userId) {
      return reply.code(403).send({ error: { code: "node_command_actor_mismatch" } });
    }
    try {
      return reply.code(202).send((await nodeCommands.enqueue(command, ownership.generation)));
    } catch (error) {
      const code = error instanceof Error ? error.message : "node_command_invalid";
      return reply.code(code.endsWith("conflict") || code.endsWith("replay") ? 409 : 400).send({ error: { code } });
    }
  });

  app.get("/v1/nodes/:identityId/events", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind !== "user") return reply.code(403).send({ error: { code: "account_session_required" } });
    const { identityId } = z.object({ identityId: z.string().min(1).max(256) }).strict().parse(request.params);
    const ownership = (await database.getNodeOwnership("device", identityId));
    if (!ownership || ownership.accountId !== principal.userId) return reply.code(404).send({ error: { code: "node_not_found" } });
    const query = z.object({ cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(1_000).default(100) }).parse(request.query);
    try {
      const data = (await nodeCommands.eventsAfter(identityId, query.cursor ?? null, query.limit));
      return { object: "list", data, nextCursor: data.at(-1)?.cursor ?? query.cursor ?? null };
    } catch (error) {
      return reply.code(400).send({ error: { code: error instanceof Error ? error.message : "node_event_cursor_invalid" } });
    }
  });

  app.get("/v1/nodes", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind !== "user") return reply.code(403).send({ error: { code: "account_session_required" } });
    return accountNodes(principal.userId, database, store, hub, nodeReconciliation);
  });

  app.get("/v1/nodes/:identityId/identity-events", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind !== "user") return reply.code(403).send({ error: { code: "account_session_required" } });
    const { identityId } = z.object({ identityId: z.string().min(1).max(128) }).strict().parse(request.params);
    const ownership = (await database.getNodeOwnership("device", identityId));
    if (!ownership || ownership.accountId !== principal.userId) return reply.code(404).send({ error: { code: "node_not_found" } });
    try {
      return { object: "list", data: (await database.nodeIdentityEvents("device", identityId)) };
    } catch (error) {
      const code = error instanceof Error ? error.message : "node_identity_audit_invalid";
      return reply.code(500).send({ error: { code } });
    }
  });

  app.get("/v1/account/usage", async (request) => {
    const principal = principalFor(request);
    if (principal.kind === "system") return { object: "list", data: [] };
    const query = z.object({
      limit: z.coerce.number().int().min(1).max(100).default(25),
    }).parse(request.query);
    return {
      object: "list",
      data: (await apiAccess.listUsage(principal.userId, query.limit)).map(apiUsageJson),
    };
  });

  app.get("/v1/account/economy", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind === "system") return reply.code(403).send({ error: { code: "account_session_required" } });
    return { object: "economic_account", ...(creditWallet ? await creditWallet.summary("account", principal.userId) : await economicLedger.summary("account", principal.userId)), contributionFundingSupported: Boolean(creditWallet) };
  });

  app.get("/v1/economy/receipt-key", async () => ({
    object: "economic_receipt_key",
    ...economicLedger.receiptVerificationKey(),
  }));

  app.get("/v1/execution-receipt-key", async () => ({
    object: "execution_receipt_key",
    ...executionReceipts.verificationKey(),
  }));

  app.get("/v1/economy/settlements/:settlementId/receipt", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind === "system") return reply.code(403).send({ error: { code: "account_session_required" } });
    const { settlementId } = z.object({ settlementId: z.string().regex(/^sha256:[0-9a-f]{64}$/) }).strict().parse(request.params);
    const receipt = (await economicLedger.settlementReceiptForPayer(settlementId, principal.userId));
    return receipt ?? reply.code(404).send({ error: { code: "settlement_not_found" } });
  });

  app.get("/v1/nodes/:identityId/earnings", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind !== "user") return reply.code(403).send({ error: { code: "account_session_required" } });
    const { identityId } = z.object({ identityId: z.string().min(1).max(256) }).strict().parse(request.params);
    const ownership = (await database.getNodeOwnership("device", identityId));
    if (!ownership || ownership.accountId !== principal.userId) return reply.code(404).send({ error: { code: "node_not_found" } });
    return {
      object: "node_earnings", node_id: identityId,
      asset_scope: "internal-ledger-only",
      public_earnings_enabled: false,
      payout_enabled: false,
      ...(await economicLedger.summary("node", identityId)),
      reputation: (await economicLedger.nodeReputation(identityId)),
    };
  });

  app.post("/internal/v1/economy/pricing", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply)) return;
    return reply.code(201).send({ object: "pricing_policy", ...(await economicLedger.registerPricingPolicy(request.body)) });
  });

  app.get("/v1/api-keys", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind !== "user") {
      return reply.code(403).send({
        error: {
          code: "account_session_required",
          message: "API keys can only be managed from a signed-in account session.",
        },
      });
    }
    return {
      object: "list",
      data: (await apiAccess.listKeys(principal.userId)).map(apiKeyJson),
    };
  });

  app.post("/v1/api-keys", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind !== "user") {
      return reply.code(403).send({
        error: {
          code: "account_session_required",
          message: "API keys can only be managed from a signed-in account session.",
        },
      });
    }
    const body = z.object({
      name: z.string().trim().min(1).max(80),
    }).parse(request.body);
    const created = (await apiAccess.createKey(principal.userId, body.name));
    return reply.code(201).send({
      object: "api_key",
      ...apiKeyJson(created),
      secret: created.secret,
    });
  });

  app.delete("/v1/api-keys/:keyId", async (request, reply) => {
    const principal = principalFor(request);
    if (principal.kind !== "user") {
      return reply.code(403).send({
        error: {
          code: "account_session_required",
          message: "API keys can only be managed from a signed-in account session.",
        },
      });
    }
    const { keyId } = z.object({ keyId: z.string().min(1).max(100) }).parse(request.params);
    if (!(await apiAccess.revokeKey(principal.userId, keyId))) {
      return reply.code(404).send({ error: { code: "api_key_not_found" } });
    }
    return reply.code(204).send();
  });

  app.post("/v1/admin/accounts/:userId/tokens", async (request, reply) => {
    const principal = principalFor(request);
    if (
      principal.kind !== "user"
      || (principal.role !== "owner" && principal.role !== "admin")
    ) {
      return reply.code(403).send({
        error: {
          code: "insufficient_network_role",
          message: "Only a network owner or administrator can grant account tokens.",
        },
      });
    }
    const { userId } = z.object({ userId: z.string().uuid() }).parse(request.params);
    const { amount } = z.object({
      amount: z.number().int().positive().max(10_000_000),
    }).parse(request.body);
    return {
      object: "account",
      ...apiAccountJson((await apiAccess.grantTokens(userId, amount)), apiAccess.limits),
    };
  });

  mountPublicCatalogRoutes(app, config, scheduler, hub, economicLedger, managedGateway);

  app.get("/public/v1/snapshot", async (request) => {
    (await reconcileRequestedModels());
    const snapshot = (await publicSnapshot(store, scheduler, hub, mobileHub, activationManager, {
      activationProgressForModel,
      activationStatusMessageForModel,
      activationIncidentForModel,
    }, runtimeVersion, coordinatorBuildIdentity));
    const view = typeof (request.query as { view?: unknown }).view === "string"
      ? (request.query as { view: string }).view
      : null;
    return view ? (await panelSnapshotForView(snapshot, view)) : snapshot;
  });

  app.post("/internal/v1/diagnostics", async (request, reply) => {
    const parsed = remoteDiagnosticBatchSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: "invalid_request",
          message: "Request validation failed",
          details: parsed.error.issues,
        },
      });
    }
    const body = parsed.data;
    const events = body.events.map((event) => ({
      ...event,
      message: redactDiagnosticText(event.message),
      ...(event.details
        ? { details: redactDiagnosticDetails(event.details) }
        : {}),
    }));
    const result = (await store.appendDiagnosticEvents(events));
    void persistence?.flush();
    return reply.code(result.accepted > 0 ? 201 : 200).send(result);
  });

  app.get("/public/v1/admin/diagnostics", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply, ["owner", "admin"])) return;
    const parsed = remoteDiagnosticQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: "invalid_request",
          message: "Request validation failed",
          details: parsed.error.issues,
        },
      });
    }
    const query = parsed.data;
    return {
      capturedAt: new Date().toISOString(),
      events: (await store.listDiagnosticEvents({
        limit: query.limit,
        ...(query.level ? { level: query.level } : {}),
        ...(query.sourceId ? { sourceId: query.sourceId } : {}),
        ...(query.since ? { since: query.since } : {}),
      })),
    };
  });

  app.get("/public/v1/admin/billing-operations", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply, ["owner", "admin"])) return;
    return (await billingOperations.snapshot());
  });

  app.post("/public/v1/admin/seller-payouts/:batchId/dispatch", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply, ["owner", "admin"])) return;
    if (!payoutDispatch) {
      return reply.code(503).send({ error: { code: "stable_payout_gateway_not_configured" } });
    }
    const { batchId } = z.object({ batchId: z.string().min(1).max(192) }).parse(request.params);
    try {
      const result = await payoutDispatch.dispatch(batchId);
      return reply.code(result.duplicate ? 200 : 202).send({
        object: "payout_dispatch",
        operation: result.operation,
        batch: sellerPayoutJson(result.batch),
      });
    } catch (error) {
      if (error instanceof PayoutError) {
        return reply.code(error.code === "payout_not_found" ? 404 : 409).send({
          error: { code: error.code, message: error.message },
        });
      }
      throw error;
    }
  });

  app.get("/public/v1/admin/seller-payouts/:batchId/dispatch", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply, ["owner", "admin"])) return;
    if (!payoutDispatch) {
      return reply.code(503).send({ error: { code: "payout_gateway_not_configured" } });
    }
    const { batchId } = z.object({ batchId: z.string().min(1).max(192) }).parse(request.params);
    const operation = (await payoutDispatch.getByBatchId(batchId));
    if (!operation) return reply.code(404).send({ error: { code: "payout_dispatch_not_found" } });
    return { object: "payout_dispatch", operation };
  });

  app.post("/public/v1/admin/seller-payouts/:batchId/reconcile", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply, ["owner", "admin"])) return;
    if (!payoutDispatch) {
      return reply.code(503).send({ error: { code: "stable_payout_gateway_not_configured" } });
    }
    const { batchId } = z.object({ batchId: z.string().min(1).max(192) }).parse(request.params);
    try {
      const result = await payoutDispatch.reconcile(batchId);
      return {
        object: "payout_dispatch",
        operation: result.operation,
        batch: sellerPayoutJson(result.batch),
      };
    } catch (error) {
      if (error instanceof PayoutError) {
        return reply.code(error.code.includes("not_found") ? 404 : 409).send({
          error: { code: error.code, message: error.message },
        });
      }
      throw error;
    }
  });

  app.post("/public/v1/admin/seller-payouts/:batchId/settlement", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply, ["owner", "admin"])) return;
    if (!payoutDispatch || !payoutSettlementVerifier) {
      return reply.code(503).send({ error: { code: "payout_settlement_verifier_not_configured" } });
    }
    const { batchId } = z.object({ batchId: z.string().min(1).max(192) }).parse(request.params);
    const evidence = request.body as PayoutSettlementAttestation;
    try {
      const verified = payoutSettlementVerifier.verify(evidence);
      if (verified.batchId !== batchId) {
        return reply.code(409).send({ error: { code: "payout_settlement_batch_conflict" } });
      }
      const result = (await payoutDispatch.recordSettlement(verified));
      return reply.code(result.duplicate ? 200 : 202).send({
        object: "payout_settlement",
        operation: result.operation,
        batch: sellerPayoutJson(result.batch),
      });
    } catch (error) {
      if (error instanceof PayoutSettlementError || error instanceof PayoutError) {
        return reply.code(error.code.includes("not_found") ? 404 : 409).send({
          error: { code: error.code, message: error.message },
        });
      }
      throw error;
    }
  });

  app.get("/public/v1/admin/seller-payouts/:batchId/settlement", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply, ["owner", "admin"])) return;
    if (!payoutDispatch) {
      return reply.code(503).send({ error: { code: "stable_payout_gateway_not_configured" } });
    }
    const { batchId } = z.object({ batchId: z.string().min(1).max(192) }).parse(request.params);
    const evidence = (await payoutDispatch.getSettlementEvidence(batchId));
    if (!evidence) return reply.code(404).send({ error: { code: "payout_settlement_not_found" } });
    const { signature, ...safeEvidence } = evidence;
    return {
      object: "payout_settlement_evidence",
      evidence: {
        ...safeEvidence,
        signatureDigest: createHash("sha256").update(signature, "utf8").digest("hex"),
      },
    };
  });

  app.post("/public/v1/admin/seller-payouts/:batchId/spore-quote", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply, ["owner", "admin"])) return;
    if (!sporeConversionQuotes) {
      return reply.code(503).send({ error: { code: "spore_conversion_not_configured" } });
    }
    const { batchId } = z.object({ batchId: z.string().min(1).max(192) }).parse(request.params);
    try {
      const input = request.body as SporeConversionQuote;
      if (input.batchId !== batchId) {
        return reply.code(409).send({ error: { code: "spore_quote_batch_conflict" } });
      }
      const result = (await sporeConversionQuotes.record(input));
      return reply.code(result.duplicate ? 200 : 201).send({
        object: "spore_conversion_quote",
        duplicate: result.duplicate,
        quote: safeSporeQuote(result.quote),
      });
    } catch (error) {
      if (error instanceof SporeConversionError) {
        return reply.code(error.code.endsWith("not_found") ? 404 : 409).send({
          error: { code: error.code, message: error.message },
        });
      }
      throw error;
    }
  });

  app.get("/public/v1/admin/seller-payouts/:batchId/spore-quote", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply, ["owner", "admin"])) return;
    if (!sporeConversionQuotes) {
      return reply.code(503).send({ error: { code: "spore_conversion_not_configured" } });
    }
    const { batchId } = z.object({ batchId: z.string().min(1).max(192) }).parse(request.params);
    const quote = (await sporeConversionQuotes.getByBatchId(batchId));
    if (!quote) return reply.code(404).send({ error: { code: "spore_quote_not_found" } });
    return { object: "spore_conversion_quote", quote: safeSporeQuote(quote) };
  });

  app.get("/public/v1/admin/seller-payouts/:batchId/spore-quote-history", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply, ["owner", "admin"])) return;
    if (!sporeConversionQuotes) {
      return reply.code(503).send({ error: { code: "spore_conversion_not_configured" } });
    }
    const { batchId } = z.object({ batchId: z.string().min(1).max(192) }).parse(request.params);
    const query = z.object({
      limit: z.coerce.number().int().min(1).max(100).default(50),
      afterRecordedAt: z.coerce.number().int().nonnegative().optional(),
      afterQuoteId: z.string().min(1).max(192).optional(),
    }).refine(
      (value) => (value.afterRecordedAt === undefined) === (value.afterQuoteId === undefined),
      { message: "Both cursor fields are required." },
    ).parse(request.query);
    const after = query.afterRecordedAt === undefined ? undefined : {
      recordedAt: query.afterRecordedAt,
      quoteId: query.afterQuoteId!,
    };
    const history = (await sporeConversionQuotes.listHistoryByBatchId(batchId, query.limit + 1, after));
    const hasMore = history.length > query.limit;
    const quotes = history.slice(0, query.limit);
    if (quotes.length === 0) return reply.code(404).send({ error: { code: "spore_quote_history_not_found" } });
    const last = quotes.at(-1)!;
    return {
      object: "spore_conversion_quote_history",
      hasMore,
      nextCursor: hasMore ? { recordedAt: last.recordedAt, quoteId: last.quoteId } : null,
      quotes: quotes.map((quote) => safeSporeQuote(quote)),
    };
  });

  app.get("/public/v1/admin/operations", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply, ["owner", "admin", "operator"])) return;
    const snapshot = (await publicSnapshot(store, scheduler, hub, mobileHub, activationManager, {
      activationProgressForModel, activationStatusMessageForModel, activationIncidentForModel,
    }, runtimeVersion, coordinatorBuildIdentity));
    const releases: Array<{ channel: string; platform: string; arch: string; manifestId: string; sequence: number }> = [];
    if (componentReleases) {
      for (const channel of ["dev", "stable"] as const) for (const platform of ["any", "win32", "linux", "darwin"] as const) {
        for (const arch of ["any", "x64", "arm64"] as const) {
          const manifest = await componentReleases.readPublishedManifest({ channel, platform, arch }, { verifyArtifacts: false }).catch(() => null);
          if (manifest) releases.push({ channel, platform, arch, manifestId: manifest.manifestId, sequence: manifest.sequence });
        }
      }
    }
    return {
      capturedAt: new Date().toISOString(),
      incidents: snapshot.requestedModels.flatMap((model) => model.activationIncident ? [{ modelId: model.id, incident: model.activationIncident }] : []),
      releases: { configured: componentReleases !== null, items: releases },
      certifications: { configured: modelCertifications !== null,
        items: (await modelCertifications?.list(100))?.map((certification) => ({ certificationId: certification.certificationId,
          modelFamily: certification.modelFamily, decision: certification.decision, topology: certification.topology.kind,
          platform: certification.hardware.platform, backend: certification.hardware.backend,
          evidenceReceiptId: certification.evidence.receiptId, reviewedAt: certification.review.reviewedAt,
          expiresAt: certification.expiresAt })) ?? [],
        blocker: modelCertifications ? null : "durable_model_certification_registry_not_configured" },
      receipts: (await executionReceipts.listRecent(20)).map((receipt) => ({ receiptId: receipt.receiptId, jobId: receipt.jobId,
        routeClass: receipt.routeClass, recoveryMode: receipt.recovery.mode, traceDigest: receipt.networkTraceDigest,
        completedAt: receipt.completedAt })),
    };
  });

  app.put("/public/v1/admin/model-certifications", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply, ["owner", "admin"])) return;
    if (!modelCertifications) return reply.code(503).send({ error: { code: "model_certification_registry_not_configured" } });
    try {
      const published = (await modelCertifications.publish(request.body));
      return reply.code(published.alreadyPublished ? 200 : 201).send({ data: published });
    } catch (error) {
      return reply.code(400).send({ error: { code: "model_certification_rejected",
        message: error instanceof Error ? error.message : "model_certification_rejected" } });
    }
  });

  const supportOmniRoute = config.supportAssistantOmniRoute;
  const supportProvider = supportOmniRoute ? "omniroute" : "mycellios-network";
  const availableNetworkSupportModels = async (): Promise<string[]> =>
    (await benchmarkableActiveModelIds()).sort((left, right) => left.localeCompare(right));

  const supportRuntimeSettings = <T extends { modelId: string | null }>(settings: T): T =>
    supportOmniRoute ? { ...settings, modelId: SUPPORT_OMNIROUTE_MODEL } : settings;

  const availableSupportAssistantModels = async (): Promise<string[]> => supportOmniRoute
    ? supportOmniRoute.apiKey && supportOmniRoute.origin ? [SUPPORT_OMNIROUTE_MODEL] : []
    : availableNetworkSupportModels();

  const publicSupportAssistantConfig = async () => {
    const settings = supportRuntimeSettings(await store.getSupportAssistantSettings());
    const availableModels = await availableSupportAssistantModels();
    const selectedModel = resolveSupportAssistantModel(settings, availableModels);
    return {
      enabled: settings.enabled,
      available: settings.enabled && selectedModel !== null,
      provider: supportProvider,
      configuredModel: settings.modelId,
      selectedModel,
      availableModels,
      welcomeMessage: settings.welcomeMessage,
      suggestions: settings.suggestions,
      allowDeviceControl: settings.allowDeviceControl,
      updatedAt: settings.updatedAt ? new Date(settings.updatedAt).toISOString() : null,
    };
  };

  app.get("/public/v1/assistant/config", async () => (await publicSupportAssistantConfig()));

  app.get("/public/v1/admin/fleet-contribution", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply)) return;
    return (await fleetContribution.status());
  });

  app.post("/public/v1/admin/fleet-contribution", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply)) return;
    const body = z.object({ enabled: z.boolean() }).strict().parse(request.body);
    return fleetContribution.setAll(body.enabled);
  });

  app.get("/public/v1/admin/assistant", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply)) return;
    return {
      settings: supportRuntimeSettings(await store.getSupportAssistantSettings()),
      runtime: await publicSupportAssistantConfig(),
    };
  });

  app.put("/public/v1/admin/assistant", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply)) return;
    const body = supportAssistantSettingsUpdateSchema.parse(request.body);
    const permittedModels = supportOmniRoute ? [SUPPORT_OMNIROUTE_MODEL] : await availableNetworkSupportModels();
    if (body.modelId && !permittedModels.includes(body.modelId)) {
      return reply.code(409).send({
        error: {
          code: "assistant_model_not_available",
          message: supportOmniRoute
            ? `The support deployment only permits ${SUPPORT_OMNIROUTE_MODEL}.`
            : `${body.modelId} is not currently announced by a real mycellios inference node.`,
        },
      });
    }
    const saved = await store.saveSupportAssistantSettings(supportOmniRoute
      ? { ...body, modelId: (await store.getSupportAssistantSettings()).modelId }
      : body);
    return {
      settings: supportRuntimeSettings(saved),
      runtime: await publicSupportAssistantConfig(),
    };
  });

  app.post("/public/v1/assistant/chat", async (request, reply) => {
    const body = supportAssistantChatRequestSchema.parse(request.body);
    if (activeSupportAssistantRequests >= 8) {
      return reply.code(429).send({
        error: {
          code: "assistant_capacity_limited",
          message: "All support assistant slots are busy. Try again shortly.",
        },
      });
    }
    const releaseClientRateLimit = claimSupportAssistantRequest(
      supportAssistantClientRateLimits,
      supportAssistantClientRateKey(request),
      120,
      8,
    );
    if (!releaseClientRateLimit) {
      return reply.code(429).send({
        error: {
          code: "assistant_rate_limited",
          message: "The mycellios assistant is already handling too many requests. Try again shortly.",
        },
      });
    }
    const releaseRateLimit = claimSupportAssistantRequest(
      supportAssistantRateLimits,
      supportAssistantRateKey(request, body.session_id),
    );
    if (!releaseRateLimit) {
      releaseClientRateLimit();
      return reply.code(429).send({
        error: {
          code: "assistant_rate_limited",
          message: "The mycellios assistant is already handling too many requests. Try again shortly.",
        },
      });
    }
    let releaseGlobalRateLimit: (() => void) | null = null;
    activeSupportAssistantRequests += 1;
    try {
      const settings = supportRuntimeSettings(await store.getSupportAssistantSettings());
      if (!settings.enabled) {
        return reply.code(503).send({
          error: {
            code: "assistant_disabled",
            message: "The mycellios assistant is disabled by the network administrator.",
          },
        });
      }
      const availableModels = (await availableSupportAssistantModels());
      const selectedModel = resolveSupportAssistantModel(settings, availableModels);
      if (!selectedModel) {
        return reply.code(503).send({
          error: {
            code: "assistant_model_unavailable",
            message: supportOmniRoute
              ? "The support assistant model is unavailable right now."
              : settings.modelId
              ? `The configured network model ${settings.modelId} is not connected right now.`
              : "No real mycellios network model is available for support right now.",
          },
        });
      }

      releaseGlobalRateLimit = claimSupportAssistantRequest(
        supportAssistantGlobalRateLimits,
        "assistant-global",
        240,
        8,
      );
      if (!releaseGlobalRateLimit) {
        return reply.code(429).send({
          error: {
            code: "assistant_rate_limited",
            message: "The mycellios assistant is already handling too many requests. Try again shortly.",
          },
        });
      }

      const snapshot = (await publicSnapshot(store, scheduler, hub, mobileHub, activationManager, {
        activationProgressForModel,
        activationStatusMessageForModel,
        activationIncidentForModel,
      }, runtimeVersion, coordinatorBuildIdentity));
      const parsed = {
        model: selectedModel,
        messages: buildSupportAssistantMessages(
          settings,
          {
            registeredNodes: snapshot.summary.registered,
            connectedNodes: snapshot.summary.connected,
            offeredMemoryGb: snapshot.summary.offeredVramMb / 1_024,
            availableModels: supportOmniRoute ? await availableNetworkSupportModels() : availableModels,
            requestedModels: snapshot.requestedModels.map((model) => ({
              id: model.id,
              status: model.status,
            })),
          },
          body.messages,
          supportOmniRoute
            ? { provider: supportProvider }
            : { ...(body.page ? { page: body.page } : {}), ...(body.platform ? { platform: body.platform } : {}) },
        ),
        stream: true,
        max_tokens: settings.maxOutputTokens,
        temperature: settings.temperature,
        top_p: 1,
        workload_class: "interactive",
        session_id: `support-${body.session_id}`,
        deadline_ms: Math.min(config.requestTimeoutMs, 180_000),
      } satisfies ChatCompletionRequest;

      (await apiAccess.assertSessionAccess(null, parsed.session_id));
      if (supportOmniRoute) {
        const { apiKey, origin } = supportOmniRoute;
        if (!apiKey || !origin) return reply.code(503).send({
          error: { code: "assistant_model_unavailable", message: "The support assistant model is unavailable right now." },
        });
        await streamOmniRouteSupport(reply, parsed, apiKey, origin);
        return;
      }
      const supersededJobId = (await service.cancelMatchingActiveSession(parsed, parsed.session_id));
      if (supersededJobId) {
        await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 1_000));
      }
      if (!(await service.hasCapacity(parsed, parsed.session_id))) {
        await waitForChatCapacity(service, parsed, parsed.session_id, 30_000, reply.raw);
      }
      if (reply.raw.destroyed) return;
      (await apiAccess.assertSessionAccess(null, parsed.session_id));
      const handle = (await service.submit(parsed, parsed.session_id));
      const conversationId = (await store.startInferenceConversation(
        handle.sessionId,
        parsed.model,
        parsed.messages,
      ));
      reply.header("x-network-request-id", handle.jobId);
      reply.header("x-network-session-id", handle.sessionId);
      reply.header("x-mycellios-assistant-provider", "mycellios-network");
      reply.header("x-mycellios-assistant-model", selectedModel);
      reply.hijack();
      reply.raw.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
        "x-network-request-id": handle.jobId,
        "x-network-session-id": handle.sessionId,
        "x-mycellios-assistant-provider": "mycellios-network",
        "x-mycellios-assistant-model": selectedModel,
      });

      let finished = false;
      let streamedText = "";
      let streamedRouteClass: "replica" | "pipeline" = "replica";
      let streamedResult: Extract<JobStreamEvent, { type: "completed" }> | null = null;
      let streamedFailure: Extract<JobStreamEvent, { type: "failed" }> | null = null;
      let streamedRecoveryMode: Extract<JobStreamEvent, { type: "progress" }>["recoveryMode"];
      reply.raw.once("close", () => background.run("server:4000", async () => {
        if (!finished) (await service.cancel(handle.jobId));
      }, "reply.raw.once"));
      const heartbeatTimer = setInterval(() => {
        if (!reply.raw.destroyed && !reply.raw.writableEnded) {
          reply.raw.write(`: mycellios-assistant-heartbeat ${Date.now()}\n\n`);
        }
      }, 10_000);
      heartbeatTimer.unref();
      try {
        for await (const event of handle.events) {
          if (event.type === "accepted") streamedRouteClass = event.route.routeClass;
          if (event.type === "token") streamedText += event.token.text;
          if (event.type === "completed") streamedResult = (await attachExecutionReceipt(event, parsed.model, streamedRouteClass));
          if (event.type === "failed") streamedFailure = event;
          if (event.type === "progress" && event.recoveryMode) streamedRecoveryMode = event.recoveryMode;
          writeMycelliosEvent(reply.raw, streamedResult && event.type === "completed" ? streamedResult : event, parsed.model, handle.jobId);
        }
      } finally {
        clearInterval(heartbeatTimer);
      }
      finished = true;
      (await store.appendInferenceMessage({
        conversationId,
        jobId: handle.jobId,
        role: "assistant",
        content: streamedResult?.result.text ?? streamedText,
        status: streamedFailure ? "failed" : "completed",
        inputTokens: streamedResult?.result.metrics.inputTokens ?? null,
        outputTokens: streamedResult?.result.metrics.outputTokens ?? null,
        routeClass: streamedRouteClass,
        latencyMs: streamedResult?.result.metrics.activeMs ?? null,
        metadata: streamedFailure
          ? { failure_code: streamedFailure.code, failure_message: streamedFailure.message, assistant: true }
          : {
              finish_reason: streamedResult?.result.finishReason ?? null,
              assistant: true,
              provider: "mycellios-network",
              recovery_mode: streamedResult?.result.recovery?.mode ?? streamedRecoveryMode ?? "none",
              recovery_attempts: streamedResult?.result.recovery?.attempts ?? 1,
              replayed_token_events: streamedResult?.result.recovery?.replayedTokenEvents ?? 0,
              execution_receipt_id: streamedResult?.result.executionReceiptId ?? null,
              execution_privacy: streamedResult?.result.privacy ?? null,
            },
      }));
      void persistence?.flush();
      reply.raw.write("data: [DONE]\n\n");
      reply.raw.end();
      return;
    } finally {
      activeSupportAssistantRequests = Math.max(0, activeSupportAssistantRequests - 1);
      releaseRateLimit();
      releaseClientRateLimit();
      releaseGlobalRateLimit?.();
    }
  });

  app.get("/public/v1/huggingface-models", async (request, reply) => {
    const { q, cursor, sort, limit } = huggingFaceModelSearchSchema.parse(request.query);
    if (activePublicCatalogRequests >= 8) {
      return reply.code(429).send({
        error: {
          code: "catalog_capacity_limited",
          message: "The public model catalog is busy. Try again shortly.",
        },
      });
    }
    const releaseRateLimit = claimPublicCatalogRequest(
      publicCatalogRateLimits,
      publicCatalogRateKey(request),
    );
    if (!releaseRateLimit) {
      return reply.code(429).send({
        error: {
          code: "catalog_rate_limited",
          message: "Too many model catalog requests. Try again shortly.",
        },
      });
    }
    activePublicCatalogRequests += 1;
    try {
      return await searchHubModelCatalog(q, fetch, { ...(cursor ? { cursor } : {}), sort, limit });
    } catch (error) {
      return reply.code(502).send({
        error: {
          code: "huggingface_catalog_unavailable",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    } finally {
      activePublicCatalogRequests = Math.max(0, activePublicCatalogRequests - 1);
      releaseRateLimit();
    }
  });

  app.post("/public/v1/requested-models", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply)) return;
    const body = requestedModelCreateSchema.parse(request.body);
    automaticActivationRetryState.delete(body.id);
    const stored = (await store.upsertRequestedModel({
      id: body.id,
      source: body.source,
      revision: body.revision,
      contextTokens: body.contextTokens,
      minimumNodes: body.minimumNodes,
      autoActivate: body.autoActivate,
    }));
    (await deploymentController.ensureModel(stored));
    (await deploymentController.setDesiredState(
      stored.id,
      stored.autoActivate ? "active" : "inactive",
    ));
    await refreshCapacity(stored);
    (await reconcileRequestedModels());
    const snapshot = (await publicSnapshot(store, scheduler, hub, mobileHub, activationManager, {
      activationProgressForModel,
      activationStatusMessageForModel,
      activationIncidentForModel,
    }, runtimeVersion, coordinatorBuildIdentity));
    return reply.code(201).send({
      model: snapshot.requestedModels.find((model) => model.id === stored.id),
    });
  });

  app.delete("/public/v1/requested-models/:modelId", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply)) return;
    const { modelId } = requestedModelParamsSchema.parse(request.params);
    if (!(await store.getRequestedModel(modelId))) {
      return reply.code(404).send({ error: { code: "requested_model_not_found" } });
    }
    (await deploymentController.setDesiredState(modelId, "inactive"));
    const deactivation = (await deploymentController.claimOperation(modelId, "deactivate", {
      leaseMs: 60_000,
    }));
    await activationManager?.deactivate(modelId);
    (await deploymentController.releaseRoutesForModel(modelId));
    if (deactivation) (await deploymentController.completeOperation(deactivation.id, "inactive"));
    (await store.removeRequestedModel(modelId));
    automaticActivationRetryState.delete(modelId);
    automaticRepairState.delete(modelId);
    automaticRepairInFlight.delete(modelId);
    return { removed: true, modelId };
  });

  app.get("/public/v1/requested-models/:modelId/timeline", async (request, reply) => {
    const { modelId } = requestedModelParamsSchema.parse(request.params);
    const timeline = (await deploymentController.timeline(modelId));
    if (!timeline) {
      return reply.code(404).send({ error: { code: "requested_model_not_found" } });
    }
    return { data: timeline };
  });

  app.get("/internal/v1/model-activation-requests", async () => {
    (await reconcileRequestedModels());
    return {
      data: (await store.listRequestedModels())
        .filter((model) => model.activationRequestedAt !== null)
        .map((model) => ({
          id: model.id,
          source: model.source,
          revision: model.revision,
          contextTokens: model.contextTokens,
          minimumNodes: model.minimumNodes,
          profile: model.profile,
          requestedAt: new Date(model.activationRequestedAt!).toISOString(),
        })),
    };
  });

  const benchmarkHistoryResponse = async () => {
    const localRuns = loadBenchmarkRuns(benchmarkWorkspace, benchmarkHistoryDirectory);
    let remoteRuns: typeof localRuns = [];
    if (persistence) {
      try {
        remoteRuns = await persistence.readBenchmarkRuns();
      } catch (error) {
        app.log.warn(
          { error: error instanceof Error ? error.message : String(error) },
          "Supabase benchmark history could not be read; serving the local durable copy",
        );
      }
    }
    const byId = new Map([...remoteRuns, ...localRuns].map((run) => [run.runId, run]));
    return {
      runs: [...byId.values()]
        .sort((left, right) => right.finishedAt.localeCompare(left.finishedAt)),
    };
  };

  app.get("/public/v1/benchmarks", async () => benchmarkHistoryResponse());

  app.get("/local/v1/benchmarks", async (request, reply) => {
    if (!isTrustedLocalRequest(request)) {
      return reply.code(403).send({
        error: { code: "local_access_required", message: "Benchmark history is available on the coordinator host only." },
      });
    }
    return benchmarkHistoryResponse();
  });

  app.get("/public/v1/history", async (request, reply) => {
    reply.header("Access-Control-Allow-Origin", "*");
    const { range } = z.object({
      range: z.enum(["24h", "7d", "30d", "90d"]).default("24h"),
    }).parse(request.query);
    const now = Date.now();
    (await captureNetworkTelemetry(now));
    const since = now - networkHistoryRanges[range] * 60 * 60_000;
    return networkHistoryResponse((await store.listNetworkTelemetrySamples(since)), now, range);
  });

  app.post("/local/v1/benchmarks/run", async (request, reply) => {
    if (!isTrustedLocalRequest(request)) {
      return reply.code(403).send({
        error: { code: "local_access_required", message: "Benchmarks can only be started on the coordinator host." },
      });
    }
    if (benchmarkRunInFlight) {
      return reply.code(409).send({
        error: { code: "benchmark_in_progress", message: "A real benchmark is already running." },
      });
    }
    const body = benchmarkRunRequestSchema.parse(request.body ?? {});
    if (body.version !== undefined && body.version !== runtimeVersion) {
      return reply.code(409).send({
        error: {
          code: "benchmark_version_mismatch",
          message:
            `La versión solicitada ${body.version} no coincide con el runtime real ${runtimeVersion}.`,
        },
      });
    }
    const activeModelIds = (await benchmarkableActiveModelIds());
    const modelId = body.model ?? activeModelIds[0];
    if (!modelId || !activeModelIds.includes(modelId)) {
      return reply.code(409).send({
        error: {
          code: "benchmark_model_unavailable",
          message: body.model
            ? `El modelo ${body.model} no está activo; no se ha generado ningún dato.`
            : "No hay ningún modelo activo para medir; no se ha generado ningún dato.",
        },
      });
    }
    const activation = (await currentBenchmarkActivations()).find(
      (candidate) => candidate.modelId === modelId,
    );
    if (!activation) {
      return reply.code(409).send({
        error: {
          code: "benchmark_activation_unsealed",
          message:
            "El modelo está activo, pero su cohorte de build declarada no coincide de forma estable con el coordinador.",
        },
      });
    }
    benchmarkRunInFlight = startCoordinatorBenchmark(
      (await benchmarkTargetForModel(modelId)),
      "manual",
      {
        ...(body.label ? { label: body.label } : {}),
        activation,
      },
    );
    try {
      const result = await benchmarkRunInFlight;
      return { run: result.run };
    } catch (error) {
      return reply.code(503).send({
        error: {
          code: "benchmark_unavailable",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    } finally {
      benchmarkRunInFlight = null;
      drainAutomaticBenchmarkQueue();
    }
  });

  app.delete("/public/v1/workers/:workerId", async (request, reply) => {
    // Evicting a worker takes capacity out of the shared network, so it needs
    // the same authorization as any other mutation of shared state.
    if (!await authorizeAdministrativeMutation(request, reply)) return;
    const { workerId } = workerIdParamsSchema.parse(request.params);
    const removed = (await hub.removeWorker(workerId)) || mobileHub.removeWorker(workerId);
    if (!removed) return reply.code(404).send({ error: { code: "worker_not_found" } });
    return { removed: true, workerId };
  });

  app.post("/public/v1/workers/clear-offline", async (request, reply) => {
    if (!await authorizeAdministrativeMutation(request, reply)) return;
    return {
      removed: (await store.deregisterOfflineWorkers()) + mobileHub.removeOfflineWorkers(),
    };
  });

  app.post("/internal/v1/workers/admission-challenge", async (request, reply) => {
    const challenge = workerAdmissionChallengeRequestSchema.parse(request.body);
    try {
      return workerAdmission.issue(challenge);
    } catch (error) {
      if (!(error instanceof WorkerAdmissionError)) throw error;
      return reply.code(error.statusCode).send({
        error: { code: error.code, message: error.message },
      });
    }
  });

  app.post("/internal/v1/nodes/enrollments/redeem", async (request, reply) => {
    const input = nodeEnrollmentRedeemSchema.parse(request.body);
    let fingerprint: string;
    try {
      fingerprint = workerAdmissionPublicKeyFingerprint(input.publicKey);
    } catch (error) {
      if (!(error instanceof WorkerAdmissionError)) throw error;
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    }
    const consumed = (await nodeEnrollments.consume({
      enrollmentToken: input.enrollmentToken,
      nonce: input.nonce,
      identityKind: input.identity.kind === "browser" ? "cell" : input.identity.kind,
      identityId: input.identity.id,
      publicKeyFingerprint: fingerprint as `sha256:${string}`,
    }));
    if (consumed.state !== "consumed") {
      const status = consumed.state === "unknown" ? 404
        : consumed.state === "already-consumed" ? 409
          : consumed.state === "expired" ? 410
            : 401;
      return reply.code(status).send({ error: { code: `node_enrollment_${consumed.state}` } });
    }
    return reply.code(200).send({
      enrollmentId: consumed.enrollmentId,
      accountId: consumed.accountId,
      identity: input.identity,
      credentialFingerprint: fingerprint,
    });
  });

  app.get("/internal/v1/nodes/:identityId/commands", async (request, reply) => {
    const { identityId } = z.object({ identityId: z.string().min(1).max(256) }).strict().parse(request.params);
    if (workerSessionPrincipals.get(request) !== identityId) return reply.code(401).send({ error: { code: "worker_session_required" } });
    const query = z.object({ generation: z.coerce.number().int().positive(), limit: z.coerce.number().int().min(1).max(256).default(32) }).parse(request.query);
    const ownership = (await database.getNodeOwnership("device", identityId));
    if (!ownership || ownership.status !== "active" || ownership.generation !== query.generation) {
      return reply.code(409).send({ error: { code: "node_generation_mismatch" } });
    }
    return { object: "list", data: (await nodeCommands.pull(identityId, query.generation, query.limit)) };
  });

  app.post("/internal/v1/nodes/:identityId/commands/results", async (request, reply) => {
    const { identityId } = z.object({ identityId: z.string().min(1).max(256) }).strict().parse(request.params);
    if (workerSessionPrincipals.get(request) !== identityId) return reply.code(401).send({ error: { code: "worker_session_required" } });
    const result = nodeCommandResultSchema.parse(request.body);
    if (result.nodeId !== identityId) return reply.code(403).send({ error: { code: "node_command_result_wrong_node" } });
    try {
      const recorded = (await nodeCommands.recordResult(result));
      reply.header("x-mycellios-node-event-cursor", (await nodeCommands.latestCursor(identityId)));
      return reply.code(200).send(recorded);
    } catch (error) {
      const code = error instanceof Error ? error.message : "node_command_result_invalid";
      return reply.code(code.endsWith("conflict") ? 409 : 400).send({ error: { code } });
    }
  });

  app.post("/internal/v1/workers/credential-rotation-challenge", async (request, reply) => {
    const rotation = workerCredentialRotationChallengeRequestSchema.parse(request.body);
    try {
      return (await workerAdmission.issueRotation(rotation));
    } catch (error) {
      if (!(error instanceof WorkerAdmissionError)) throw error;
      return reply.code(error.statusCode).send({
        error: { code: error.code, message: error.message },
      });
    }
  });

  app.post("/internal/v1/workers/credential-rotation", async (request, reply) => {
    const rotation = z.object({
      identity: workerAdmissionIdentitySchema,
      proof: workerCredentialRotationProofSchema,
    }).strict().parse(request.body);
    try {
      return (await workerAdmission.verifyRotation(rotation));
    } catch (error) {
      if (!(error instanceof WorkerAdmissionError)) throw error;
      return reply.code(error.statusCode).send({
        error: { code: error.code, message: error.message },
      });
    }
  });

  app.post("/internal/v1/workers/register", async (request, reply) => {
    const registration = workerRegistrationSchema.parse(request.body);
    // Also cover the local legacy path, which does not request an admission challenge.
    if (registration.identity && isSaladGroupNode(registration.identity.id)) {
      return reply.code(403).send({ error: { code: "node_group_managed" } });
    }
    if (
      !config.allowDevelopmentAdapters
      && registration.capabilities.deployments.some(
        (deployment) => deployment.adapter === "mock",
      )
    ) {
      return reply.code(400).send({
        error: {
          code: "development_adapter_not_allowed",
          message: "Production coordinators accept native Mycellios deployments only.",
        },
      });
    }
    const protocol = registration.protocol ?? {
      min: WORKER_PROTOCOL_MIN,
      max: WORKER_PROTOCOL_MAX,
    };
    let admission:
      | {
        protocolVersion: number;
        credentialFingerprint?: string;
        enrollment: "enrolled" | "accepted" | "local-legacy";
      };
    if (registration.admission) {
      if (!registration.identity) {
        return reply.code(400).send({
          error: {
            code: "worker_admission_identity_required",
            message: "Signed worker admission requires a stable device identity.",
          },
        });
      }
      // New unowned cells would escape per-owner limits and expulsion (D8).
      const bearer = parseBearerToken(request.headers.authorization);
      const fromOperator = Boolean(config.networkToken && bearer && constantTimeEqual(bearer, config.networkToken));
      if (registration.identity.kind === "cell" && (await nodeOwnerPolicy.refusesNewCell(registration.identity.id, fromOperator))) {
        return reply.code(403).send({ error: { code: "worker_cell_enrollment_required", message: "A new cell identity must be enrolled by an account." } });
      }
      let verified;
      try {
        verified = (await workerAdmission.verify({
          identity: registration.identity,
          registrationDigest: workerRegistrationDigest({
            identity: registration.identity,
            capabilities: registration.capabilities,
            protocol,
          }),
          proof: registration.admission,
        }));
      } catch (error) {
        if (!(error instanceof WorkerAdmissionError)) throw error;
        return reply.code(error.statusCode).send({
          error: { code: error.code, message: error.message },
        });
      }
      admission = {
        protocolVersion: verified.protocolVersion,
        credentialFingerprint: verified.credentialFingerprint,
        enrollment: verified.enrollment,
      };
    } else {
      if (!isTrustedLocalRequest(request)) {
        return reply.code(401).send({
          error: {
            code: "worker_admission_required",
            message: "Remote workers must prove a stable signed device identity.",
          },
        });
      }
      admission = {
        protocolVersion: selectWorkerProtocolVersion(protocol),
        enrollment: "local-legacy",
      };
    }
    const worker = (await store.registerWorker({
      ...(registration.identity ? { identity: registration.identity } : {}),
      capabilities: stripWorkerDeclaredEvidence(registration.capabilities),
    }));
    const workerSessionToken = config.networkToken
      && registration.identity
      && admission.credentialFingerprint
      ? issueWorkerSessionToken(config.networkToken, {
          workerId: worker.id,
          identityKind: registration.identity.kind,
          identityId: registration.identity.id,
          credentialFingerprint: admission.credentialFingerprint,
        })
      : undefined;
    const nodeOwnership = registration.identity?.kind === "device"
      ? (await database.getNodeOwnership("device", registration.identity.id))
      : null;
    return reply.header("x-mycellios-host-memory-observation", "1").header(SEALED_LEASES_HEADER, "1").code(201).send({
      workerId: worker.id,
      protocolVersion: admission.protocolVersion,
      ...(admission.credentialFingerprint
        ? { credentialFingerprint: admission.credentialFingerprint }
        : {}),
      ...(workerSessionToken ? { workerSessionToken } : {}),
      // Desktop 0.2.70 strictly parses this response and predates nodeGeneration.
      ...(nodeOwnership?.status === "active" && registration.capabilities.agentVersion !== "0.2.70"
        ? { nodeGeneration: nodeOwnership.generation }
        : {}),
      enrollment: admission.enrollment,
    });
  });

  app.get("/internal/v1/workers", async () => ({
    data: [
      ...await Promise.all((await store.listWorkers()).filter((worker) => storedWorkerIsVisible(worker, hub)).map(async (worker) => ({
      id: worker.id,
      status: worker.status,
      connected: hub.isConnected(worker.id),
      authenticatedSessionId: hub.currentWorkerSessionId(worker.id),
      region: worker.capabilities.region,
      agentVersion: worker.capabilities.agentVersion,
      buildIdentity: worker.capabilities.buildIdentity,
      offeredVramMb: worker.capabilities.gpus.reduce((sum, gpu) => sum + gpu.offeredVramMb, 0),
      ownerAccountId: await activeNodeOwnerAccountId(store, worker), // qualification watch: owner-bound memory embeddings
      gpus: worker.capabilities.gpus,
      deployments: worker.capabilities.deployments,
      executionNodeId: worker.capabilities.distributedExecutor?.nodeId,
      computeMode: worker.capabilities.distributedExecutor?.computeMode,
      acceleration: worker.capabilities.distributedExecutor?.acceleration,
      isolation: worker.capabilities.distributedExecutor?.isolation,
      physicalIdentity: worker.capabilities.distributedExecutor?.physicalIdentity,
      reliability: worker.reliability,
      jobsCompleted: worker.jobsCompleted,
      lastSeenAt: new Date(worker.lastSeenAt).toISOString(),
      kind: storedWorkerKind(worker),
      }))),
      ...mobileHub.listWorkers().map((worker) => ({ ...mobileDashboardWorker(worker), kind: "browser" as const })),
    ],
  }));

  app.get("/public/v1/worker-credentials", async (request, reply) => {
    if (!(await authorizeAdministrativeMutation(request, reply))) return;
    return {
      data: (await database.listWorkerAdmissionCredentials()).map((credential) => ({
        ...admissionCredentialSummary(credential),
        createdAt: new Date(credential.createdAt).toISOString(),
        updatedAt: new Date(credential.updatedAt).toISOString(),
        lastSeenAt: new Date(credential.lastSeenAt).toISOString(),
        revokedAt: credential.revokedAt === null
          ? null
          : new Date(credential.revokedAt).toISOString(),
        revocationReason: credential.revocationReason,
      })),
    };
  });

  app.post(
    "/public/v1/worker-credentials/:identityKind/:identityId/revoke",
    async (request, reply) => {
      if (!(await authorizeAdministrativeMutation(request, reply))) return;
      const params = z.object({
        identityKind: z.enum(["device", "cell", "browser"]),
        identityId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
      }).strict().parse(request.params);
      const body = z.object({
        expectedFingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/),
        reason: z.string().trim().min(3).max(300),
      }).strict().parse(request.body);
      const result = (await database.revokeWorkerAdmissionCredential({
        ...params,
        ...body,
      }));
      if (result.state === "not_found") {
        return reply.code(404).send({
          error: { code: "worker_credential_unknown" },
        });
      }
      if (result.state === "fingerprint_mismatch") {
        return reply.code(409).send({
          error: {
            code: "worker_credential_changed",
            message: "The worker credential changed before revocation was applied.",
          },
        });
      }
      if (!result.credential) throw new Error("worker_revocation_credential_missing");
      const revokedCredential = result.credential;
      let disconnected = 0;
      if (params.identityKind === "browser") {
        for (const worker of mobileHub.listWorkers()) {
          if (worker.clientId === params.identityId && mobileHub.removeWorker(worker.id)) {
            disconnected += 1;
          }
        }
      } else {
        for (const worker of (await store.listWorkers())) {
          if (
            worker.identityKind === params.identityKind
            && worker.identityId === params.identityId
            && (await hub.removeWorker(worker.id))
          ) {
            disconnected += 1;
          }
        }
      }
      return {
        state: result.state,
        disconnected,
        credential: {
          ...admissionCredentialSummary(revokedCredential),
          revokedAt: revokedCredential.revokedAt === null
            ? null
            : new Date(revokedCredential.revokedAt).toISOString(),
          revocationReason: revokedCredential.revocationReason,
        },
      };
    },
  );

  app.get("/v1/models", async request => {
    const models = await scheduler.listAvailableModels({ connectedWorkerIds: hub.connectedWorkerIds() }, config);
    const catalog = await mycelliosModelCatalog(models, economicLedger, managedGateway, browserInference);
    const principal = apiAccessEnabled ? principalFor(request) : { kind: "system" as const };
    return { ...catalog, data: await visibleModels(catalog.data, principal.kind === "system" ? null : principal.userId, managedGateway?.vastConsent, config.eventDemo?.model) };
  });

  const settleCompletedInference = createInferenceSettlement({
    economicLedger, creditWallet, physicalContributionEvidence, store, hub, logger: app.log,
  });

  app.post("/v1/chat/completions", vastBodyLimits(2 << 20), async (request, reply) => {
    if (isManagedModel(request.body)) {
      if (!managedGateway) throw new ApiAccessError("managed_provider_unavailable", "This managed Mycellios model is unavailable.", 503);
      return await managedGateway.chat(request, reply, principalFor(request));
    }
    const parsed = parseChatRequest(request.body, config.modelRequestTimeoutsMs);
    const fundingError = missingSpeechFunding(parsed.model, request.headers["x-mycellios-funding"]);
    if (fundingError) return reply.code(400).send({ error: fundingError });
    const principal: ApiRequestPrincipal = apiAccessEnabled
      ? principalFor(request)
      : { kind: "system" };
    if (principal.kind !== "system") (await apiAccess.assertSessionAccess(principal.userId, parsed.session_id));
    // A dispersion group belongs to its caller: another account cannot exhaust it.
    const caller = principal.kind === "system" ? "system" : principal.userId;
    if (parsed.dispersion) parsed.dispersion = { group: createHash("sha256").update(`${caller}:${parsed.dispersion.group}`).digest("hex") };
    const idempotencyKey = (await resolveChatIdempotencyKey(service, parsed, request.headers["idempotency-key"], principal));
    const supersededJobId = idempotencyKey ? null : (await service.cancelMatchingActiveSession(parsed, parsed.session_id));
    if (supersededJobId) {
      app.log.warn({
        supersededJobId,
        sessionId: parsed.session_id,
        model: parsed.model,
      }, "replacing an interrupted identical chat request after client reconnection");
      // Give the cell worker time to process task.cancel and publish its freed
      // slot before the replacement lease is offered on the same socket.
      await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 1_000));
    }
    if (parsed.stream && !automaticBenchmarkPriority.running(parsed.model)
        && !(await service.hasCapacity(parsed, parsed.session_id))) {
      await waitForChatCapacity(service, parsed, parsed.session_id, 45_000, reply.raw);
    }
    if (reply.raw.destroyed) return;
    if (principal.kind !== "system") (await apiAccess.assertSessionAccess(principal.userId, parsed.session_id));
    const { funded, usage } = await beginContributionUsage({
      mode: request.headers["x-mycellios-funding"], principal, api: apiAccess,
      wallet: creditWallet, request: parsed, idempotencyKey,
      onClose: (release) => { reply.raw.once("close", release); },
    });
    if (usage) {
      reply.header("x-ratelimit-limit", usage.rateLimit.limit);
      reply.header("x-ratelimit-remaining", usage.rateLimit.remaining);
      reply.header("x-ratelimit-reset", Math.ceil(usage.rateLimit.resetAt / 1_000));
      reply.header("x-token-balance", usage.remainingTokens);
    }
    const foreground = parsed.workload_class === "benchmark" ? null
      : (await automaticBenchmarkPriority.beginForeground(parsed.model, (await store.listNonterminalJobs()), async id => (await service.cancel(id))));
    if (foreground) {
      reply.raw.once("finish", foreground.release);
      reply.raw.once("close", foreground.release);
    }
    try {
      if (foreground) await waitForBenchmarkCancellation(hub, foreground.leases);
      if ((foreground?.interrupted ?? 0) > 0 && !(await service.hasCapacity(parsed, parsed.session_id))) {
        await waitForChatCapacity(service, parsed, parsed.session_id, 45_000, reply.raw);
      }
      if (principal.kind !== "system") (await apiAccess.assertSessionAccess(principal.userId, parsed.session_id));
    } catch (error) {
      if (usage) (await apiAccess.failUsage(usage.id, "admission_failed"));
      throw error;
    }
    let handle: Awaited<ReturnType<MeshService["submit"]>>;
    try {
      handle = (await service.submit(parsed, parsed.session_id, idempotencyKey, undefined, { requireSettlementEvidence: funded, splitMemoryEmbedding: !parsed.stream, ownerAccountId: principal.kind === "system" ? null : principal.userId }));
    } catch (error) {
      if (usage) (await apiAccess.failUsage(usage.id, "submission_failed"));
      throw error;
    }
    if (!parsed.stream) reply.raw.once("close", () => background.run("server:4781", async () => (await service.cancel(handle.jobId)), "reply.raw.once"));
    if (usage) (await apiAccess.attachJob(usage.id, handle.jobId, handle.sessionId));
    if (funded && usage && creditWallet) {
      try { await creditWallet.attach(usage.id, handle.jobId); }
      catch {
        await creditWallet.release(usage.id);
        await apiAccess.failUsage(usage.id, "contribution_credit_binding_failed");
        await service.cancel(handle.jobId);
        throw new MeshServiceError("contribution_credit_binding_failed", "The credit reservation could not be bound.", 409);
      }
    }
    const conversationId = (await store.startInferenceConversation(
      handle.sessionId,
      parsed.model,
      isTranscriptionModel(parsed.model) ? [] : parsed.messages,
    ));
    reply.header("x-network-request-id", handle.jobId);
    reply.header("x-network-session-id", handle.sessionId);

    if (parsed.stream) {
      reply.hijack();
      reply.raw.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
        "x-network-request-id": handle.jobId,
        "x-network-session-id": handle.sessionId,
      });
      let finished = false;
      let streamedText = "";
      let streamedRouteClass = "replica";
      let streamedResult: Extract<JobStreamEvent, { type: "completed" }> | null = null;
      let streamedFailure: Extract<JobStreamEvent, { type: "failed" }> | null = null;
      let streamError: unknown = null;
      reply.raw.once("close", () => background.run("server:4807", async () => {
        if (!finished) (await service.cancel(handle.jobId));
      }, "reply.raw.once"));
      const heartbeatTimer = setInterval(() => {
        if (!reply.raw.destroyed && !reply.raw.writableEnded) {
          reply.raw.write(`: mycellios-heartbeat ${Date.now()}\n\n`);
        }
      }, 10_000);
      heartbeatTimer.unref();
      try {
        for await (const event of handle.events) {
          if (event.type === "accepted") streamedRouteClass = event.route.routeClass;
          if (event.type === "token") streamedText += event.token.text;
          if (event.type === "completed") streamedResult = (await attachExecutionReceipt(
            event,
            parsed.model,
            streamedRouteClass as "replica" | "pipeline",
          ));
          if (event.type === "failed") streamedFailure = event;
          writeMycelliosEvent(reply.raw, streamedResult && event.type === "completed" ? streamedResult : event, parsed.model, handle.jobId);
        }
      } catch (error) {
        streamError = error;
      } finally {
        clearInterval(heartbeatTimer);
      }
      finished = true;
      if (usage) {
        if (streamedResult) {
          if (streamedResult.result.networkTrace) (await settleCompletedInference({
            userId: usage.userId, funded,
            jobId: handle.jobId,
            modelId: parsed.model,
            routeClass: streamedRouteClass as "replica" | "pipeline",
            inputTokens: streamedResult.result.metrics.inputTokens,
            outputTokens: streamedResult.result.metrics.outputTokens,
            networkTrace: streamedResult.result.networkTrace,
            recovery: streamedResult.result.recovery ?? { mode: "none", attempts: 1, replayedTokenEvents: 0 },
            executionReceiptId: streamedResult.result.executionReceiptId!,
          }));
          try {
            if (funded && creditWallet) await creditWallet.assertSettled(usage.id);
            await apiAccess.completeUsage(usage.id, streamedResult.result.metrics.inputTokens, streamedResult.result.metrics.outputTokens);
          } catch {
            streamError = new Error("Contribution credit settlement could not be verified.");
            await apiAccess.failUsage(usage.id, "contribution_credit_settlement_failed");
          }
        } else {
          (await apiAccess.failUsage(
            usage.id,
            streamedFailure?.code ?? (streamError ? "stream_failed" : "missing_result"),
          ));
        }
      }
      if (funded && usage && creditWallet) {
        try { await creditWallet.assertSettled(usage.id); }
        catch { streamError = new Error("Contribution credit settlement could not be verified."); }
      }
      (await store.appendInferenceMessage({
        conversationId,
        jobId: handle.jobId,
        role: "assistant",
        content: streamedResult?.result.text ?? streamedText,
        status: streamedFailure || streamError || !streamedResult ? "failed" : "completed",
        inputTokens: streamedResult?.result.metrics.inputTokens ?? null,
        outputTokens: streamedResult?.result.metrics.outputTokens ?? null,
        routeClass: streamedRouteClass,
        latencyMs: streamedResult?.result.metrics.activeMs ?? null,
        metadata: streamedFailure || streamError
          ? {
              failure_code: streamedFailure?.code ?? "stream_failed",
              failure_message: streamedFailure?.message
                ?? (streamError instanceof Error ? streamError.message : String(streamError)),
            }
          : {
              finish_reason: streamedResult?.result.finishReason ?? null,
              execution_trace: streamedResult?.result.networkTrace ?? null,
              execution_recovery: streamedResult?.result.recovery ?? null,
              execution_receipt_id: streamedResult?.result.executionReceiptId ?? null,
              execution_privacy: streamedResult?.result.privacy ?? null,
            },
      }));
      void persistence?.flush();
      if (streamError && !reply.raw.destroyed && !reply.raw.writableEnded) {
        reply.raw.write(`data: ${JSON.stringify({
          error: {
            code: "stream_failed",
            message: streamError instanceof Error ? streamError.message : String(streamError),
          },
        })}\n\n`);
      }
      reply.raw.write("data: [DONE]\n\n");
      reply.raw.end();
      return;
    }

    let result: Extract<JobStreamEvent, { type: "completed" }> | null = null;
    let routeClass: "replica" | "pipeline" = "replica";
    let affinityHit = false;
    try {
      for await (const event of handle.events) {
        if (event.type === "accepted") {
          routeClass = event.route.routeClass;
          affinityHit = event.route.affinityHit;
        }
        if (event.type === "failed") {
          throw new MeshServiceError(event.code, event.message, 502);
        }
        if (event.type === "completed") result = (await withPieceReceipts(event, (part) => attachExecutionReceipt(part, parsed.model, routeClass)));
      }
      if (!result) {
        throw new MeshServiceError("missing_result", "Worker stream ended without a result", 502);
      }
    } catch (error) {
      if (usage) {
        (await apiAccess.failUsage(
          usage.id,
          error instanceof MeshServiceError ? error.code : "inference_failed",
        ));
      }
      throw error;
    }
    if (usage) {
      for (const part of completedParts(result)) if (part.networkTrace) (await settleCompletedInference({
        userId: usage.userId, funded,
        jobId: part.jobId,
        modelId: parsed.model,
        routeClass,
        inputTokens: part.metrics.inputTokens,
        outputTokens: part.metrics.outputTokens,
        networkTrace: part.networkTrace,
        recovery: part.recovery ?? { mode: "none", attempts: 1, replayedTokenEvents: 0 },
        executionReceiptId: part.executionReceiptId!,
      }));
      try {
        if (funded && creditWallet) await creditWallet.assertSettled(usage.id);
        const account = await apiAccess.completeUsage(usage.id, result.result.metrics.inputTokens, result.result.metrics.outputTokens);
        if (account) reply.header("x-token-balance", account.tokenBalance);
      } catch {
        await apiAccess.failUsage(usage.id, "contribution_credit_settlement_failed");
        throw new MeshServiceError("contribution_credit_settlement_failed", "The credit settlement could not be verified.", 502);
      }
    }
    reply.header("x-route-class", routeClass);
    (await store.appendInferenceMessage({
      conversationId,
      jobId: handle.jobId,
      role: "assistant",
      content: result.result.text,
      status: "completed",
      inputTokens: result.result.metrics.inputTokens,
      outputTokens: result.result.metrics.outputTokens,
      routeClass,
      latencyMs: result.result.metrics.activeMs,
      metadata: {
        finish_reason: result.result.finishReason,
        affinity_hit: affinityHit,
        ttft_ms: result.result.metrics.ttftMs,
        reused_kv_tokens: result.result.metrics.reusedKvTokens ?? 0,
        execution_trace: result.result.networkTrace ?? null,
        execution_recovery: result.result.recovery ?? null,
        execution_receipt_id: result.result.executionReceiptId ?? null, ...pieceSummary(result),
        execution_privacy: result.result.privacy ?? null,
      },
    }));
    void persistence?.flush();
    return {
      id: handle.jobId,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1_000),
      model: parsed.model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: result.result.text },
          finish_reason: result.result.finishReason,
        },
      ],
      usage: {
        prompt_tokens: result.result.metrics.inputTokens,
        completion_tokens: result.result.metrics.outputTokens,
        total_tokens: result.result.metrics.inputTokens + result.result.metrics.outputTokens,
      },
      x_network: {
        session_id: handle.sessionId,
        route_class: routeClass,
        affinity_hit: affinityHit,
        reused_kv_tokens: result.result.metrics.reusedKvTokens ?? 0,
        ttft_ms: result.result.metrics.ttftMs,
        active_ms: result.result.metrics.activeMs,
        execution_trace: result.result.networkTrace ?? null,
        recovery_mode: result.result.recovery?.mode ?? "none",
        recovery_attempts: result.result.recovery?.attempts ?? 1,
        replayed_token_events: result.result.recovery?.replayedTokenEvents ?? 0,
        execution_receipt_id: result.result.executionReceiptId ?? null, ...pieceSummary(result),
        trust_policy: result.result.privacy?.trust ?? "default",
        boundary_policy: result.result.privacy?.boundary ?? "trusted-edges",
        pinned_identity_count: result.result.privacy?.pinnedIdentityHashes.length ?? 0,
      },
    };
  });

  app.get("/v1/requests/:jobId", async (request, reply) => {
    const { jobId } = jobIdParamsSchema.parse(request.params);
    const principal = apiAccessEnabled ? principalFor(request) : { kind: "system" as const };
    if (
      principal.kind !== "system"
      && !(await apiAccess.userOwnsJob(principal.userId, jobId))
    ) {
      return reply.code(404).send({ error: { code: "not_found" } });
    }
    const job = (await store.getJob(jobId));
    if (!job) return reply.code(404).send({ error: { code: "not_found" } });
    return {
      id: job.id,
      session_id: job.sessionId,
      model: job.model,
      status: job.status,
      input_tokens: job.inputTokens,
      output_tokens: job.outputTokens,
      failure_code: job.failureCode,
      deadline_at: new Date(job.deadlineAt).toISOString(),
      created_at: new Date(job.createdAt).toISOString(),
      updated_at: new Date(job.updatedAt).toISOString(),
    };
  });

  app.get("/v1/requests/:jobId/receipt", async (request, reply) => {
    const { jobId } = jobIdParamsSchema.parse(request.params);
    const principal = apiAccessEnabled ? principalFor(request) : { kind: "system" as const };
    if (principal.kind !== "system" && !(await apiAccess.userOwnsJob(principal.userId, jobId))) {
      return reply.code(404).send({ error: { code: "not_found" } });
    }
    const receipt = (await executionReceipts.forJob(jobId));
    return receipt ?? reply.code(404).send({ error: { code: "receipt_not_found" } });
  });

  app.get("/v1/requests/:jobId/topology", async (request, reply) => {
    const { jobId } = jobIdParamsSchema.parse(request.params);
    const principal = apiAccessEnabled ? principalFor(request) : { kind: "system" as const };
    if (principal.kind !== "system" && !(await apiAccess.userOwnsJob(principal.userId, jobId))) {
      return reply.code(404).send({ error: { code: "not_found" } });
    }
    const topology = (await executionReceipts.topologyForJob(jobId));
    return topology ?? reply.code(404).send({ error: { code: "topology_not_found" } });
  });

  app.get("/v1/conversations/:sessionId/messages", async (request, reply) => {
    const { sessionId } = z.object({ sessionId: z.string().min(1).max(200) }).parse(request.params);
    const principal = apiAccessEnabled ? principalFor(request) : { kind: "system" as const };
    if (
      principal.kind !== "system"
      && !(await apiAccess.userOwnsSession(principal.userId, sessionId))
    ) {
      return reply.code(404).send({ error: { code: "not_found" } });
    }
    return {
      data: (await store.listInferenceMessages(sessionId)).map((message) => ({
        id: message.id,
        job_id: message.jobId,
        role: message.role,
        content: message.content,
        status: message.status,
        input_tokens: message.inputTokens,
        output_tokens: message.outputTokens,
        route_class: message.routeClass,
        latency_ms: message.latencyMs,
        metadata: message.metadata,
        created_at: new Date(message.createdAt).toISOString(),
      })),
    };
  });

  app.post("/v1/requests/:jobId/cancel", async (request, reply) => {
    const { jobId } = jobIdParamsSchema.parse(request.params);
    const principal = apiAccessEnabled ? principalFor(request) : { kind: "system" as const };
    if (
      principal.kind !== "system"
      && !(await apiAccess.userOwnsJob(principal.userId, jobId))
    ) {
      return reply.code(404).send({ error: { code: "not_found_or_terminal" } });
    }
    if (!(await service.cancel(jobId))) {
      return reply.code(404).send({ error: { code: "not_found_or_terminal" } });
    }
    return reply.code(202).send({ id: jobId, status: "cancelled" });
  });

  const landingAssetsPath = resolveLandingAssetsPath(
    config.landingAssetsPath,
    runtimeMetadata.root,
  );
  const releaseTokenVerifier = options.releaseTokenVerifier ?? verifyGitHubReleaseUploadToken;
  const releaseChunkBodyLimitBytes = options.releaseChunkBodyLimitBytes
    ?? MAX_RELEASE_CHUNK_SIZE_BYTES;
  if (
    !Number.isSafeInteger(releaseChunkBodyLimitBytes)
    || releaseChunkBodyLimitBytes < 1
    || releaseChunkBodyLimitBytes > MAX_RELEASE_CHUNK_SIZE_BYTES
  ) {
    throw new Error("release_chunk_body_limit_invalid");
  }
  const authorizeReleaseMutation = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<GitHubReleaseClaims | null> => {
    const authorization = parseBearerToken(request.headers.authorization);
    if (!authorization) {
      void reply.code(401).send({ error: { code: "release_upload_token_missing" } });
      return null;
    }
    let claims: GitHubReleaseClaims;
    try {
      claims = await releaseTokenVerifier(authorization);
    } catch {
      void reply.code(401).send({ error: { code: "release_upload_token_invalid" } });
      return null;
    }
    if (runtimeRevision === null) {
      void reply.code(503).send({
        error: { code: "release_upload_runtime_revision_unavailable" },
      });
      return null;
    }
    if (!coordinatorBuildIdentity || !releaseTransactions) {
      void reply.code(503).send({
        error: { code: "release_upload_runtime_source_unavailable" },
      });
      return null;
    }
    if (claims.sha !== runtimeRevision) {
      void reply.code(409).send({
        error: { code: "release_upload_revision_mismatch" },
      });
      return null;
    }
    return claims;
  };
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?", 1)[0] ?? request.url;
    if (!path.startsWith("/internal/v1/releases/")) return;
    if (!await authorizeReleaseMutation(request, reply)) return reply;
  });
  app.put(
    "/internal/v1/releases/:channel/:fileName",
    { bodyLimit: releaseChunkBodyLimitBytes },
    async (request, reply) => {
    const params = z.object({
      channel: z.enum(["updates", "downloads"]),
      fileName: z.string().min(1).max(160),
    }).parse(request.params);
    if (!Buffer.isBuffer(request.body)) {
      return reply.code(400).send({ error: { code: "release_chunk_body_invalid" } });
    }
    try {
      const result = await releaseTransactions!.storeChunk({
        identity: parseReleaseTransactionIdentity(request.headers),
        channel: params.channel as ReleaseAssetChannel,
        fileName: params.fileName,
        metadata: parseReleaseChunkMetadata(request.headers),
        body: request.body,
      });
      return reply.code(result.complete ? 201 : 202).send(result);
    } catch (error) {
      return reply.code(400).send({
        error: {
          code: "release_chunk_rejected",
          message: error instanceof Error ? error.message : "release_chunk_rejected",
        },
      });
    }
    },
  );
  app.post(
    "/internal/v1/releases/transactions/:transactionId/commit",
    { bodyLimit: 64 * 1024 },
    async (request, reply) => {
      const { transactionId } = z.object({
        transactionId: z.string().min(16).max(128),
      }).parse(request.params);
      const bodyIdentity = z.object({
        transactionId: z.string(),
      }).passthrough().parse(request.body);
      if (bodyIdentity.transactionId !== transactionId) {
        return reply.code(400).send({
          error: { code: "release_transaction_path_mismatch" },
        });
      }
      try {
        return reply.code(201).send(
          await releaseTransactions!.commit(request.body),
        );
      } catch (error) {
        return reply.code(409).send({
          error: {
            code: "release_commit_rejected",
            message: error instanceof Error ? error.message : "release_commit_rejected",
          },
        });
      }
    },
  );
  app.post(
    "/internal/v1/releases/transactions/:transactionId/rollback",
    async (request, reply) => {
      const { transactionId } = z.object({
        transactionId: z.string().min(16).max(128),
      }).parse(request.params);
      try {
        return reply.send(await releaseTransactions!.rollback(transactionId));
      } catch (error) {
        return reply.code(409).send({
          error: {
            code: "release_rollback_rejected",
            message: error instanceof Error ? error.message : "release_rollback_rejected",
          },
        });
      }
    },
  );
  app.post(
    "/internal/v1/releases/transactions/:transactionId/abort",
    async (request, reply) => {
      const { transactionId } = z.object({
        transactionId: z.string().min(16).max(128),
      }).parse(request.params);
      try {
        return reply.send(await releaseTransactions!.abort(transactionId));
      } catch (error) {
        return reply.code(409).send({
          error: {
            code: "release_abort_rejected",
            message: error instanceof Error ? error.message : "release_abort_rejected",
          },
        });
      }
    },
  );
  const contentHubClient = config.contentHubApiUrl
    ? new ContentHubClient({ baseUrl: config.contentHubApiUrl })
    : null;
  await registerContentHubRoutes(app, {
    client: contentHubClient,
    publicationWebhookSecret: config.publicationWebhookSecret,
    ...(landingAssetsPath
      ? { fallbackSitemapPath: resolve(landingAssetsPath, "sitemap.xml") }
      : {}),
  });
  if (landingAssetsPath) {
    contentSecurityPolicy.addRoot(landingAssetsPath);
    await app.register(staticFiles, {
      root: landingAssetsPath,
      prefix: "/",
      decorateReply: true,
      index: "index.html",
      cacheControl: false,
      setHeaders: setPublicAssetCacheHeaders,
    });
    registerLandingEntryRoutes(app, landingAssetsPath);
  }

  return {
    app,
    database,
    store,
    scheduler,
    hub,
    mobileHub,
    service,
    apiAccess,
    studioAgents,
    studioContext,
    studioRuntime,
    billing,
    billingCheckout,
    stablecoinCheckout,
    billingOperations,
    sellerEarnings,
    sellerPayouts,
    sellerDestinations,
    payoutDispatch,
    sporeConversionQuotes,
    economicLedger,
    executionReceipts,
    physicalContributionEvidence,
    persistence,
    deploymentController, handoff,
    async close() {
      const failures: unknown[] = [];
      const attempt = async (action: () => unknown | Promise<unknown>) => { try { await action(); } catch (error) { failures.push(error); } };
      clearInterval(staleTimer);
      clearInterval(networkTelemetryTimer);
      stopReferenceSync();
      if (receiptTimer) clearInterval(receiptTimer);
      for (const timer of automaticBenchmarkRetryTimers) clearTimeout(timer);
      automaticBenchmarkRetryTimers.clear();
      fleetContribution.close();
      inferenceRouteRecovery.close();
      await attempt(() => hub.close());
      mobileHub.close();
      await attempt(() => activationManager?.close());
      await attempt(() => app.close());
      await attempt(() => background.close());
      await attempt(() => service.drainEvents());
      await attempt(() => persistence?.close());
      await attempt(() => handoff.close());
      await attempt(() => database.close());
      if (failures.length) throw new AggregateError(failures, "Coordinator shutdown reported failures");
    },
  };
}

function sendComponentReleaseError(
  reply: FastifyReply,
  error: unknown,
  context: "public" | "admin",
): FastifyReply {
  if (!(error instanceof ComponentReleaseStoreError)) throw error;
  const statusCode = error.code.endsWith("_missing")
    ? 404
    : error.code.endsWith("_configuration_invalid")
      ? 503
      : context === "public"
        ? 500
        : error.code.endsWith("_rollback_rejected")
          || error.code.endsWith("_sequence_conflict")
          ? 409
          : error.code.endsWith("_io_failed")
            || error.code.endsWith("_corrupt")
            ? 500
            : 400;
  return reply.code(statusCode).send({
    error: {
      code: error.code,
      message:
        statusCode >= 500
          ? "The signed component release store is unavailable."
          : "The signed component release request was rejected.",
    },
  });
}

function sendDevelopmentLabError(
  reply: FastifyReply,
  error: unknown,
): FastifyReply {
  if (!(error instanceof DevelopmentLabStoreError)) throw error;
  const statusCode =
    error.code === "development_labs_not_configured"
      ? 503
      : error.code === "development_lab_not_found"
        ? 404
        : error.code === "development_lab_revoked"
          || error.code === "development_lab_invitation_expired"
          || error.code === "development_lab_invitation_used"
          ? 410
          : error.code === "development_lab_io_failed"
            || error.code === "development_lab_state_invalid"
            ? 500
            : 400;
  return reply.code(statusCode).send({
    error: {
      code: error.code,
      message: statusCode >= 500
        ? "The development lab service is unavailable."
        : "The development lab request was rejected.",
    },
  });
}

const benchmarkRunRequestSchema = z.object({
  model: z.string().trim().min(1).max(200).optional(),
  version: z.string().trim().min(1).max(80).optional(),
  label: z.string().trim().min(1).max(160).optional(),
});

const huggingFaceModelSearchSchema = z.object({
  q: z.string().trim().max(80).default(""),
  cursor: z.string().trim().max(4_096).optional(),
  sort: z.enum(["downloads", "likes", "lastModified"]).default("downloads"),
  limit: z.coerce.number().int().min(10).max(100).default(50),
});

const requestedModelCreateSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
  source: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
  revision: z.string().min(1).max(512).nullable().default(null),
  contextTokens: z.number().int().min(128).max(1_048_576).default(4_096),
  minimumNodes: z.number().int().min(1).max(8).default(1),
  autoActivate: z.boolean().default(true),
}).strict();

export function isLoopbackAddress(address: string): boolean {
  const normalized = address.toLowerCase();
  return normalized === "::1" || normalized === "127.0.0.1" || normalized.startsWith("127.") || normalized.startsWith("::ffff:127.");
}

const PROXY_FORWARD_HEADERS = [
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "forwarded",
] as const;

/**
 * A loopback `request.ip` only proves the request came from this host when
 * nothing is proxying on our behalf. Fastify runs with `trustProxy` disabled,
 * so a reverse proxy terminating on 127.0.0.1 makes *every* remote request
 * look local. Any forwarding header means we cannot tell who is really
 * calling, so local-only routes must refuse rather than guess.
 */
export function isTrustedLocalRequest(request: FastifyRequest): boolean {
  if (!isLoopbackAddress(request.ip)) return false;
  return !PROXY_FORWARD_HEADERS.some((header) => request.headers[header] !== undefined);
}

function resolveMobileAssetsPath(
  configured: string | undefined,
  runtimeRoot: string,
): string | null {
  const candidates = [configured, resolve(runtimeRoot, "mobile-dist")].filter(
    (candidate): candidate is string => Boolean(candidate),
  );
  return candidates.find((candidate) => existsSync(resolve(candidate, "index.html"))) ?? null;
}

function setPublicAssetCacheHeaders(
  reply: FastifyReply,
  filePath: string,
): void {
  const normalized = filePath.replaceAll("\\", "/");
  if (
    normalized.endsWith("/index.html") ||
    normalized.endsWith("/blog.css") ||
    normalized.endsWith("/sw.js") ||
    normalized.endsWith("/manifest.webmanifest") ||
    normalized.includes("/downloads/") ||
    normalized.endsWith("/mycellios-node-latest.json")
  ) {
    reply.header("Cache-Control", "no-cache, no-store, must-revalidate");
    return;
  }
  if (normalized.includes("/assets/")) {
    reply.header("Cache-Control", "public, max-age=31536000, immutable");
    return;
  }
  if (normalized.endsWith(".zip") || normalized.endsWith(".tar.gz")) {
    reply.header("Cache-Control", "public, max-age=31536000, immutable");
    return;
  }
  reply.header("Cache-Control", "public, max-age=3600");
}

function resolveNodeUpdatesPath(
  configured: string | undefined,
  runtimeRoot: string,
): string | null {
  const candidates = [configured, resolve(runtimeRoot, "updates", "node")].filter(
    (candidate): candidate is string => Boolean(candidate),
  );
  return candidates.find((candidate) => existsSync(resolve(candidate, "mycellios-node-latest.json"))) ?? null;
}

function releaseAssetRoot(
  channel: ReleaseAssetChannel,
  configuredUpdates: string | undefined,
  configuredDownloads: string | undefined,
  configuredLanding: string | undefined,
  runtimeRoot: string,
): string {
  if (channel === "updates") {
    return resolve(configuredUpdates ?? resolve(runtimeRoot, "updates", "node"));
  }
  if (configuredDownloads) return resolve(configuredDownloads);
  return resolve(
    configuredLanding ?? resolve(runtimeRoot, "landing-dist"),
    "downloads",
  );
}

function releaseTransactionStorageRoot(
  updatesRoot: string,
  downloadsRoot: string,
  runtimeRoot: string,
): string {
  let common = dirname(resolve(updatesRoot));
  const downloadsParent = dirname(resolve(downloadsRoot));
  while (
    downloadsParent !== common
    && !downloadsParent.startsWith(`${common}${sep}`)
  ) {
    const parent = dirname(common);
    if (parent === common) {
      return resolve(runtimeRoot, "release-transactions");
    }
    common = parent;
  }
  if (dirname(common) === common) {
    return resolve(runtimeRoot, "release-transactions");
  }
  return resolve(common, "release-transactions");
}

async function releasePublicAssetPath(
  transactions: NativeReleaseTransactionStore | null,
  channel: ReleaseAssetChannel,
  fileName: string,
  legacyRoot: string | null,
): Promise<string | null> {
  if (transactions) return transactions.publicAssetPath(channel, fileName);
  try {
    validateReleaseAssetName(channel, fileName);
  } catch {
    return null;
  }
  return legacyRoot ? resolve(legacyRoot, fileName) : null;
}

function serveReleaseAsset(
  request: FastifyRequest,
  reply: FastifyReply,
  filePath: string | null,
): FastifyReply {
  if (!filePath || !existsSync(filePath)) return reply.code(404).send();
  const details = lstatSync(filePath);
  if (!details.isFile() || details.isSymbolicLink()) {
    return reply.code(404).send();
  }
  setPublicAssetCacheHeaders(reply, filePath);
  const entityTag = `"${createHash("sha256")
    .update(`${filePath}\n${details.size}\n${details.mtimeMs}`)
    .digest("base64url")}"`;
  const lastModified = details.mtime.toUTCString();
  reply.header("Accept-Ranges", "bytes");
  reply.header("ETag", entityTag);
  reply.header("Last-Modified", lastModified);
  if (filePath.endsWith(".json")) reply.type("application/json; charset=utf-8");
  else if (filePath.endsWith(".dmg")) reply.type("application/x-apple-diskimage");
  else if (filePath.endsWith(".deb")) reply.type("application/vnd.debian.binary-package");
  else if (filePath.endsWith(".rpm")) reply.type("application/x-rpm");
  else reply.type("application/octet-stream");

  const rangeHeader = request.headers.range;
  const ifRangeHeader = request.headers["if-range"];
  if (
    typeof rangeHeader === "string"
    && (
      typeof ifRangeHeader !== "string"
      || ifRangeMatches(ifRangeHeader, entityTag, details.mtimeMs)
    )
  ) {
    const range = parseSingleByteRange(rangeHeader, details.size);
    if (!range) {
      reply.header("Content-Range", `bytes */${details.size}`);
      reply.header("Content-Length", 0);
      return reply.code(416).send();
    }
    reply.header("Content-Range", `bytes ${range.start}-${range.end}/${details.size}`);
    reply.header("Content-Length", range.end - range.start + 1);
    reply.code(206);
    return reply.send(createReadStream(filePath, range));
  }

  reply.header("Content-Length", details.size);
  return reply.send(createReadStream(filePath));
}

export function parseSingleByteRange(
  value: string,
  size: number,
): { start: number; end: number } | null {
  if (!Number.isSafeInteger(size) || size < 1) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength < 1) return null;
    return {
      start: Math.max(0, size - suffixLength),
      end: size - 1,
    };
  }
  const start = Number(match[1]);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return null;
  const requestedEnd = match[2] ? Number(match[2]) : size - 1;
  if (
    !Number.isSafeInteger(requestedEnd)
    || requestedEnd < start
  ) return null;
  return {
    start,
    end: Math.min(requestedEnd, size - 1),
  };
}

function ifRangeMatches(
  value: string,
  entityTag: string,
  modifiedAtMs: number,
): boolean {
  const candidate = value.trim();
  if (candidate.startsWith("\"") || candidate.startsWith("W/")) {
    return candidate === entityTag;
  }
  const timestamp = Date.parse(candidate);
  return Number.isFinite(timestamp)
    && Math.floor(modifiedAtMs / 1_000) * 1_000 <= timestamp;
}

function resolveReleaseDownloadsPath(
  configuredDownloads: string | undefined,
  configuredLanding: string | undefined,
  runtimeRoot: string,
): string | null {
  const candidates = [
    configuredDownloads,
    configuredLanding ? resolve(configuredLanding, "downloads") : undefined,
    resolve(runtimeRoot, "landing-dist", "downloads"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function resolveLandingAssetsPath(
  configured: string | undefined,
  runtimeRoot: string,
): string | null {
  const candidates = [configured, resolve(runtimeRoot, "landing-dist")].filter(
    (candidate): candidate is string => Boolean(candidate),
  );
  return candidates.find((candidate) => existsSync(resolve(candidate, "index.html"))) ?? null;
}

function resourceDeviceId(nodeId: string | undefined): string | undefined {
  const raw = process.env.MYCELLIOS_NETWORK_DEVICE_ALIASES;
  if (!raw || !nodeId) return undefined;
  const aliases = z.record(z.string().min(1).max(128), z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/)).parse(JSON.parse(raw));
  return Object.hasOwn(aliases, nodeId) ? aliases[nodeId] : undefined;
}

async function dashboardWorkers(store: MeshStore, hub: WorkerHub, mobileHub: MobileComputeHub) {
  return [
    ...(await store.listWorkers()).filter((worker) => storedWorkerIsVisible(worker, hub)).map((worker) => ({
      id: worker.id,
      status: worker.status,
      connected: hub.isConnected(worker.id),
      region: worker.capabilities.region, country: hub.workerCountry(worker.id),
      agentVersion: worker.capabilities.agentVersion,
      buildIdentity: worker.capabilities.buildIdentity,
      offeredVramMb: worker.capabilities.gpus.reduce(
        (sum, gpu) => sum + gpu.offeredVramMb,
        0,
      ),
      gpus: worker.capabilities.gpus,
      deployments: worker.capabilities.deployments,
      executionNodeId: worker.capabilities.distributedExecutor?.nodeId,
      resourceDeviceId: resourceDeviceId(worker.capabilities.distributedExecutor?.nodeId),
      computeMode: worker.capabilities.distributedExecutor?.computeMode,
      acceleration: worker.capabilities.distributedExecutor?.acceleration,
      isolation: worker.capabilities.distributedExecutor?.isolation,
      physicalIdentity: worker.capabilities.distributedExecutor?.physicalIdentity,
      reliability: worker.reliability,
      jobsCompleted: worker.jobsCompleted,
      lastSeenAt: new Date(worker.lastSeenAt).toISOString(),
      kind: storedWorkerKind(worker),
    })),
    ...mobileHub.listWorkers().map((worker) => ({
      ...mobileDashboardWorker(worker),
      kind: "browser" as const,
    })),
  ];
}

function storedWorkerKind(worker: StoredWorker): "node" | "cell" {
  if (
    worker.identityKind === "cell" ||
    worker.capabilities.gpus.some((gpu) => gpu.vendor === "sidecar-cell")
  ) {
    return "cell";
  }
  return "node";
}

function storedWorkerIsVisible(worker: StoredWorker, hub: WorkerHub): boolean {
  return storedWorkerKind(worker) !== "cell" || hub.isConnected(worker.id);
}

async function publicSnapshot(
  store: MeshStore,
  scheduler: Scheduler,
  hub: WorkerHub,
  mobileHub: MobileComputeHub,
  activationManager: ModelActivationManager | undefined,
  activationPresentation: {
    activationProgressForModel(modelId: string): readonly ModelActivationProgressEvent[] | Promise<readonly ModelActivationProgressEvent[]>;
    activationStatusMessageForModel(modelId: string): string | null;
    activationIncidentForModel(modelId: string): ActivationIncident | null | Promise<ActivationIncident | null>;
  } | undefined,
  version: string,
  buildIdentity: NativeBuildIdentity | null = null,
) {
  const workers = (await dashboardWorkers(store, hub, mobileHub));
  const inventory = networkInventory(workers);
  const models = (await scheduler.listAvailableModels({ connectedWorkerIds: hub.connectedWorkerIds() }));
  const requestedModels = (await requestedModelCapacityViews({
    requests: (await store.listRequestedModels()),
    workers: (await store.listWorkers()),
    connectedWorkerIds: hub.connectedWorkerIds(),
    activeModelIds: new Set(models.map((model) => model.id)),
    ...(activationManager
      ? { executionNodesForModel: (modelId: string) => activationManager.capacityNodesForModel(modelId) }
      : {}),
    ...(activationPresentation
      ? {
          activationProgressForModel: activationPresentation.activationProgressForModel,
          activationStatusMessageForModel: activationPresentation.activationStatusMessageForModel,
          activationIncidentForModel: activationPresentation.activationIncidentForModel,
        }
      : activationManager?.activationProgressForModel
        ? { activationProgressForModel: async (modelId: string) => (await activationManager.activationProgressForModel!(modelId)) }
        : {}),
    activationAvailable: activationManager !== undefined,
  }));
  const jobs = (await store.listJobs(100)).map((job) => ({
    id: job.id,
    model: job.model,
    status: job.status,
    workerId: job.workerId,
    inputTokens: job.inputTokens,
    outputTokens: job.outputTokens,
    failureCode: job.failureCode,
    createdAt: new Date(job.createdAt).toISOString(),
    updatedAt: new Date(job.updatedAt).toISOString(),
  }));
  return {
    capturedAt: new Date().toISOString(),
    version,
    buildIdentity,
    summary: {
      registered: inventory.workers.length,
      connected: inventory.connected,
      online: inventory.online.length,
      mobile: workers.filter((worker) => worker.kind === "browser").length,
      offeredVramMb: inventory.offeredMemoryMb,
      gpuCount: inventory.gpuCount,
      unidentifiedSessions: inventory.unidentifiedSessions,
      virtualWorkers: inventory.virtualWorkers,
      completedJobs: (await store.countCompletedJobs()),
    },
    workers,
    models: models.map((model) => ({
      id: model.id,
      replicas: model.replicas,
      pipelines: model.pipelines,
    })),
    requestedModels,
    jobs,
  };
}

function panelSnapshotForView(
  snapshot: Awaited<ReturnType<typeof publicSnapshot>>,
  view: string,
): Awaited<ReturnType<typeof publicSnapshot>> {
  const lightweightRequests = snapshot.requestedModels.map((model) => ({
    ...model,
    activationProgress: [],
  }));
  const empty = {
    workers: [],
    models: [],
    requestedModels: [],
    jobs: [],
  } satisfies Pick<Awaited<ReturnType<typeof publicSnapshot>>, "workers" | "models" | "requestedModels" | "jobs">;
  if (view === "overview") return {
    ...snapshot,
    requestedModels: lightweightRequests,
    jobs: snapshot.jobs.slice(0, 5),
  };
  if (view === "history" || view === "contribute" || view === "join" || view === "downloads" || view === "admin" || view === "settings") {
    return { ...snapshot, ...empty };
  }
  if (view === "nodes") return {
    ...snapshot,
    requestedModels: lightweightRequests,
    jobs: [],
  };
  if (view === "inference") return {
    ...snapshot,
    requestedModels: lightweightRequests,
    jobs: [],
  };
  if (view === "models") return { ...snapshot, jobs: [] };
  if (view === "jobs") return { ...snapshot, workers: [], models: [], requestedModels: [] };
  if (view === "logs") return {
    ...snapshot,
    requestedModels: lightweightRequests,
    jobs: snapshot.jobs.slice(0, 30),
  };
  return snapshot;
}

function mobileDashboardWorker(worker: MobileWorkerSnapshot) {
  return {
    id: worker.id,
    status: worker.status,
    connected: worker.connected,
    region: worker.region,
    buildIdentity: worker.buildIdentity,
    offeredVramMb: 0,
    reliability:
      worker.completedTasks + worker.failedTasks === 0
        ? 1
        : worker.completedTasks / (worker.completedTasks + worker.failedTasks),
    jobsCompleted: worker.completedTasks,
    lastSeenAt: worker.lastSeenAt,
    gpus: [
      {
        id: `mobile-${worker.id}`,
        vendor: worker.backend === "webgpu" ? "WebGPU" : "Browser CPU",
        model: `${worker.name} · ${worker.backend.toUpperCase()}`,
        physicalVramMb: 0,
        sharedMemoryMb: worker.capabilities.deviceMemoryGb
          ? Math.round(worker.capabilities.deviceMemoryGb * 1_024)
          : undefined,
        offeredVramMb: 0,
        freeOfferedVramMb: 0,
        utilizationPct: worker.connected && worker.visible ? 100 : 0,
      },
    ],
    deployments: [],
    mobile: {
      platform: worker.platform,
      backend: worker.backend,
      performanceLevel: worker.performanceLevel,
      wakeLock: worker.wakeLock,
      estimatedGflops: worker.estimatedGflops,
      verifiedTasks: worker.verifiedTasks,
      residentExperts: worker.residentExperts,
    },
  };
}

interface PublicCatalogRateState {
  windowStartedAt: number;
  requests: number;
  active: number;
}

function publicCatalogRateKey(request: FastifyRequest): string {
  const userAgent = request.headers["user-agent"] ?? "unknown";
  return createHash("sha256")
    .update(`${request.ip}\n${userAgent}\nmodel-catalog`)
    .digest("hex")
    .slice(0, 24);
}

function claimPublicCatalogRequest(
  states: Map<string, PublicCatalogRateState>,
  key: string,
  now = Date.now(),
): (() => void) | null {
  const windowMs = 10 * 60_000;
  const previous = states.get(key);
  const state = !previous || now - previous.windowStartedAt >= windowMs
    ? { windowStartedAt: now, requests: 0, active: 0 }
    : previous;
  if (state.requests >= 120 || state.active >= 2) return null;
  state.requests += 1;
  state.active += 1;
  states.set(key, state);
  if (states.size > 2_000) {
    for (const [candidateKey, candidate] of states) {
      if (now - candidate.windowStartedAt >= windowMs && candidate.active === 0) {
        states.delete(candidateKey);
      }
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.active = Math.max(0, state.active - 1);
  };
}

const jobIdParamsSchema = z.object({ jobId: z.string().min(1).max(128) }).strict();
const workerIdParamsSchema = z.object({ workerId: z.string().min(1).max(256) }).strict();
const requestedModelParamsSchema = z.object({
  modelId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
}).strict();

function parseBearerToken(header: string | undefined): string | undefined {
  const match = /^Bearer (.+)$/i.exec(header ?? "");
  return match?.[1]?.trim() || undefined;
}

function sendNodeEnrollmentError(reply: FastifyReply, error: unknown) {
  const code = error instanceof Error ? error.message : "node_enrollment_failed";
  const status = code === "node_enrollment_unknown" ? 404
    : code === "node_enrollment_expired" ? 410
      : code === "node_enrollment_already_consumed" ? 409
        : code.endsWith("_denied") || code.endsWith("_mismatch") ? 403
          : 400;
  return reply.code(status).send({ error: { code } });
}

export function recentAal2ClaimsAreValid(token: string, now = Date.now()): boolean {
  const [, payload] = token.split(".");
  if (!payload || !/^[A-Za-z0-9_-]+$/.test(payload)) return false;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
    const amrTimes = Array.isArray(claims.amr) ? claims.amr.flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const record = entry as Record<string, unknown>;
      return typeof record.timestamp === "number" && record.method !== "token_refresh"
        ? [record.timestamp] : [];
    }) : [];
    const authenticationTimes = [
      ...(typeof claims.auth_time === "number" ? [claims.auth_time] : []),
      ...amrTimes,
    ];
    const authenticationTime = authenticationTimes.length > 0 ? Math.max(...authenticationTimes) : null;
    return claims.aal === "aal2"
      && typeof authenticationTime === "number"
      && Number.isInteger(authenticationTime)
      && authenticationTime * 1_000 <= now + 30_000
      && authenticationTime * 1_000 >= now - 5 * 60_000;
  } catch {
    return false;
  }
}

function requireRecentAal2(request: FastifyRequest, reply: FastifyReply): boolean {
  const token = parseBearerToken(request.headers.authorization);
  if (token && recentAal2ClaimsAreValid(token)) return true;
  void reply.code(403).send({ error: {
    code: "recent_aal2_reauthentication_required",
    message: "Confirm this sensitive action with a recent MFA-backed sign-in.",
  } });
  return false;
}

function constantTimeEqual(received: string, expected: string): boolean {
  const left = Buffer.from(received);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function writeMycelliosEvent(
  stream: NodeJS.WritableStream,
  event: JobStreamEvent,
  model: string,
  jobId: string,
): void {
  if (event.type === "accepted") {
    stream.write(
      `data: ${JSON.stringify({
        id: jobId,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1_000),
        model,
        choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
        x_network: {
          session_id: event.sessionId,
          route_class: event.route.routeClass,
          affinity_hit: event.route.affinityHit,
        },
      })}\n\n`,
    );
  } else if (event.type === "progress") {
    stream.write(
      `data: ${JSON.stringify({
        id: jobId,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1_000),
        model,
        choices: [{ index: 0, delta: {}, finish_reason: null }],
        x_network: {
          phase: event.phase,
          status_message: event.message,
          attempt: event.attempt,
          ...(event.workerId ? { affected_worker_id: event.workerId } : {}),
          ...(event.nodeId ? { affected_node_id: event.nodeId } : {}),
          ...(event.recoveryMode ? { recovery_mode: event.recoveryMode } : {}),
        },
      })}\n\n`,
    );
  } else if (event.type === "token") {
    stream.write(
      `data: ${JSON.stringify({
        id: jobId,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1_000),
        model,
        choices: [{ index: 0, delta: { content: event.token.text }, finish_reason: null }],
        x_network: { token_index: event.token.index },
      })}\n\n`,
    );
  } else if (event.type === "completed") {
    stream.write(
      `data: ${JSON.stringify({
        id: jobId,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1_000),
        model,
        choices: [{ index: 0, delta: {}, finish_reason: event.result.finishReason }],
        usage: {
          prompt_tokens: event.result.metrics.inputTokens,
          completion_tokens: event.result.metrics.outputTokens,
          total_tokens: event.result.metrics.inputTokens + event.result.metrics.outputTokens,
        },
        x_network: {
          ttft_ms: event.result.metrics.ttftMs,
          active_ms: event.result.metrics.activeMs,
          reused_kv_tokens: event.result.metrics.reusedKvTokens ?? 0,
          execution_trace: event.result.networkTrace ?? null,
          recovery_mode: event.result.recovery?.mode ?? "none",
          recovery_attempts: event.result.recovery?.attempts ?? 1,
          replayed_token_events: event.result.recovery?.replayedTokenEvents ?? 0,
          execution_receipt_id: event.result.executionReceiptId ?? null,
          trust_policy: event.result.privacy?.trust ?? "default",
          boundary_policy: event.result.privacy?.boundary ?? "trusted-edges",
          pinned_identity_count: event.result.privacy?.pinnedIdentityHashes.length ?? 0,
        },
      })}\n\n`,
    );
  } else if (event.type === "failed") {
    stream.write(`data: ${JSON.stringify({ error: { code: event.code, message: event.message } })}\n\n`);
  }
}
