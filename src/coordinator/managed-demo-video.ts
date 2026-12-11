import {createHmac} from "node:crypto";
import {DEMO_VIDEO_MAX_SECONDS,DEMO_VIDEO_MODEL_ID,ManagedDemoVideoRequestSchema,
 type DemoVideoFormat,type DemoVideoScreenplay,type ManagedDemoVideoJob,type ManagedDemoVideoRequest} from "../contracts/demo-video.js";
import {managedCharge,unitCost,usdAtoms} from "../economy/managed-pricing.js";
import type {ManagedTextResult} from "./managed-openrouter.js";

/**
 * Owner-approved first-party cost contract (2026-12-11): 0.005 Credits (= USD) per output second
 * per format upstream, PLUS the standard 4% managed service fee every managed purchase carries
 * (0.0052 Credits per second per format effective; the price card shows the fee-inclusive ceiling).
 * It is defined here, never read from configuration. The quote is a maximum; the settlement bills
 * the seconds actually rendered.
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

type Timed={ms?:number;after?:number;wait?:number;scroll?:unknown;type?:{text:string;submit?:boolean;replace?:boolean};click?:unknown;hover?:unknown;move?:unknown;press?:unknown};
/** Pointer travel of one motion action: its own duration, else the engine's longest default. */
const travel=(a:Timed,max:number)=>a.ms??max;
/** Time the engine waits for a target to be uncovered and re-aims the pointer at it, both at their worst. */
const POINTER_SLACK_MS=1000;
/** The engine types a character in at most 110 ms, 180 ms for a space and 310 ms after punctuation. */
const typingMs=(text:string)=>Array.from(text).reduce((sum,ch)=>sum+(/[,.!?;:]/.test(ch)?310:ch===" "?180:110),0);
/**
 * Upper bound of what one motion action takes in the engine (`src/engine/motion.mjs`): pointer travel
 * (at most 1050 ms, scrolling 1400 ms), waiting and re-aiming, the press, the exact holds of typing
 * (140 ms, 180 ms to replace, 260 ms to submit), every typed character at its own worst, then the
 * pause after the action (at most 420 ms by default).
 */
function motionActionMs(a:Timed):number {
 if(a.wait!==undefined)return a.wait;
 const after=a.after??420;
 if(a.type)return travel(a,1050)+POINTER_SLACK_MS+200+140+(a.type.replace===false?0:180)+typingMs(a.type.text)+(a.type.submit?260:0)+after;
 if(a.scroll!==undefined)return travel(a,1400)+after;
 if(a.click!==undefined)return travel(a,1050)+POINTER_SLACK_MS+200+after;
 if(a.hover!==undefined||a.move!==undefined)return travel(a,1050)+POINTER_SLACK_MS/2+after;
 return after;
}

/** Whole-word, case-insensitive respelling, longest word first, exactly as the voice engine does it. */
function respell(text:string,pronounce:Record<string,string>|undefined):string {
 const words=Object.keys(pronounce??{}).sort((a,b)=>b.length-a.length);
 if(!words.length)return text;
 const pattern=new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join("|")})(?![\\p{L}\\p{N}])`,"giu");
 const lookup=new Map(words.map(w=>[w.toLowerCase(),pronounce![w]!]));
 return text.replace(pattern,match=>lookup.get(match.toLowerCase())??match);
}
/**
 * What speaking costs, per character, at its worst: acronyms, digits and symbols are read out in many
 * words, so they weigh far more than lowercase letters (measured against the real voice).
 */
function speechMs(text:string):number {
 let ms=0;
 for(const ch of Array.from(text)) {
  if(/\p{Ll}/u.test(ch))ms+=80;
  else if(ch===" ")ms+=40;
  else if(/[,.!?;:\-]/.test(ch))ms+=150;
  else if(/[\p{Lu}\p{N}]/u.test(ch))ms+=250;
  else ms+=300;
 }
 return ms;
}

/** Margin over the sum of worst cases, for what the engine does that this model does not see. */
const SAFETY_MARGIN=1.25;

function screenplayMilliseconds(screenplay:DemoVideoScreenplay,voice:boolean):number {
 let total=(screenplay.introMs??1500)+(screenplay.outroMs??1800);
 for(const scene of screenplay.scenes) {
  let ms=scene.durationMs??4200;
  const spoken=voice?respell((scene.voiceover??scene.caption??"").trim(),screenplay.voice?.pronounce):"";
  if(spoken)ms=Math.max(ms,240+speechMs(spoken)+420);
  if(scene.motion)ms=Math.max(ms,900+160+(scene.actions??[]).reduce((sum,a)=>sum+motionActionMs(a as Timed),0)+900);
  total+=ms;
 }
 return total;
}

/**
 * Conservative (never low) duration of the finished video in milliseconds, from the screenplay alone,
 * following the engine: a scene lasts at least its duration (4200 ms by default), with a voice at least
 * as long as the speech needs (the voiceover, else the caption, respelled; 240 ms lead-in, speech and
 * 420 ms tail), and a motion scene at least as long as its 650/250 ms lead and tail (900 ms), its 160 ms
 * lead-in, its actions and its 900 ms hold. The sum of those worst cases carries a 25% margin. The
 * render service is told this number as a hard bound and fails the job if the recording exceeds it.
 */
export function demoVideoMilliseconds(screenplay:DemoVideoScreenplay,voice:boolean):number {
 return Math.ceil(screenplayMilliseconds(screenplay,voice)*SAFETY_MARGIN);
}

/** The estimate in whole seconds, never above the service's own limit. See `demoVideoMilliseconds`. */
export function estimateDemoVideoSeconds(screenplay:DemoVideoScreenplay,voice:boolean):number {
 return Math.min(DEMO_VIDEO_MAX_SECONDS,Math.max(1,Math.ceil(demoVideoMilliseconds(screenplay,voice)/1000)));
}

type Settings={baseUrl:string;token:string;tenantSecret:string;fetch?:typeof fetch};
type View={status?:unknown;error?:unknown;files?:unknown};
/** Jobs the service has accepted but not finished: only reading them says more. */
const IN_PROGRESS=new Set(["storing","queued","running"]);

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
  // A recording the service would cut at its limit is refused up front, never quoted as if it fit.
  // (Judged on the worst cases without the margin: the margin only widens the bound the service enforces.)
  if(screenplayMilliseconds(request.screenplay,request.voice)>DEMO_VIDEO_MAX_SECONDS*1000)throw new DemoVideoRefused("demo_video_too_long");
  const seconds=estimateDemoVideoSeconds(request.screenplay,request.voice);
  const maximumUsd=unitCost(DEMO_VIDEO_USD_PER_SECOND_PER_FORMAT,seconds*request.formats.length);
  return {maximumUsd,maximumMicrounits:managedCharge(maximumUsd).totalMicrounits,expiresAt:Date.now()+60_000,seconds,request,
   // The recorder always encodes for the web, within what a chat attachment can hold.
   body:{url:request.url,screenplay:request.screenplay,formats:request.formats,voice:request.voice,quality:"web",maxBytes:request.maxBytes,
    // What was quoted is the most the service may record: it fails the job instead of rendering more.
    maxDurationMs:seconds*1000}};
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
 /**
  * Only answers that prove the service created nothing are refusals: on the first submission a payload it
  * rejected (400, 413, 415, 422) and a full queue (429, checked after the key lookup, so a known key never gets one).
  * On the first submission 401/403 prove nothing was created either, but they are the operator's
  * problem, so they carry no upstream text. On a repeated submission only 429 refuses; everything else
  * (401, 403, 404, 405, 409, 5xx and even 400/413/415/422) stays uncertain: an earlier attempt may have
  * created the job.
  */
 private async refusal(response:Response,initial:boolean):Promise<DemoVideoRefused|null> {
  const status=response.status;
  if(status===429){await response.body?.cancel().catch(()=>{});return new DemoVideoRefused("demo_video_busy");}
  if(initial&&(status===401||status===403)){await response.body?.cancel().catch(()=>{});return new DemoVideoRefused("demo_video_unavailable");}
  // A repeated submission is checked against more than the payload (the site's DNS, for one), so a
  // payload refusal then proves nothing about the job the first attempt may have created.
  if(!initial||![400,413,415,422].includes(status)){await response.body?.cancel().catch(()=>{});return null;}
  let detail:string|undefined;
  try {
   const body=await this.json(response,20_000);
   const issues=Array.isArray(body.error?.issues)?body.error.issues.slice(0,3).map((i:any)=>`${String(i?.path??"")}: ${String(i?.message??"")}`).join("; "):"";
   detail=[typeof body.error?.message==="string"?body.error.message:"",issues].filter(Boolean).join(" ").slice(0,300)||undefined;
  }catch{/* no detail */}
  return new DemoVideoRefused("demo_video_rejected",detail);
 }
 /** One POST per purchase key. The service answers a repeated key with the same job, never a second render. */
 private async submit(job:ManagedDemoVideoJob,initial:boolean):Promise<{id:string;status:unknown}> {
  let response:Response;
  try{response=await this.call("/v1/jobs",job.tenant,{body:job.body,key:job.key});}
  catch{throw new Error("demo_video_submission_uncertain");}
  const refused=response.ok?null:await this.refusal(response,initial);
  if(refused)throw refused;
  if(!response.ok||![200,202].includes(response.status)){await response.body?.cancel().catch(()=>{});throw new Error("demo_video_submission_uncertain");}
  const view=await this.json(response).catch(()=>{throw new Error("demo_video_submission_uncertain");});
  if(typeof view.id!=="string"||!SERVICE_JOB_ID.test(view.id))throw new Error("demo_video_submission_uncertain");
  return {id:view.id,status:view.status};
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
  const {id}=await this.submit(job,true);
  await save({...job,id});
  throw new Error("demo_video_pending");
 }

 /**
  * Reads the job. Only reads, except for a submission whose response was lost before an id was
  * saved: that one is repeated under its own Idempotency-Key, and so returns the same job, but only
  * when the caller knows no submission is still in flight (`recover`). A job the repeated
  * submission just returned is not yet readable while the service stores it: that is pending.
  */
 async poll(value:ManagedDemoVideoJob,save:(job:ManagedDemoVideoJob)=>Promise<void>,options:{recover?:boolean}={}):Promise<ManagedTextResult|null> {
  let job=value,fresh=false;
  if(!SERVICE_KEY.test(job.key))throw new Error("demo_video_job_invalid");
  if(!job.id){
   if(!options.recover)return null;
   const submitted=await this.submit(job,false);
   job={...job,id:submitted.id};await save(job);
   if(typeof submitted.status==="string"&&IN_PROGRESS.has(submitted.status))return null;
   fresh=true;
  }
  if(!SERVICE_JOB_ID.test(job.id))throw new Error("demo_video_job_invalid");
  let response:Response;
  try{response=await this.call("/v1/jobs/"+job.id,job.tenant);}
  catch{return null;}
  // Finished jobs expire after the service's retention window. A missing job renders nothing billable,
  // except right after a repeated submission, whose job the service may still be storing.
  if(response.status===404){await response.body?.cancel().catch(()=>{});if(fresh)return null;throw new DemoVideoRefused("demo_video_job_missing");}
  if(!response.ok){await response.body?.cancel().catch(()=>{});return null;}
  const view=await this.json(response,200_000) as View;
  if(typeof view.status==="string"&&IN_PROGRESS.has(view.status))return null;
  if(view.status==="failed")
   throw new DemoVideoRefused("demo_video_failed",typeof view.error==="string"?view.error.slice(0,300):undefined);
  if(view.status!=="succeeded"||!Array.isArray(view.files))return null;
  let seconds=0;
  for(const format of job.formats) {
   const file=view.files.find((f:any)=>f?.name===`video-${format}.mp4`&&f.format===format) as {seconds?:unknown;bytes?:unknown}|undefined;
   if(!file||typeof file.seconds!=="number"||!Number.isFinite(file.seconds)||file.seconds<=0||file.seconds>DEMO_VIDEO_MAX_SECONDS)
    throw new DemoVideoRefused("demo_video_failed","the recording has no usable video");
   // Never settle before the output is verified: every requested file exists and fits the attachment size.
   if(typeof file.bytes!=="number"||!Number.isSafeInteger(file.bytes)||file.bytes<=0||file.bytes>job.maxBytes)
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
 /**
  * Deletes a finished job from the service so it stops counting against the tenant's stored-jobs cap.
  * Best effort: a failure only leaves the job to the service's own retention window. The service
  * keeps outputs for 24 h by default, far longer than any status poll; deleting is done only after
  * every requested format was fetched.
  */
 async remove(job:ManagedDemoVideoJob):Promise<void> {
  if(!SERVICE_JOB_ID.test(job.id))return;
  try{const response=await this.call("/v1/jobs/"+job.id,job.tenant,{method:"DELETE"});await response.body?.cancel().catch(()=>{});}
  catch{/* retention removes it */}
 }
}
