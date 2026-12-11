import {createHmac} from "node:crypto";
import {DEMO_VIDEO_MAX_SECONDS,DEMO_VIDEO_MODEL_ID,ManagedDemoVideoRequestSchema,
 type DemoVideoFormat,type DemoVideoScreenplay,type ManagedDemoVideoJob,type ManagedDemoVideoRequest} from "../contracts/demo-video.js";
import {managedCharge,unitCost,usdAtoms} from "../economy/managed-pricing.js";
import type {ManagedTextResult} from "./managed-openrouter.js";

/**
 * Owner-approved first-party cost contract (2026-12-11): 0.005 Credits (= USD) per output second
 * per format. It is defined here, never read from configuration. The quote is a maximum; the
 * settlement bills the seconds actually rendered.
 */
export const DEMO_VIDEO_USD_PER_SECOND_PER_FORMAT="0.005";

/** Render-service job ids and purchase keys are never interpolated unchecked into a path. */
const SERVICE_JOB_ID=/^[0-9a-f-]{36}$/;
const SERVICE_KEY=/^[A-Za-z0-9_.:-]{8,128}$/;
const MP4_NAME=/^video-(16x9|9x16|1x1)\.mp4$/;

export type DemoVideoQuote={maximumUsd:string;maximumMicrounits:number;expiresAt:number;
 body:Record<string,unknown>;seconds:number;request:ManagedDemoVideoRequest};

/** A refusal or failure that proves no render was billable: the hold may be released. */
export class DemoVideoRefused extends Error {
 readonly notSubmitted=true;
 constructor(readonly code:string,readonly detail?:string){super(code);this.name="DemoVideoRefused";}
}

/** Per-tenant identity: the same user always gets the same opaque tenant, never the raw user id. */
export function demoVideoTenantId(secret:string,userId:string):string {
 return ("u_"+createHmac("sha256",secret).update(userId).digest("base64url")).slice(0,64);
}

/**
 * Conservative duration of the finished video, from the screenplay alone. A scene lasts at least
 * its duration and, with a voiceover, as long as the speech needs; motion scenes add their actions.
 * Never above the service's own limit, so a quote can never promise more than it renders.
 */
export function estimateDemoVideoSeconds(screenplay:DemoVideoScreenplay,voice:boolean):number {
 let total=(screenplay.introMs??1500)+(screenplay.outroMs??1800);
 for(const scene of screenplay.scenes) {
  let ms=scene.durationMs??4200;
  if(voice&&scene.voiceover)ms=Math.max(ms,240+scene.voiceover.length*80+420);
  if(scene.motion)ms=Math.max(ms,160+(scene.actions??[]).reduce((sum,a)=>{
   const timed=a as {ms?:number;after?:number;wait?:number};
   return sum+(timed.wait??(timed.ms??800)+(timed.after??0));
  },0)+900);
  total+=ms;
 }
 return Math.min(DEMO_VIDEO_MAX_SECONDS,Math.max(1,Math.ceil(total/1000)));
}

type Settings={baseUrl:string;token:string;tenantSecret:string;fetch?:typeof fetch};
type View={status?:unknown;error?:unknown;files?:unknown};

/** Records a public website through the external render service. The token never leaves this class. */
export class ManagedDemoVideo {
 readonly provider="demo-video";
 private readonly base:string;private readonly token:string;private readonly secret:string;private readonly transport:typeof fetch;
 constructor(settings:Settings) {
  if(!settings.token||settings.token.length<32||!settings.tenantSecret||settings.tenantSecret.length<32)throw new Error("managed_demo_video_configuration_invalid");
  const url=new URL(settings.baseUrl);
  if(!["http:","https:"].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw new Error("managed_demo_video_configuration_invalid");
  this.base=url.href.replace(/\/$/,"");this.token=settings.token;this.secret=settings.tenantSecret;this.transport=settings.fetch??fetch;
 }
 async ensureFresh() {}
 catalog() {return [{id:DEMO_VIDEO_MODEL_ID,name:"Demo video",modality:"video",provider:"Mycellios",processing:"external"}];}
 tenant(userId:string){return demoVideoTenantId(this.secret,userId);}

 quote(raw:ManagedDemoVideoRequest):DemoVideoQuote {
  const request=ManagedDemoVideoRequestSchema.parse(raw);
  const seconds=estimateDemoVideoSeconds(request.screenplay,request.voice);
  const maximumUsd=unitCost(DEMO_VIDEO_USD_PER_SECOND_PER_FORMAT,seconds*request.formats.length);
  return {maximumUsd,maximumMicrounits:managedCharge(maximumUsd).totalMicrounits,expiresAt:Date.now()+60_000,seconds,request,
   // The recorder always encodes for the web, within what a chat attachment can hold.
   body:{url:request.url,screenplay:request.screenplay,formats:request.formats,voice:request.voice,quality:"web",maxBytes:request.maxBytes}};
 }

 private async call(path:string,tenant:string,init:{body?:unknown;key?:string;method?:string}={}):Promise<Response> {
  return this.transport(this.base+path,{
   method:init.method??(init.body===undefined?"GET":"POST"),redirect:"error",cache:"no-store",signal:AbortSignal.timeout(30_000),
   headers:{authorization:"Bearer "+this.token,"x-tenant-id":tenant,
    ...(init.body===undefined?{}:{"content-type":"application/json"}),
    ...(init.key?{"idempotency-key":init.key}:{})},
   ...(init.body===undefined?{}:{body:JSON.stringify(init.body)}),
  });
 }
 private async json(response:Response,max=100_000):Promise<Record<string,any>> {
  const declared=Number(response.headers.get("content-length")??0);
  if(declared>max){await response.body?.cancel().catch(()=>{});throw new Error("demo_video_response_invalid");}
  const bytes=await this.bytes(response,max);
  try{const value=JSON.parse(bytes.toString("utf8"));if(value&&typeof value==="object"&&!Array.isArray(value))return value;}catch{/* below */}
  throw new Error("demo_video_response_invalid");
 }
 private async bytes(response:Response,max:number):Promise<Buffer> {
  const reader=response.body?.getReader();if(!reader)throw new Error("demo_video_response_invalid");
  const parts:Uint8Array[]=[];let length=0;
  try{
   while(true){const v=await reader.read();if(v.done)break;length+=v.value.length;if(length>max)throw new Error("demo_video_output_too_large");parts.push(v.value);}
   return Buffer.concat(parts);
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 }
 /** A definitive 4xx means the service accepted nothing; anything else is uncertain and never a refusal. */
 private async refusal(response:Response):Promise<DemoVideoRefused|null> {
  if(response.status<400||response.status>=500||response.status===408||response.status===429){await response.body?.cancel().catch(()=>{});return null;}
  let detail:string|undefined;
  try {
   const body=await this.json(response,20_000);
   const issues=Array.isArray(body.error?.issues)?body.error.issues.slice(0,3).map((i:any)=>`${String(i?.path??"")}: ${String(i?.message??"")}`).join("; "):"";
   detail=[typeof body.error?.message==="string"?body.error.message:"",issues].filter(Boolean).join(" ").slice(0,300)||undefined;
  }catch{/* no detail */}
  return new DemoVideoRefused("demo_video_rejected",detail);
 }
 /** One POST per purchase key. The service answers a repeated key with the same job, never a second render. */
 private async submit(job:ManagedDemoVideoJob):Promise<string> {
  let response:Response;
  try{response=await this.call("/v1/jobs",job.tenant,{body:job.body,key:job.key});}
  catch{throw new Error("demo_video_submission_uncertain");}
  const refused=response.ok?null:await this.refusal(response);
  if(refused)throw refused;
  if(!response.ok||![200,202].includes(response.status)){await response.body?.cancel().catch(()=>{});throw new Error("demo_video_submission_uncertain");}
  const view=await this.json(response).catch(()=>{throw new Error("demo_video_submission_uncertain");});
  if(typeof view.id!=="string"||!SERVICE_JOB_ID.test(view.id))throw new Error("demo_video_submission_uncertain");
  return view.id;
 }

 /**
  * The purchase key is the idempotency key. The intent (including the exact body) is saved before
  * anything is sent, so a lost response is recovered by the same key, never by a second purchase.
  */
 async execute(q:DemoVideoQuote,_chunk?:unknown,save?:(job:unknown)=>Promise<void>,payload?:unknown):Promise<ManagedTextResult> {
  const input=payload as {key?:unknown;userId?:unknown}|undefined;
  if(!save||q.expiresAt<=Date.now()||typeof input?.key!=="string"||!SERVICE_KEY.test(input.key)||typeof input.userId!=="string"||!input.userId)
   throw new Error("demo_video_admission_invalid");
  const job:ManagedDemoVideoJob={id:"",key:input.key,tenant:this.tenant(input.userId),formats:q.request.formats,
   maxBytes:q.request.maxBytes,maximumUsd:q.maximumUsd,body:q.body};
  await save(job);
  const id=await this.submit(job);
  await save({...job,id});
  throw new Error("demo_video_pending");
 }

 /**
  * Reads the job. Only reads, except for a submission whose response was lost before an id was
  * saved: that one is repeated under its own Idempotency-Key and so returns the same job.
  */
 async poll(value:ManagedDemoVideoJob,save:(job:ManagedDemoVideoJob)=>Promise<void>):Promise<ManagedTextResult|null> {
  let job=value;
  if(!SERVICE_KEY.test(job.key))throw new Error("demo_video_job_invalid");
  if(!job.id){job={...job,id:await this.submit(job)};await save(job);}
  if(!SERVICE_JOB_ID.test(job.id))throw new Error("demo_video_job_invalid");
  let response:Response;
  try{response=await this.call("/v1/jobs/"+job.id,job.tenant);}
  catch{return null;}
  // Finished jobs expire after the service's retention window. A missing job renders nothing billable.
  if(response.status===404){await response.body?.cancel().catch(()=>{});throw new DemoVideoRefused("demo_video_job_missing");}
  if(!response.ok){await response.body?.cancel().catch(()=>{});return null;}
  const view=await this.json(response,200_000) as View;
  if(view.status==="queued"||view.status==="running")return null;
  if(view.status==="failed")
   throw new DemoVideoRefused("demo_video_failed",typeof view.error==="string"?view.error.slice(0,300):undefined);
  if(view.status!=="succeeded"||!Array.isArray(view.files))return null;
  let seconds=0;
  for(const format of job.formats) {
   const file=view.files.find((f:any)=>f?.name===`video-${format}.mp4`&&f.format===format) as {seconds?:unknown}|undefined;
   if(!file||typeof file.seconds!=="number"||!Number.isFinite(file.seconds)||file.seconds<=0||file.seconds>DEMO_VIDEO_MAX_SECONDS)
    throw new DemoVideoRefused("demo_video_failed","the recording has no usable video");
   seconds+=Math.ceil(file.seconds);
  }
  // Billing is per rendered second and per format, and never above what the person approved.
  let usd=unitCost(DEMO_VIDEO_USD_PER_SECOND_PER_FORMAT,seconds);
  if(usdAtoms(usd)>usdAtoms(job.maximumUsd))usd=job.maximumUsd;
  return {receiptId:"demo-video:"+job.id,usd,inputTokens:0,outputTokens:0,
   response:{model:DEMO_VIDEO_MODEL_ID,provider:"Mycellios",kind:"demo-video",video:true,formats:job.formats,seconds}};
 }

 /** The finished MP4 of one requested format, bounded and checked before any caller sees it. */
 async content(job:ManagedDemoVideoJob,format?:DemoVideoFormat):Promise<Buffer> {
  const chosen=format??job.formats[0];
  if(!chosen||!job.formats.includes(chosen)||!SERVICE_JOB_ID.test(job.id)||!MP4_NAME.test(`video-${chosen}.mp4`))throw new Error("demo_video_result_unavailable");
  const response=await this.call(`/v1/jobs/${job.id}/files/video-${chosen}.mp4`,job.tenant);
  if(!response.ok||response.headers.get("content-type")?.split(";")[0]!=="video/mp4"){await response.body?.cancel().catch(()=>{});throw new Error("demo_video_result_unavailable");}
  const bytes=await this.bytes(response,job.maxBytes);
  if(bytes.length<12||bytes.toString("ascii",4,8)!=="ftyp")throw new Error("demo_video_result_invalid");
  return bytes;
 }
}
