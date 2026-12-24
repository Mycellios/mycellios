import { readFileSync } from "node:fs";

export interface ManagedProviderConfig {
  upstream?: "antseed" | "antseed-gateway" | "openrouter" | "native";
  openRouterKey?: string;
  antseedControlSecret?: string;
  antseedGatewayKey?: string;
  antseedGatewayBaseUrl?: string;
  antseedGatewayContract?: string;
  modelAllowlist: readonly string[];
  requestLimitMicrounits: number;
  omniCallLimitMicrounits?: number;
  dailyLimitMicrounits: number;
  /** Lifetime funded envelope, including unresolved reservations; never resets at midnight. */
  totalLimitMicrounits?: number;
  /** Zero-priced requests one account may start per UTC day (shared upstream allowance). */
  freeDailyRequests?: number;
  /** Effective supplier funding fee, including minimums. Unknown costs disable paid admission. */
  fundingCostBasisPoints?: number;
  mediaEnabled?:boolean;
  mediaOffers?: import("../contracts/managed-provider.js").MediaOffer[];
  walletTopups?: boolean;
  antseedEditControlSecret?:string;
  antseedVideo?: { key: string; model: string; requestLimitMicrounits: number; imageToVideo?: boolean };
  textRoutes?:import("../contracts/managed-provider.js").ManagedTextRoute[];
  /** The external demo-video render service. Off unless its URL, token file and tenant secret exist. */
  demoVideo?: { baseUrl: string; token: string; tenantSecret: string };
}
/** Operator-only opt-in. Never infer credentials from a user's BYOK connection. */
export function readManagedProviderConfig(env: NodeJS.ProcessEnv): ManagedProviderConfig | undefined {
  if (env.MYCELLIOS_MANAGED_PROVIDER_ENABLED !== "true") return undefined;
  const upstream = env.MYCELLIOS_MANAGED_UPSTREAM ?? "antseed";
  if (upstream !== "antseed" && upstream !== "antseed-gateway" && upstream !== "openrouter" && upstream !== "native") throw new Error("managed_configuration_invalid");
  const key = upstream === "native" ? undefined : upstream === "openrouter" ? env.MYCELLIOS_MANAGED_OPENROUTER_KEY : upstream === "antseed-gateway" ? gatewayKey(env) : requiredControl(env);
  let models: unknown;
  try { models = JSON.parse(env.MYCELLIOS_MANAGED_MODEL_ALLOWLIST ?? '["*"]'); } catch { throw new Error("managed_configuration_invalid"); }
  const limit = Number(env.MYCELLIOS_MANAGED_REQUEST_LIMIT_MICROUNITS);
  const daily = Number(env.MYCELLIOS_MANAGED_DAILY_LIMIT_MICROUNITS);
  const total = env.MYCELLIOS_MANAGED_TOTAL_LIMIT_MICROUNITS === undefined ? undefined : Number(env.MYCELLIOS_MANAGED_TOTAL_LIMIT_MICROUNITS);
  if (total !== undefined && (!env.MYCELLIOS_MANAGED_TOTAL_LIMIT_MICROUNITS?.trim() || !Number.isSafeInteger(total) || total < 1 || total > 1_000_000_000_000))
    throw new Error("managed_budget_invalid");
  if ((!key && upstream !== "native") || !Array.isArray(models) || !models.length || models.length > 100
    || models.some(m => typeof m !== "string" || (m!=="*"&&!/^[A-Za-z0-9._:/-]{1,180}$/.test(m)))
    || (models.includes("*")&&models.length!==1)
    || new Set(models).size !== models.length || !Number.isSafeInteger(limit) || limit < 1 || limit > 100_000_000
    || !Number.isSafeInteger(daily) || daily < limit || daily > 1_000_000_000_000)
    throw new Error("managed_configuration_invalid");
  const omni = env.MYCELLIOS_OMNI_CALL_LIMIT_MICROUNITS;
  if (omni !== undefined && (!Number.isSafeInteger(Number(omni)) || Number(omni) < 2
    || Number(omni) > Math.min(200000, daily, total ?? daily))) throw new Error("managed_omni_limit_invalid");
  const mediaOffers = env.MYCELLIOS_MANAGED_MEDIA_OFFERS ? JSON.parse(env.MYCELLIOS_MANAGED_MEDIA_OFFERS) : [];
  if(!Array.isArray(mediaOffers)||mediaOffers.length>100) throw new Error("managed_configuration_invalid");
  if(mediaOffers.length)throw new Error("managed_media_cost_contract_not_qualified");
  const textRoutes=env.MYCELLIOS_MANAGED_TEXT_ROUTES?JSON.parse(env.MYCELLIOS_MANAGED_TEXT_ROUTES):undefined;
  const funding=env.MYCELLIOS_MANAGED_FUNDING_COST_BASIS_POINTS===undefined?undefined:Number(env.MYCELLIOS_MANAGED_FUNDING_COST_BASIS_POINTS);
  if(funding!==undefined&&(!env.MYCELLIOS_MANAGED_FUNDING_COST_BASIS_POINTS?.trim()||!Number.isSafeInteger(funding)||funding<0||funding>100000))throw new Error("managed_funding_cost_invalid");
  if (upstream === "antseed-gateway" && funding !== undefined && total === undefined) throw new Error("managed_funded_envelope_required");
  const free = env.MYCELLIOS_MANAGED_FREE_DAILY_REQUESTS === undefined ? undefined : Number(env.MYCELLIOS_MANAGED_FREE_DAILY_REQUESTS);
  if (free !== undefined && (!env.MYCELLIOS_MANAGED_FREE_DAILY_REQUESTS?.trim() || !Number.isSafeInteger(free) || free < 0 || free > 100_000))
    throw new Error("managed_free_daily_requests_invalid");
  if(textRoutes!==undefined&&(!Array.isArray(textRoutes)||!textRoutes.length||textRoutes.length>100))throw new Error("managed_configuration_invalid");
  if (upstream !== "openrouter" && env.MYCELLIOS_MANAGED_MEDIA_ENABLED === "true") throw new Error("managed_antseed_media_not_qualified");
  const videoModel = env.MYCELLIOS_MANAGED_ANTSEED_VIDEO_MODEL;
  const videoKeyFile = env.MYCELLIOS_MANAGED_ANTSEED_VIDEO_KEY_FILE;
  const videoLimit = env.MYCELLIOS_MANAGED_ANTSEED_VIDEO_REQUEST_LIMIT_MICROUNITS;
  let antseedVideo: ManagedProviderConfig["antseedVideo"];
  if (videoModel !== undefined || videoKeyFile !== undefined || videoLimit !== undefined) {
    const requestLimitMicrounits = videoLimit === undefined
      ? Math.min(300_000, daily, total ?? 0) : Number(videoLimit);
    if (upstream !== "antseed-gateway" || funding === undefined || total === undefined
      || !videoKeyFile || !videoModel || !/^[A-Za-z0-9._:/-]{1,180}$/.test(videoModel)
      || !Number.isSafeInteger(requestLimitMicrounits) || requestLimitMicrounits < 1
      || requestLimitMicrounits > Math.min(daily, total)) {
      throw new Error("managed_antseed_video_configuration_invalid");
    }
    const videoKey = readFileSync(videoKeyFile, "utf8").trim();
    if (videoKey === key || !/^antseed_[A-Za-z0-9_-]{24,200}$/.test(videoKey)) {
      throw new Error("managed_antseed_video_key_required");
    }
    antseedVideo = { key: videoKey, model: videoModel, requestLimitMicrounits,
      ...(env.MYCELLIOS_MANAGED_ANTSEED_IMAGE_VIDEO_ENABLED === "true" ? { imageToVideo: true } : {}) };
  }
  const demoVideo = readDemoVideoConfig(env);
  if (upstream === "antseed-gateway" && (!env.MYCELLIOS_MANAGED_ANTSEED_GATEWAY_BASE_URL
    || !["deepseek-bounded-v1", "token-bounded-v2"].includes(env.MYCELLIOS_MANAGED_ANTSEED_GATEWAY_CONTRACT ?? ""))) throw new Error("managed_antseed_gateway_configuration_invalid");
  return { ...(omni === undefined ? {} : { omniCallLimitMicrounits: Number(omni) }), upstream, ...(upstream === "native" ? {} : upstream === "openrouter" ? {openRouterKey:key!} : upstream === "antseed-gateway" ? {
    antseedGatewayKey:key!, antseedGatewayBaseUrl:env.MYCELLIOS_MANAGED_ANTSEED_GATEWAY_BASE_URL!,
    antseedGatewayContract:env.MYCELLIOS_MANAGED_ANTSEED_GATEWAY_CONTRACT!} : {antseedControlSecret:key!}), modelAllowlist: models as string[], requestLimitMicrounits: limit, dailyLimitMicrounits: daily,
    mediaOffers,mediaEnabled:env.MYCELLIOS_MANAGED_MEDIA_ENABLED==="true",walletTopups:env.MYCELLIOS_WALLET_TOPUPS_ENABLED==="true",...(funding===undefined?{}:{fundingCostBasisPoints:funding}),
    ...(total === undefined ? {} : {totalLimitMicrounits: total}),
    ...(free === undefined ? {} : {freeDailyRequests: free}),
    ...(textRoutes?{textRoutes}:{}), ...(antseedVideo ? { antseedVideo } : {}),
    ...(demoVideo ? { demoVideo } : {}),
    ...(env.MYCELLIOS_MANAGED_ANTSEED_EDIT_ENABLED==="true"?{antseedEditControlSecret:requiredControl(env)}:{}) };
}
function requiredControl(env:NodeJS.ProcessEnv){const value=env.MYCELLIOS_MANAGED_ANTSEED_CONTROL_SECRET;if(!value||value.length<24)throw new Error("managed_antseed_control_required");return value;}
function gatewayKey(env:NodeJS.ProcessEnv) {
  if (env.MYCELLIOS_MANAGED_ANTSEED_GATEWAY_KEY && env.MYCELLIOS_MANAGED_ANTSEED_GATEWAY_KEY_FILE)
    throw new Error("managed_antseed_gateway_key_ambiguous");
  let value = env.MYCELLIOS_MANAGED_ANTSEED_GATEWAY_KEY;
  if (env.MYCELLIOS_MANAGED_ANTSEED_GATEWAY_KEY_FILE) {
    try {value = readFileSync(env.MYCELLIOS_MANAGED_ANTSEED_GATEWAY_KEY_FILE, "utf8").trim();}
    catch {throw new Error("managed_antseed_gateway_key_required");}
  }
  if (!value || !/^antseed_[A-Za-z0-9_-]{24,200}$/.test(value)) throw new Error("managed_antseed_gateway_key_required");
  return value;
}

/** The render service token comes only from a file (never an environment value); the tenant secret may be either. */
function readDemoVideoConfig(env: NodeJS.ProcessEnv): ManagedProviderConfig["demoVideo"] {
  const url = env.MYCELLIOS_MANAGED_DEMO_VIDEO_URL;
  if (url === undefined || url === "") return undefined;
  const tokenFile = env.MYCELLIOS_MANAGED_DEMO_VIDEO_TOKEN_FILE;
  if (!tokenFile || (env.MYCELLIOS_DEMO_VIDEO_TENANT_SECRET && env.MYCELLIOS_DEMO_VIDEO_TENANT_SECRET_FILE))
    throw new Error("managed_demo_video_configuration_invalid");
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash)
      throw new Error("invalid");
    const token = readFileSync(tokenFile, "utf8").trim();
    const tenantSecret = (env.MYCELLIOS_DEMO_VIDEO_TENANT_SECRET_FILE
      ? readFileSync(env.MYCELLIOS_DEMO_VIDEO_TENANT_SECRET_FILE, "utf8") : env.MYCELLIOS_DEMO_VIDEO_TENANT_SECRET ?? "").trim();
    if (token.length < 32 || tenantSecret.length < 32) throw new Error("invalid");
    return { baseUrl: parsed.href.replace(/\/$/, ""), token, tenantSecret };
  } catch {
    throw new Error("managed_demo_video_configuration_invalid");
  }
}
