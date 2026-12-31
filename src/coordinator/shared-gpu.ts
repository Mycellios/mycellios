import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { managedCharge } from "../economy/managed-pricing.js";
import type { ManagedMediaJob, MediaRequest } from "./managed-media.js";
import type { ManagedTextResult } from "./managed-openrouter.js";
import type { Model } from "../contracts/standalone-gguf.js";

export const sharedNotice = "shared-gpu-v2-50-200-10000-50000";
const endpoint = z.string().regex(/^https:\/\/[a-z0-9-]+\.salad\.cloud$/);
const settings = z.strictObject({
  muse: endpoint.optional(), media: endpoint.optional(), museOnly: z.literal(true).optional(),
  qwen: endpoint.optional(),
  key: z.string().trim().min(16).regex(/^[!-~]+$/),
});
export function sharedConfig(path?: string) {
  if (!path) return;
  const parsed = settings.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success || (parsed.data.museOnly && !parsed.data.muse)
    || (parsed.data.qwen && parsed.data.muse)) throw new Error("invalid_shared_gpu_settings");
  return parsed.data;
}
type Config = z.infer<typeof settings>;
function call(config: Config, url: string, signal: AbortSignal, body?: unknown) {
  return fetch(url, { method: body ? "POST" : "GET", redirect: "error", signal,
    headers: { "Salad-Api-Key": config.key, "Content-Type": "application/json" },
    ...(body ? {body: JSON.stringify(body)} : {}) });
}

// Qwen4 replaces Muse on the dedicated pool, never beside it.
// Choose once, before dispatch. Never replay an inference after a network error.
export class SharedMuse {
  static readonly context = 32768;
  static readonly longContext = 131072;
  private capacity: number = SharedMuse.context;
  get context() { return this.capacity; }
  get dedicated() { return this.config.museOnly === true || this.vision; }
  get model(): Model { return this.config.qwen ? "qwen4-35b-a3b" : "muse"; }
  get vision() { return this.config.qwen !== undefined; }
  private get url() { return this.config.qwen ?? this.config.muse; }
  private get served() { return this.config.qwen ? "qwen4-3090" : "muse-3090"; }
  async ready(): Promise<boolean> {
    if (!this.url || Date.now() < this.pauseUntil) return false;
    const r = await call(this.config, this.url + "/v1/models", AbortSignal.timeout(2500));
    if (!r.ok) {
      await r.body?.cancel();
      return false;
    }
    const catalog = z.object({ data: z.array(z.object({
      id: z.string(), meta: z.object({ n_ctx: z.int() }).optional(),
    })) }).safeParse(await r.json());
    if (!catalog.success) return false;
    const size = catalog.data.data.find(m => m.id === this.served)?.meta?.n_ctx;
    if ((this.vision || size !== SharedMuse.context) && !(this.dedicated && size === SharedMuse.longContext)) return false;
    this.capacity = size;
    return true;
  }
  private next = 0;
  private pauseUntil = 0;
  constructor(private readonly config: Config) {}
  choose(tokens: number) {
    return !!this.url && tokens <= SharedMuse.context && Date.now() >= this.pauseUntil && ++this.next % 4 !== 0;
  }
  // Only after authorization. Never send a completion if template sizing fails.
  async checkLongPrompt(body: object, output: number, signal: AbortSignal) {
    try {
      if (!this.dedicated || this.context !== SharedMuse.longContext) throw new Error();
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
      const post = async (path: string, input: object) => {
        const r = await call(this.config, this.url + path, deadline, input);
        if (!r.ok) { await r.body?.cancel(); throw new Error(); }
        return r.json();
      };
      const { prompt } = z.object({ prompt: z.string().min(1) }).parse(
        await post("/apply-template", { ...body, model: this.served }));
      const { tokens } = z.object({ tokens: z.array(z.number()).min(1) }).parse(
        await post("/tokenize", { content: prompt, add_special: true, parse_special: true }));
      if (tokens.length + output + 1024 <= this.context) return;
    } catch {
      throw Object.assign(new Error("managed_request_refused"), { notSubmitted: true });
    }
    throw Object.assign(new Error("managed_request_invalid"), { notSubmitted: true });
  }
  async run(body: object, signal: AbortSignal) {
    if (Date.now() < this.pauseUntil) throw Object.assign(new Error("managed_request_refused"), { notSubmitted: true });
    try {
      const response = await call(this.config, this.url + "/v1/chat/completions",
        AbortSignal.any([signal, AbortSignal.timeout(600_000)]),
        { ...body, model: this.served, cache_prompt: false });
      if (!response.ok) this.pauseUntil = Date.now() + 30_000;
      return response;
    } catch (error) {
      this.pauseUntil = Date.now() + 30_000;
      throw error;
    }
  }
}

// Pre-fee decimal amounts. The gateway rounds up once, after its 4% fee.
const offers = [
  { id: "mycellios/media/qwen-image", name: "Qwen Image 2.1", kind: "image", usd: "0.009615384615384615" },
  { id: "mycellios/media/minimax-h3", name: "MiniMax H3", kind: "video", usd: "0.048076923076923076" },
] as const;
export const sharedModel = (model: string) => offers.some(o => o.id === model);
type Save = (job: ManagedMediaJob) => Promise<void>;
type Quote = ReturnType<SharedMedia["quoteForAccount"]>;
const invalid = () => new Error("managed_media_result_invalid");
export class SharedMedia {
  readonly provider = "shared-gpu";
  constructor(private readonly config: Config, readonly consent: { accepted(id:string): Promise<boolean> }) {
    if (!config.media) throw new Error("missing_shared_media_host");
  }
  async ensureFresh() {}
  catalog() {
    return offers.map(o => ({ id:o.id, name:o.name, modality:o.kind, provider:"Mycellios",
      processing:"external", currency:"credits", serviceFeeBasisPoints:400,
      maximumCreditsMicrounits:managedCharge(o.usd).totalMicrounits, estimate:"maximum",
      voices:[] as string[], durations:o.kind === "video" ? [5] : [] }));
  }
  quote(): never { throw new Error("managed_vast_consent_required"); }
  quoteForAccount(req: MediaRequest, account: string) {
    const offer = offers.find(o => o.id === req.model && o.kind === req.kind);
    if (!offer || !req.prompt?.trim() || req.duration !== (offer.kind === "video" ? 5 : undefined)
      || Object.keys(req).some(k => !["model","kind","prompt","duration"].includes(k)))
      throw new Error("managed_media_input_invalid");
    return { maximumUsd:offer.usd, maximumMicrounits:managedCharge(offer.usd).totalMicrounits,
      expiresAt:Date.now()+60_000, billingContext:{notice:sharedNotice}, offer,
      body:{kind:offer.kind, prompt:req.prompt} as {kind:string;prompt:string;max_tokens?:number},
      authorize:async () => {
        if (!account || !await this.consent.accepted(account)) throw new Error("managed_vast_consent_required");
      }};
  }
  async execute(q: Quote, _chunk?: unknown, save?: Save): Promise<ManagedTextResult> {
    const job = {id:randomUUID(),model:q.offer.id,kind:q.offer.kind};
    if (!save) throw new Error("managed_media_persistence_required");
    try { await save(job); await q.authorize(); }
    catch (error) { throw Object.assign(new Error("managed_request_refused",{cause:error}),{notSubmitted:true}); }
    const r = await call(this.config,this.config.media+"/jobs",AbortSignal.timeout(15000),{...q.body,id:job.id});
    await r.body?.cancel();
    if ([400,401,403,409,429].includes(r.status))
      throw Object.assign(new Error("managed_request_refused"),{notSubmitted:true,status:r.status});
    if (r.status !== 202) throw new Error("managed_upstream_unavailable");
    throw new Error("managed_media_job_pending");
  }
  async poll(job:ManagedMediaJob,save:Save): Promise<ManagedTextResult|null> {
    const offer = offers.find(o=>o.id===job.model && o.kind===job.kind);
    if (!offer || !z.uuid().safeParse(job.id).success) throw invalid();
    const video = offer.kind === "video";
    const result = (response:object,usd=offer.usd):ManagedTextResult => ({
      response:{kind:job.kind,model:job.model,...response},receiptId:"shared:"+job.id,
      inputTokens:0,outputTokens:0,usd });
    if (video && job.data?.mp4) return result({video:{jobId:job.id}});
    const r = await call(this.config,this.config.media+"/jobs/"+job.id,AbortSignal.timeout(60000));
    if (r.status===202 || r.status===404) { await r.body?.cancel(); return null; }
    if (r.headers.get("x-job-id") !== job.id) { await r.body?.cancel(); throw invalid(); }
    if (r.status===410) { await r.body?.cancel(); return {...result({status:"failed",error:"upstream_job_failed"}),usd:"0"}; }
    const size = Number(r.headers.get("content-length"));
    if (!r.ok || !r.body || !Number.isSafeInteger(size) || size < 12 || size > (video ? 20 : 8)*1024*1024
      || r.headers.get("content-encoding") || r.headers.get("content-type") !== (video?"video/mp4":"image/png")) {
      await r.body?.cancel(); throw invalid();
    }
    const bytes=Buffer.from(await r.arrayBuffer());
    if (bytes.length!==size || (video ? bytes.toString("ascii",4,8)!=="ftyp"
      : bytes.toString("hex",0,8)!=="89504e470d0a1a0a")) throw invalid();
    if (!video) return result({images:[{media_type:"image/png",b64_json:bytes.toString("base64")}]});
    await save({...job,data:{mp4:bytes.toString("base64")}});
    return result({video:{jobId:job.id}});
  }
  async content(id:string,job:ManagedMediaJob) {
    if (job.id!==id || typeof job.data?.mp4!=="string") throw invalid();
    return Buffer.from(job.data.mp4,"base64");
  }
}
