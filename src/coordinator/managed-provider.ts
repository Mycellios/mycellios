import { nativeFreeBackend } from "./managed-free-native.js";
import { directFreeBackend } from "./managed-direct-free.js";
import { freshPublicCatalog } from "./public-models.js";
import { isDirectFree } from "../contracts/managed-provider.js";
import { visibleModels, VastConsent, vastBackend, isVast, sponsoredVastAccount } from "./managed-vast.js";
import { mountVoiceWallet } from "./voice-wallet.js";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { CoordinatorConfig } from "../core/config.js";
import { eventDemoBudget } from "../core/event-demo-config.js";
import type { MeshDatabase } from "../storage/database.js";
import type { ContributionCreditWallet } from "../economy/contribution-credit-wallet.js";
import { ManagedPurchases } from "../economy/managed-purchases.js";
import { ApiAccessError, type ApiAccessManager } from "./api-access.js";
import { ManagedOpenRouter, MANAGED_MODEL_PREFIX } from "./managed-openrouter.js";
import { ManagedGateway } from "./managed-gateway.js";
import { mountManagedProviderRoutes, handleManagedChat } from "./managed-provider-routes.js";
import { ManagedMedia,type MediaRequest,type MediaQuote } from "./managed-media.js";
import { sharedConfig, SharedMedia, SharedMuse } from "./shared-gpu.js";
import { mountManagedMediaRoutes } from "./managed-media-routes.js";
import { WalletTopups } from "../economy/wallet-topups.js";
import { mountWalletTopups } from "./wallet-topup-routes.js";
import {ManagedAntseedEdit,type EditQuote} from "./managed-antseed-edit.js";
import {mountManagedVideoEdit} from "./managed-video-edit-routes.js";
import type {ManagedEditRequest} from "../contracts/video-edit.js";
import {ManagedTextRouter,managedTextBackend,type RoutedTextQuote} from "./managed-text-router.js";
import type {ManagedTextRequest} from "./managed-openrouter.js";
import type {ManagedModel} from "../contracts/managed-provider.js";
import {ManagedMediaCatalog} from "./managed-media-catalog.js";
import {ManagedAntseedText} from "./managed-antseed-text.js";
import {ManagedAntseedGateway} from "./managed-antseed-gateway.js";
import {ANTSEED_IMAGE_VIDEO_MODEL_ID,ManagedAntseedVideo} from "./managed-antseed-video.js";
import {ManagedDemoVideo,type DemoVideoQuote} from "./managed-demo-video.js";
import {mountManagedDemoVideo} from "./managed-demo-video-routes.js";
import type {ManagedDemoVideoRequest} from "../contracts/demo-video.js";

type Principal = { kind: "system" } | { kind: "user"; userId: string } | { kind: "api_key"; userId: string; apiKeyId: string };
const payer = (principal: Principal) => {
  if (principal.kind === "system") throw new ApiAccessError("account_required", "Managed purchases require a user account.", 403);
  return { userId: principal.userId, apiKeyId: principal.kind === "api_key" ? principal.apiKeyId : null };
};
export function isManagedModel(body: unknown): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const model = (body as Record<string, unknown>).model;
  return typeof model === "string" && model.startsWith(MANAGED_MODEL_PREFIX);
}
export async function initializeManagedProvider(config: CoordinatorConfig, database: MeshDatabase,
  wallet: ContributionCreditWallet | null, api: ApiAccessManager) {
  if (!config.managedProvider) return null;
  // A hand-written maximum is not a cost contract. Only opt-in metadata-derived
  // unit contracts may enter the managed media catalog; legacy offers are fixtures.
  if(config.managedProvider.mediaOffers?.length)throw new Error("managed_media_cost_contract_not_qualified");
  if (!config.apiAccessEnabled || !wallet) throw new Error("managed_provider_requires_accounts_and_credit_funding");
  const path = process.env.MYCELLIOS_MANAGED_VAST_CONFIG;
  const purchases = new ManagedPurchases(database, wallet, config.managedProvider.dailyLimitMicrounits,
    config.managedProvider.totalLimitMicrounits, eventDemoBudget(config.eventDemo), config.managedProvider.freeDailyRequests,
    path ? () => sponsoredVastAccount(path) : undefined);
  await purchases.initialize();
  const settings = config.managedProvider;
  const upstream = settings.upstream ?? "antseed";
  if (upstream !== "openrouter" && settings.mediaEnabled) throw new Error("managed_antseed_media_not_qualified");
  // "native" serves only the distributed network and holds no third-party credential.
  const text = upstream === "native" ? null : upstream === "antseed"
    ? new ManagedAntseedText(settings.antseedControlSecret ?? "", settings.modelAllowlist, fetch, settings.fundingCostBasisPoints ?? null)
    : upstream === "antseed-gateway" ? new ManagedAntseedGateway(settings.antseedGatewayKey ?? "", settings.antseedGatewayBaseUrl ?? "",
      settings.modelAllowlist, settings.fundingCostBasisPoints ?? null, fetch, settings.antseedGatewayContract)
      : new ManagedOpenRouter(settings.openRouterKey ?? "", settings.modelAllowlist, fetch, settings.fundingCostBasisPoints ?? null);
  // Registered Free is native only. The AntSeed Free alias (pool, probes and
  // refusal retries) is kept only as the web GuestChat exception, and only when
  // GuestChat is configured; the router serves it to `guest:` accounts alone.
  if (text instanceof ManagedAntseedText || text instanceof ManagedAntseedGateway)
    text.guestFreeAlias = Boolean(config.guestChat);
  const backend = !text ? null : text instanceof ManagedAntseedText ? managedTextBackend("antseed",text)
    : text instanceof ManagedAntseedGateway ? managedTextBackend("antseed-gateway",text) : managedTextBackend("openrouter",text);
  const directPath = process.env.MYCELLIOS_MANAGED_DIRECT_FREE_CONFIG;
  const gpu = sharedConfig(process.env.MYCELLIOS_SHARED_GPU_CONFIG);
  const consent = path || directPath || gpu ? new VastConsent(database) : null;
  if (settings.textRoutes?.some(route => isVast(route.id) || route.backend==="vast-gguf"))
    throw new Error("managed_routes_invalid");
  // Mycellios Free is native-only for registered accounts (guests keep the
  // AntSeed pool exception above); direct-free is a separate, consent-gated
  // upstream added only when its own config exists. Neither falls back to the other.
  const backends = [...(backend ? [backend] : []), nativeFreeBackend(database)];
  if ((path || gpu?.muse || gpu?.qwen) && consent) {
    // Retain the sponsorship source above even after paid text leaves the bridge.
    backends.push(vastBackend(gpu?.museOnly || gpu?.qwen ? undefined : path, consent, undefined, undefined,
      gpu?.muse || gpu?.qwen ? new SharedMuse(gpu) : undefined));
  }
  if (directPath && consent) backends.push(directFreeBackend(directPath,consent,fetch,
    path ? vastBackend(path,consent,undefined,24 * 60_000) : undefined));
  const provider = new ManagedTextRouter(backends,settings.textRoutes);
  // The first account sees the full current catalog, without a second-open warmup.
  // Metadata failures are isolated by the router; native inference remains available.
  await provider.ensureFresh();
  const gateway = new ManagedGateway<ManagedTextRequest,RoutedTextQuote,ManagedModel>(database, purchases, api, provider, config.managedProvider.requestLimitMicrounits);
  const mediaCatalog=upstream === "openrouter" && settings.mediaEnabled?new ManagedMediaCatalog(settings.openRouterKey!,settings.modelAllowlist):null;
  const media=new ManagedMedia(upstream === "openrouter" ? settings.openRouterKey! : "",[],fetch,settings.fundingCostBasisPoints??null,
    mediaCatalog?()=>mediaCatalog.load():undefined);
  const mediaGateway=new ManagedGateway<MediaRequest,MediaQuote,ReturnType<ManagedMedia["catalog"]>[number]>(database,purchases,api,media,config.managedProvider.requestLimitMicrounits);
  const shared = gpu?.media && consent ? new SharedMedia(gpu, consent) : null;
  const pool = shared ? {provider:shared, gateway:new ManagedGateway<MediaRequest,ReturnType<SharedMedia["quoteForAccount"]>,
    ReturnType<ManagedMedia["catalog"]>[number]>(database,purchases,api,shared,settings.requestLimitMicrounits)} : undefined;
  const videoSettings = settings.antseedVideo;
  const textVideo = videoSettings && upstream === "antseed-gateway"
    ? new ManagedAntseedVideo(settings.antseedGatewayBaseUrl!, videoSettings.key, videoSettings.model,
      settings.fundingCostBasisPoints!) : null;
  const imageVideo = textVideo && videoSettings?.imageToVideo
    ? new ManagedAntseedVideo(settings.antseedGatewayBaseUrl!, videoSettings.key, "happywan-image-to-video",
      settings.fundingCostBasisPoints!) : null;
  const videoBackend = (model: string) => (model === ANTSEED_IMAGE_VIDEO_MODEL_ID && imageVideo ? imageVideo : textVideo!);
  const video = textVideo ? {
    provider: textVideo.provider,
    requiresFirstFrame: (model: string) => videoBackend(model).requiresFirstFrame,
    ensureFresh: async () => {
      await textVideo.ensureFresh();
      await imageVideo?.ensureFresh().catch(() => undefined);
    },
    catalog: () => [...textVideo.catalog(), ...(imageVideo?.catalog() ?? [])],
    quote: (request: MediaRequest) => videoBackend(request.model).quote(request),
    execute: (...args: Parameters<ManagedAntseedVideo["execute"]>) => videoBackend(args[0].modelId).execute(...args),
    poll: (...args: Parameters<ManagedAntseedVideo["poll"]>) => videoBackend(args[0].model).poll(...args),
    content: (...args: Parameters<ManagedAntseedVideo["content"]>) =>
      videoBackend(args[1]?.model ?? "").content(...args),
  } : null;
  const videoGateway = video && videoSettings ? new ManagedGateway<MediaRequest, ReturnType<ManagedAntseedVideo["quote"]>,
    ReturnType<ManagedMedia["catalog"]>[number]>(database, purchases, api, video, videoSettings.requestLimitMicrounits) : null;
  const topups=config.managedProvider.walletTopups ? new WalletTopups(database):null;
  const edit=config.managedProvider.antseedEditControlSecret?new ManagedAntseedEdit(config.managedProvider.antseedEditControlSecret):null;
  const editGateway=edit?new ManagedGateway<ManagedEditRequest,EditQuote,ReturnType<ManagedAntseedEdit["catalog"]>[number]>(database,purchases,api,edit,config.managedProvider.requestLimitMicrounits):null;
  // First-party recording: its own provider, gateway and Credit-priced contract; off without its three settings.
  const demo=settings.demoVideo?new ManagedDemoVideo({baseUrl:settings.demoVideo.baseUrl,token:settings.demoVideo.token,tenantSecret:settings.demoVideo.tenantSecret}):null;
  const demoGateway=demo?new ManagedGateway<ManagedDemoVideoRequest,DemoVideoQuote,ReturnType<ManagedDemoVideo["catalog"]>[number]>(database,purchases,api,demo,config.managedProvider.requestLimitMicrounits):null;
  if(topups) {
    if(!config.stripeCheckout || !config.stripeWebhookSecrets?.length)throw new Error("wallet_checkout_configuration_required");
    await topups.initialize();
  }
  return {
    textGateway: gateway,
    publicCatalog: () => freshPublicCatalog(provider),
    mediaCatalog: () => (videoGateway ?? mediaGateway).catalog(),
    vastConsent: consent,
    catalog: () => gateway.catalog(),
    inventory: async () => text?.inventory() ?? [],
    mount: (app: FastifyInstance, principalFor: (request: FastifyRequest) => Principal) => {
      const account=(request:FastifyRequest)=>payer(principalFor(request));
      app.get("/v1/managed/catalog", async request => {
        const {userId} = account(request);
        await text?.ensureFresh();
        await (video ?? media).ensureFresh();
        const direct = await visibleModels(provider.catalog().filter(model => isDirectFree(model.id)), userId, consent);
        const data = [...(text?.inventory() ?? []).filter(model => !isDirectFree(model.id)), ...direct.map(model => ({
          ...model, provider:"Mycellios", available:true, outputModalities:["text"],
          inputModalities:[model.modality === "transcription" ? "audio" : "text"],
        }))];
        return {provider:"Mycellios",data,applications:[...(video??media).catalog(),...(shared && await shared.consent.accepted(userId) ? shared.catalog() : [])],unqualifiedApplications:mediaCatalog?.inventory()??[]};
      });
      consent?.mount(app, request => {
        const principal = principalFor(request);
        return principal.kind === "user" ? principal.userId : null;
      });
      mountVoiceWallet(app, database, wallet, purchases, api, account,
        process.env.MYCELLIOS_VOICE_WALLET_SECRET ?? "", settings.requestLimitMicrounits, undefined, settings.omniCallLimitMicrounits);
      mountManagedProviderRoutes(app, { gateway, account, vastConsent: consent });
      if (video && videoGateway) mountManagedMediaRoutes(app,video,videoGateway,purchases,account,pool);
      else mountManagedMediaRoutes(app,media,mediaGateway,purchases,account,pool);
      if(edit&&editGateway)mountManagedVideoEdit(app,edit,editGateway,purchases,database,wallet,account);
      if(demo&&demoGateway)mountManagedDemoVideo(app,demo,demoGateway,purchases,account);
      if(topups && config.stripeCheckout)mountWalletTopups(app,topups,{...config.stripeCheckout,
        webhookSecrets:config.stripeWebhookSecrets!,livemode:config.stripeWebhookLivemode??false},account);
    },
    chat: (request: FastifyRequest, reply: FastifyReply, principal: Principal) =>
      handleManagedChat(request, reply, gateway, payer(principal)),
  };
}
