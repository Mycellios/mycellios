import type {FastifyInstance,FastifyRequest} from "fastify";
import {DEMO_VIDEO_FORMATS,DEMO_VIDEO_MAX_SECONDS,DEMO_VIDEO_MODEL_ID,ManagedDemoVideoRequestSchema,
 type DemoVideoFormat,type ManagedDemoVideoJob,type ManagedDemoVideoRequest} from "../contracts/demo-video.js";
import type {ManagedGateway} from "./managed-gateway.js";
import {DEMO_VIDEO_USD_PER_SECOND_PER_FORMAT,DemoVideoRefused,type DemoVideoQuote,type ManagedDemoVideo} from "./managed-demo-video.js";
import type {ManagedPurchases} from "../economy/managed-purchases.js";

const SERVICE_KEY=/^[A-Za-z0-9_.:-]{8,128}$/;
const NOT_SUBMITTED=["insufficient_contribution_credits","managed_quote_expired_or_changed","managed_price_changed","managed_operator_budget_exceeded"];

/** /v1/managed/demo-video/{info,quote,execute,status,content}: recording billed on the person's Credits. */
export function mountManagedDemoVideo(app:FastifyInstance,provider:ManagedDemoVideo,
 gateway:ManagedGateway<ManagedDemoVideoRequest,DemoVideoQuote,ReturnType<ManagedDemoVideo["catalog"]>[number]>,
 purchases:ManagedPurchases,account:(req:FastifyRequest)=>{userId:string;apiKeyId:string|null}) {
 const bodyLimit=300_000;
 const ownRow=async(req:FastifyRequest,key:unknown)=>{
  if(typeof key!=="string"||!SERVICE_KEY.test(key))return null;
  const row=await purchases.find(account(req).userId,key);
  return row&&row.provider===provider.provider&&row.model===DEMO_VIDEO_MODEL_ID?row:null;
 };
 app.get("/v1/managed/demo-video/info",async req=>{
  account(req);
  return {enabled:true,provider:"Mycellios",model:DEMO_VIDEO_MODEL_ID,formats:DEMO_VIDEO_FORMATS,maxSeconds:DEMO_VIDEO_MAX_SECONDS,
   usdPerSecondPerFormat:DEMO_VIDEO_USD_PER_SECOND_PER_FORMAT,estimate:"maximum"};
 });
 app.post("/v1/managed/demo-video/quote",{bodyLimit},async req=>{
  return await gateway.quote(account(req).userId,ManagedDemoVideoRequestSchema.parse(req.body));
 });
 app.post("/v1/managed/demo-video/execute",{bodyLimit},async(req,reply)=>{
  const owner=account(req),input=req.body as {request?:unknown;quoteToken?:unknown},key=req.headers["idempotency-key"];
  if(typeof key!=="string"||!SERVICE_KEY.test(key)||typeof input?.quoteToken!=="string")return reply.code(400).send({error:{code:"managed_request_invalid"}});
  try {
   const request=ManagedDemoVideoRequestSchema.parse(input.request);
   // The purchase key doubles as the render service's Idempotency-Key.
   const result=await gateway.execute(owner.userId,owner.apiKeyId,key,request,input.quoteToken,undefined,{key,userId:owner.userId});
   return reply.code(result.status==="completed"?200:202).send(result);
  }catch(error){
   if(error instanceof DemoVideoRefused)return {status:"not_submitted",code:error.code,...(error.detail?{message:error.detail}:{})};
   const code=error instanceof Error?error.message:"";
   if(NOT_SUBMITTED.includes(code)&&!(await purchases.find(owner.userId,key)))return {status:"not_submitted",code};
   throw new Error("managed_demo_video_request_unconfirmed");
  }
 });
 app.post("/v1/managed/demo-video/status",async(req,reply)=>{
  const owner=account(req),row=await ownRow(req,(req.body as {idempotencyKey?:unknown})?.idempotencyKey);
  if(!row)return reply.code(404).send({error:{code:"managed_request_not_found"}});
  const key=(req.body as {idempotencyKey:string}).idempotencyKey,id=String(row.usage_id);
  if(row.state==="settled")return {status:"completed",response:JSON.parse(String(row.response_json))};
  if(row.state==="released")return {status:"failed",requestId:id};
  if(row.pending_receipt_json)return await gateway.reconcile(owner.userId,key);
  if(typeof row.remote_job_json!=="string")return {status:"pending_reconciliation",requestId:id};
  const lease=await purchases.claimPoll(id,owner.userId);
  if(lease===null)return {status:"running",requestId:id};
  try {
   let result;
   try {
    result=await provider.poll(JSON.parse(row.remote_job_json) as ManagedDemoVideoJob,job=>purchases.savePollJob(id,owner.userId,lease,job));
   }catch(error){
    // The service proved it has nothing billable: release the hold with no charge.
    if(error instanceof DemoVideoRefused){
     await gateway.failKnown(id,owner.userId,error.code);
     return {status:"failed",requestId:id,code:error.code,...(error.detail?{message:error.detail}:{})};
    }
    throw error;
   }
   if(!result)return {status:"running",requestId:id};
   // Concurrent polls serialise on the lease; a later one replays the persisted settlement.
   try {return await gateway.completeKnown(id,owner.userId,result);}
   catch{
    const latest=await purchases.find(owner.userId,key);
    if(latest?.state==="settled")return {status:"completed",response:JSON.parse(String(latest.response_json))};
    throw new Error("managed_demo_video_reconciliation_required");
   }
  }finally{await purchases.releasePoll(id,lease);}
 });
 app.post("/v1/managed/demo-video/content",async(req,reply)=>{
  const body=req.body as {idempotencyKey?:unknown;format?:unknown},row=await ownRow(req,body?.idempotencyKey);
  if(!row||row.state!=="settled"||typeof row.remote_job_json!=="string")return reply.code(404).send({error:{code:"managed_result_unavailable"}});
  const format=body.format===undefined?undefined:(DEMO_VIDEO_FORMATS as readonly unknown[]).includes(body.format)?body.format as DemoVideoFormat:null;
  if(format===null)return reply.code(400).send({error:{code:"managed_request_invalid"}});
  try {
   const bytes=await provider.content(JSON.parse(row.remote_job_json) as ManagedDemoVideoJob,format);
   return reply.type("video/mp4").header("cache-control","private, no-store").send(bytes);
  }catch{return reply.code(404).send({error:{code:"managed_result_unavailable"}});}
 });
}
