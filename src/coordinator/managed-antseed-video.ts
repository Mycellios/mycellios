import { randomUUID } from "node:crypto";
import { z } from "zod";
import { managedCharge, usdAtoms } from "../economy/managed-pricing.js";
import { parseManagedProviderJson, type ManagedTextResult } from "./managed-openrouter.js";
import { MediaRequestSchema, type ManagedMedia, type ManagedMediaJob, type MediaRequest } from "./managed-media.js";

// A distinct route prevents an unpatched gateway from accepting an uncapped create.
const CONTRACT = "video-bounded-v1";
const HAPPYWAN = "happywan-text-to-video";
const HAPPYWAN_IMAGE = "happywan-image-to-video";
export const ANTSEED_IMAGE_VIDEO_MODEL_ID = "mycellios/media/antseed-image-video";

function validFirstFrame(value: string | undefined): boolean {
  if (!value?.startsWith("data:image/png;base64,")) return false;
  const encoded = value.slice("data:image/png;base64,".length);
  const bytes = Buffer.from(encoded, "base64");
  return bytes.length <= 2_000_000 && bytes.toString("base64") === encoded
    && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
}
const VIDEO_ROUTES = {
  "fal-video": {
    submit: "/mycellios/video/fal/queue", queue: "/fal/v1/video/queue",
    retrieve: "/fal/v1/video/retrieve", idField: "request_id",
  },
  "venice-video": {
    submit: "/mycellios/video/venice/queue", queue: "/api/v1/video/queue",
    retrieve: "/api/v1/video/retrieve", idField: "queue_id",
  },
} as const;
const RESOLUTION = "480p";
const MAX_BYTES = 10 * 1024 * 1024;
const MODEL_ID = "mycellios/media/antseed-video";
const tag = z.string().regex(/^gw_[a-f0-9-]{36}$/);
const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);
const peerSchema = z.object({
  peerId: z.string().regex(/^[a-f0-9]{40}$/),
  protocol: z.enum(["fal-video", "venice-video"]),
  serviceId: z.string().min(1).max(180),
  capabilities: z.object({ video: z.object({
    durationsSeconds: z.array(z.number()),
    resolutions: z.array(z.string()),
    requiredInputs: z.array(z.string()).default([]),
    audio: z.boolean().optional(),
    aspectRatios: z.array(z.string()).optional(),
    inputs: z.array(z.string()).optional(),
  }) }),
  unitBillingModels: z.record(z.string(), z.unknown()),
});
const billingSchema = z.object({
  version: z.literal(1),
  components: z.array(z.object({
    unit: z.enum(["video_seconds", "video_generations"]),
    priceUsd: z.string(),
    match: z.object({ resolution: z.string().optional(), model: z.string().optional() }).strict().optional(),
  })).min(1).max(32),
});
const jobSchema = z.object({
  id: identifier.or(z.literal("")),
  model: z.enum([MODEL_ID, ANTSEED_IMAGE_VIDEO_MODEL_ID]),
  kind: z.literal("video"),
  data: z.object({
    upstreamModel: z.string(),
    protocol: z.enum(["fal-video", "venice-video"]).default("fal-video"),
    seller: z.string(),
    keyId: identifier,
    nonce: identifier,
    delivery: z.object({ tag, requestId: identifier.optional(), bytes: z.string().max(Math.ceil(MAX_BYTES / 3) * 4) }).optional(),
  }),
});
type Job = z.infer<typeof jobSchema>;
type Quote = ReturnType<ManagedAntseedVideo["quote"]>;
type DurationOffer = { seller: string; maximumUsd: string };
type VideoOffer = { keyId: string; expiresAt: number; byDuration: Map<number, DurationOffer> };

/** A separately bounded first-party video offer. Upstream jobs are never recreated on recovery. */
export class ManagedAntseedVideo {
  readonly provider = "antseed-video-gateway";
  private offer: VideoOffer | undefined;
  private session: { keyId: string; cookie: string; until: number } | undefined;
  private readonly base: string;
  private readonly protocol: keyof typeof VIDEO_ROUTES;
  private readonly durations: readonly number[];
  readonly requiresFirstFrame: boolean;
  readonly modelId: typeof MODEL_ID | typeof ANTSEED_IMAGE_VIDEO_MODEL_ID;

  constructor(
    base: string,
    private readonly key: string,
    private readonly upstreamModel: string,
    private readonly fundingCostBasisPoints: number,
    private readonly transport: typeof fetch = fetch,
  ) {
    const endpoint = new URL(base);
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
      || !/^antseed_[A-Za-z0-9_-]{24,200}$/.test(key) || !/^[A-Za-z0-9._:/-]{1,180}$/.test(upstreamModel)) {
      throw new Error("antseed_video_configuration_invalid");
    }
    this.base = endpoint.href.replace(/\/+$/, "");
    this.requiresFirstFrame = upstreamModel === HAPPYWAN_IMAGE;
    this.modelId = this.requiresFirstFrame ? ANTSEED_IMAGE_VIDEO_MODEL_ID : MODEL_ID;
    this.protocol = upstreamModel === HAPPYWAN || this.requiresFirstFrame ? "venice-video" : "fal-video";
    this.durations = this.requiresFirstFrame ? [2, 15] : this.protocol === "venice-video" ? [10, 30] : [5];
  }

  private async request(path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await this.transport(this.base + path, {
      method: body === undefined ? "GET" : "POST",
      signal: AbortSignal.timeout(60_000),
      redirect: "error",
      headers: {
        // The console rejects mixed bearer and session credentials.
        ...(headers.cookie === undefined ? { authorization: "Bearer " + this.key } : {}),
        "content-type": "application/json",
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) this.session = undefined;
      throw new Error("antseed_video_gateway_unavailable");
    }
    return response;
  }

  private async bytes(response: Response, maximum: number) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error("antseed_video_body_missing");
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) return Buffer.concat(chunks);
        length += chunk.value.length;
        if (length > maximum) throw new Error("antseed_video_body_too_large");
        chunks.push(chunk.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  private async json(response: Response, maximum = 65_536): Promise<unknown> {
    return parseManagedProviderJson((await this.bytes(response, maximum)).toString("utf8"), ["priceUsd"]);
  }

  private async authenticate() {
    if (this.session && this.session.until > Date.now()) return this.session;
    const response = await this.request("/console/api/auth/api-key", { key: this.key }, { "x-antseed-console": "1" });
    const cookies = response.headers.getSetCookie().map(cookie => cookie.split(";")[0]!)
      .filter(cookie => /^[A-Za-z0-9_-]+=[A-Za-z0-9_-]+$/.test(cookie));
    const auth = z.object({ kind: z.literal("key"), me: z.object({ key: z.object({ id: identifier }) }) })
      .parse(await this.json(response));
    if (cookies.length !== 1) throw new Error("antseed_video_receipts_unavailable");
    return this.session = { cookie: cookies[0]!, keyId: auth.me.key.id, until: Date.now() + 120_000 };
  }

  private async receiptRows(query: string, cookie: string, limit = 2) {
    const result = z.object({ requests: z.array(z.record(z.string(), z.unknown())).max(limit) }).parse(await this.json(
      await this.request("/console/api/requests?q=" + encodeURIComponent(query) + "&limit=" + limit, undefined, { cookie }),
      524_288,
    ));
    return result.requests;
  }

  async ensureFresh() {
    if (this.offer && this.offer.expiresAt > Date.now()) return;
    const response = await this.request("/v1/models?type=videos");
    if (response.headers.get("x-mycellios-video-cost-contract") !== CONTRACT
      || (this.protocol === "venice-video" && response.headers.get("x-mycellios-venice-video-cost-contract") !== CONTRACT)) {
      await response.body?.cancel();
      this.offer = undefined;
      return;
    }
    const inventory = z.object({ data: z.array(z.object({ id: z.string(), peers: z.array(z.unknown()).optional() })) })
      .parse(await this.json(response, 8_388_608));
    const { keyId } = await this.authenticate();
    const available = (inventory.data.find(model => model.id === this.upstreamModel)?.peers ?? [])
      .flatMap(peer => {
        const parsed = peerSchema.safeParse(peer);
        if (!parsed.success) return [];
        const value = parsed.data, video = value.capabilities.video;
        if (value.protocol !== this.protocol || value.serviceId !== this.upstreamModel
          || !video.resolutions.includes(RESOLUTION)
          || video.requiredInputs.some(input => input !== "text" && !(this.requiresFirstFrame && input === "first_frame"))
          || (this.requiresFirstFrame && !video.requiredInputs.includes("first_frame"))
          || (this.protocol === "fal-video" && video.audio)
          || (this.protocol === "venice-video"
            && (!video.aspectRatios?.includes(this.requiresFirstFrame ? "21:9" : "9:16")
              || (!this.requiresFirstFrame && video.inputs?.some(input => input !== "text"))))) return [];
        const billing = billingSchema.safeParse(value.unitBillingModels[this.protocol]);
        if (!billing.success) return [];
        const parts = billing.data.components.filter(component =>
          (!component.match?.resolution || component.match.resolution === RESOLUTION)
          && (!component.match?.model || component.match.model === this.upstreamModel));
        return this.durations.filter(duration => video.durationsSeconds.includes(duration)).flatMap(duration => {
          const atoms = parts.reduce((total, component) => total + usdAtoms(component.priceUsd)
            * BigInt(component.unit === "video_seconds" ? duration : 1), 0n);
          if (atoms <= 0n || atoms > 10n ** 18n || atoms % 10n ** 12n !== 0n) return [];
          return [{ duration, seller: value.peerId, atoms }];
        });
      }).sort((a, b) => a.atoms < b.atoms ? -1 : a.atoms > b.atoms ? 1 : a.seller.localeCompare(b.seller));
    const byDuration = new Map<number, DurationOffer>();
    for (const { duration, seller, atoms } of available) {
      if (byDuration.has(duration)) continue;
      byDuration.set(duration, {
        seller,
        maximumUsd: (Number(atoms / 10n ** 12n) / 1_000_000).toFixed(6),
      });
    }
    this.offer = byDuration.size ? { keyId, expiresAt: Date.now() + 45_000, byDuration } : undefined;
  }

  catalog(): (ReturnType<ManagedMedia["catalog"]>[number] & { requiresFirstFrame?: boolean })[] {
    const offer = this.offer;
    if (!offer || offer.expiresAt <= Date.now()) return [];
    return [{
      id: this.modelId, name: this.requiresFirstFrame ? "HappyWan Image-to-Video (AntSeed)" : this.protocol === "venice-video" ? "HappyWan (AntSeed)" : "AntSeed video", modality: "video", provider: "Mycellios", processing: "external",
      currency: "credits", serviceFeeBasisPoints: 400, estimate: "maximum", voices: [],
      requiresFirstFrame: this.requiresFirstFrame,
      durations: this.durations.filter(duration => offer.byDuration.has(duration)),
      maximumCreditsMicrounits: Math.max(...Array.from(offer.byDuration.values(),
        price => managedCharge(price.maximumUsd, this.fundingCostBasisPoints).totalMicrounits)),
    }];
  }

  quote(raw: MediaRequest) {
    const request = MediaRequestSchema.parse(raw);
    const offer = this.offer;
    if (!offer || offer.expiresAt <= Date.now() || request.model !== this.modelId) throw new Error("managed_media_model_unavailable");
    const { duration } = request;
    const price = duration === undefined ? undefined : offer.byDuration.get(duration);
    if (request.kind !== "video" || !price || !request.prompt?.trim()
      || (request.firstFrame !== undefined && (!this.requiresFirstFrame || !validFirstFrame(request.firstFrame)))
      || Object.keys(request).some(key => !["model", "kind", "duration", "prompt", "firstFrame"].includes(key))) {
      throw new Error("managed_media_input_invalid");
    }
    return {
      ...price, modelId: this.modelId, keyId: offer.keyId, expiresAt: offer.expiresAt,
      fundingCostBasisPoints: this.fundingCostBasisPoints,
      maximumMicrounits: managedCharge(price.maximumUsd, this.fundingCostBasisPoints).totalMicrounits,
      billingContext: { contract: CONTRACT, seller: price.seller, keyId: offer.keyId, maximumUsd: price.maximumUsd,
        ...(this.protocol === "venice-video" ? { protocol: this.protocol, model: this.upstreamModel } : {}) },
      body: { model: price.seller + "@" + this.upstreamModel, prompt: request.prompt, resolution: RESOLUTION,
        ...(this.protocol === "venice-video"
          ? { duration: duration + "s", aspect_ratio: this.requiresFirstFrame ? "21:9" : "9:16",
              ...(request.firstFrame ? { image_url: request.firstFrame } : {}) }
          : { duration: String(duration) }) } as Record<string, unknown> & { max_tokens?: number },
    };
  }

  async execute(quote: Quote, _chunk?: unknown, save?: (job: unknown) => Promise<void>): Promise<ManagedTextResult> {
    if (!save || quote.expiresAt <= Date.now() || (await this.authenticate()).keyId !== quote.keyId) {
      throw new Error("antseed_video_submission_invalid");
    }
    if (this.requiresFirstFrame && !validFirstFrame(typeof quote.body.image_url === "string" ? quote.body.image_url : undefined)) {
      throw new Error("antseed_video_first_frame_required");
    }
    const routes = VIDEO_ROUTES[this.protocol];
    const job: Job = { id: "", model: this.modelId, kind: "video",
      data: { keyId: quote.keyId, seller: quote.seller, upstreamModel: this.upstreamModel,
        protocol: this.protocol, nonce: "mycellios-video-" + randomUUID() } };
    await save(job);
    const response = await this.request(routes.submit, quote.body, {
      "x-antseed-end-user": job.data.nonce + "-create",
      "x-mycellios-max-video-usdc": String(managedCharge(quote.maximumUsd).upstreamMicrounits),
    });
    const created = z.object({ [routes.idField]: identifier }).parse(await this.json(response));
    await save({ ...job, id: created[routes.idField]! });
    throw new Error("antseed_video_pending");
  }

  async poll(value: ManagedMediaJob, save: (job: ManagedMediaJob) => Promise<void>): Promise<ManagedTextResult | null> {
    const job = jobSchema.parse(value);
    const routes = VIDEO_ROUTES[job.data.protocol];
    const auth = await this.authenticate();
    if (auth.keyId !== job.data.keyId) throw new Error("antseed_video_payer_changed");
    if (!job.id) {
      // A lost create response may still have an accepted job in the key-scoped gateway log.
      const nonce = job.data.nonce + "-create";
      const rows = (await this.receiptRows(nonce, auth.cookie)).filter(row => row.endUser === nonce);
      if (!rows.length) return null;
      const row = rows[0]!;
      if (rows.length !== 1 || row.keyId !== auth.keyId || row.path !== routes.queue
        || row.model !== job.data.upstreamModel || row.method !== "POST") throw new Error("antseed_video_create_mismatch");
      if (!row.finishedAt || typeof row.status !== "number" || row.status < 200 || row.status >= 300) return null;
      const video = z.object({ action: z.literal("create"), jobId: identifier }).safeParse(row.video);
      if (!video.success || row.sellerPeerId !== job.data.seller) throw new Error("antseed_video_create_mismatch");
      job.id = video.data.jobId;
      await save(job);
    }
    if (!job.data.delivery) {
      const response = await this.request(routes.retrieve, {
        model: job.data.seller + "@" + job.data.upstreamModel, [routes.idField]: job.id,
      }, { "x-antseed-end-user": job.data.nonce });
      if (response.headers.get("content-type")?.split(";")[0] !== "video/mp4") {
        await this.bytes(response, 65_536);
        return null;
      }
      const deliveryTag = tag.safeParse(response.headers.get("x-antseed-gateway-tag"));
      const requestId = identifier.optional().safeParse(response.headers.get("x-antseed-request-id") ?? undefined);
      const responseSeller = response.headers.get("x-antseed-peer-id");
      if (!deliveryTag.success || !requestId.success || (responseSeller !== null && responseSeller !== job.data.seller)) {
        await response.body?.cancel();
        throw new Error("antseed_video_delivery_unattributed");
      }
      const bytes = await this.bytes(response, MAX_BYTES);
      if (bytes.length < 12 || bytes.toString("ascii", 4, 8) !== "ftyp") throw new Error("antseed_video_result_invalid");
      job.data.delivery = { tag: deliveryTag.data, requestId: requestId.data, bytes: bytes.toString("base64") };
      await save(job);
    }
    const delivery = job.data.delivery;
    const matches = (await this.receiptRows(delivery.tag, auth.cookie)).filter(row => row.tag === delivery.tag);
    if (!matches.length) return null;
    const videoReceipt = z.object({ action: z.enum(["delivery", "poll"]), jobId: identifier });
    const matchesJob = (row: Record<string, unknown>) => {
      const video = videoReceipt.safeParse(row.video);
      return row.keyId === auth.keyId && row.sellerPeerId === job.data.seller
        && row.endUser === job.data.nonce && row.path === routes.retrieve
        && row.method === "POST" && row.model === job.data.upstreamModel
        && video.success && video.data.jobId === job.id;
    };
    const paidReceipt = z.object({
      tag, spent: z.string(), video: z.object({ action: z.literal("delivery") }),
    });
    const paid = (row: Record<string, unknown>) => {
      const receipt = paidReceipt.safeParse(row);
      return row.status === 200 && row.costPending !== true && row.finishedAt
        && receipt.success && usdAtoms(receipt.data.spent) > 0n ? receipt.data : null;
    };
    const row = matches[0]!;
    if (matches.length !== 1 || !matchesJob(row)) throw new Error("antseed_video_receipt_mismatch");
    if (row.status !== 200 || !row.finishedAt) return null;
    let receipt = paid(row);
    if (!receipt) {
      // A cached download can stay cost-pending even after the original delivery settled.
      // Reuse only a finalized receipt for the same job.
      const history = await this.receiptRows(job.data.nonce, auth.cookie, 30);
      const prior = history.filter(matchesJob).map(paid).filter(candidate => candidate !== null);
      if (prior.length > 1) throw new Error("antseed_video_receipt_mismatch");
      receipt = prior[0] ?? null;
    }
    if (!receipt) return null;
    return { receiptId: "antseed-video:" + auth.keyId + ":" + receipt.tag, usd: receipt.spent, inputTokens: 0, outputTokens: 0,
      response: { model: this.modelId, provider: "Mycellios", kind: "video", video: true } };
  }

  async content(_id: string, value?: ManagedMediaJob): Promise<Buffer> {
    const delivery = jobSchema.parse(value).data.delivery;
    if (!delivery) throw new Error("antseed_video_result_unavailable");
    return Buffer.from(delivery.bytes, "base64");
  }
}
