import type { FastifyInstance,FastifyRequest } from "fastify";
import { MediaRequestSchema,type ManagedMedia,type ManagedMediaJob,type MediaRequest } from "./managed-media.js";
import {sharedModel,type SharedMedia} from "./shared-gpu.js";
import type { GatewayQuote,ManagedGateway } from "./managed-gateway.js";
import type { ManagedPurchases } from "../economy/managed-purchases.js";
import type { ManagedTextResult } from "./managed-openrouter.js";

type MediaCatalogModel = ReturnType<ManagedMedia["catalog"]>[number];
type MediaProvider = Pick<ManagedMedia,"ensureFresh"> & {
 provider:string;
 requiresFirstFrame?(model: string): boolean;
 poll(job:ManagedMediaJob,save:(job:ManagedMediaJob)=>Promise<void>):Promise<ManagedTextResult|null>;
 content(id:string,job:ManagedMediaJob):Promise<Buffer>;
};

export function mountManagedMediaRoutes<Q extends GatewayQuote>(app:FastifyInstance, provider:MediaProvider,
 gateway:ManagedGateway<MediaRequest,Q,MediaCatalogModel>, purchases:ManagedPurchases,
 account:(req:FastifyRequest)=>{userId:string;apiKeyId:string|null},
 pool?:{provider:SharedMedia;gateway:ManagedGateway<MediaRequest,ReturnType<SharedMedia["quoteForAccount"]>,MediaCatalogModel>}) {
 if(pool){
  const timer=setInterval(()=>void purchases.expireSharedMedia().catch(()=>app.log.error("shared_media_expiry_failed")),60000);
  timer.unref();
  app.addHook("onClose",async()=>{clearInterval(timer);});
 }
 function choose(model:string) {
  if(!sharedModel(model))return gateway;
  if(!pool)throw new Error("managed_model_unavailable");
  return pool.gateway;
 }
 app.get("/v1/managed/media/models",async req=>{const owner=account(req);
  const extra=pool && await pool.provider.consent.accepted(owner.userId)?pool.provider.catalog():[];
  return {provider:"Mycellios",data:[...await gateway.catalog(true),...extra]};});
 app.post("/v1/managed/media/quote",{bodyLimit:12_000_000},async(req)=>{
  const owner=account(req),input=MediaRequestSchema.parse(req.body);
  return await choose(input.model).quote(owner.userId,input);
 });
 app.post("/v1/managed/media/execute",{bodyLimit:12_000_000},async(req,reply)=>{
  const owner=account(req),input=req.body as {request:unknown;quoteToken:string},key=req.headers["idempotency-key"];
  if(typeof key!=="string" || typeof input?.quoteToken!=="string")return reply.code(400).send({error:{code:"managed_request_invalid"}});
  try {
   const generation=MediaRequestSchema.parse(input.request);
   if(!sharedModel(generation.model) && provider.requiresFirstFrame?.(generation.model) && !generation.firstFrame)return reply.code(400).send({error:{code:"managed_media_first_frame_required"}});
   const result=await choose(generation.model).execute(owner.userId,owner.apiKeyId,key,generation,input.quoteToken);
   return reply.code(result.status==="completed"?200:202).send(result);
  }catch(error){
   const code=error instanceof Error?error.message:"";
   if(pool){
    const row=await purchases.find(owner.userId,key);
    if(row?.provider===pool.provider.provider && row.state==="released")
     return {status:"not_submitted",code:"managed_request_refused"};
   }
   if(["insufficient_contribution_credits","managed_quote_expired_or_changed","managed_price_changed","managed_operator_budget_exceeded"].includes(code)
      &&!(await purchases.find(owner.userId,key)))return {status:"not_submitted",code};
   throw new Error("managed_media_request_unconfirmed");
  }
 });
 app.post("/v1/managed/media/status",async(req,reply)=>{
  const owner=account(req), key=(req.body as {idempotencyKey?:unknown})?.idempotencyKey;
  if(typeof key!=="string" || key.length<8 || key.length>200)return reply.code(400).send({error:{code:"managed_request_invalid"}});
  const row=await purchases.find(owner.userId,key);
  const backend=row && sharedModel(String(row.model))?pool?.provider:provider;
  if(!backend)return reply.code(404).send({error:{code:"managed_result_unavailable"}});
  if(!row||row.provider!==backend.provider||!String(row.model).startsWith("mycellios/media/"))return reply.code(404).send({error:{code:"managed_request_not_found"}});
  if(pool && backend===pool.provider && row.state==="released")return {status:"not_submitted",code:"shared_gpu_no_charge"};
  if(row.state==="settled")return {status:"completed",response:JSON.parse(String(row.response_json))};
  if(row.pending_receipt_json)return await choose(String(row.model)).reconcile(owner.userId,key);
  if(typeof row.remote_job_json!=="string")return {status:"pending_reconciliation",requestId:row.usage_id};
  const lease=await purchases.claimPoll(String(row.usage_id),owner.userId);
  if(lease===null)return {status:"running",requestId:row.usage_id};
  try {
  const result=await backend.poll(JSON.parse(row.remote_job_json),job=>purchases.savePollJob(String(row.usage_id),owner.userId,lease,job));
  if(!result)return {status:"running",requestId:row.usage_id};
  // Concurrent polls may both see completion. The billing claim serializes inside the wallet;
  // a later poll replays the persisted response instead of making another paid request.
  try {return await choose(String(row.model)).completeKnown(String(row.usage_id),owner.userId,result);}
  catch {const latest=await purchases.find(owner.userId,key);if(latest?.state==="settled")return {status:"completed",response:JSON.parse(String(latest.response_json))};throw new Error("managed_media_reconciliation_required");}
  }finally{await purchases.releasePoll(String(row.usage_id),lease);}
 });
 app.post("/v1/managed/media/content",async(req,reply)=>{
  const owner=account(req),key=(req.body as {idempotencyKey?:unknown})?.idempotencyKey;
  if(typeof key!=="string" || key.length>200)return reply.code(400).send({error:{code:"managed_request_invalid"}});
  const row=await purchases.find(owner.userId,key);
  const backend=row && sharedModel(String(row.model))?pool?.provider:provider;
  if(!backend)return reply.code(404).send({error:{code:"managed_result_unavailable"}});
  if(row?.provider!==backend.provider||!String(row.model).startsWith("mycellios/media/")||row?.state!=="settled" || typeof row.remote_job_json!=="string")return reply.code(404).send({error:{code:"managed_result_unavailable"}});
  const job=JSON.parse(row.remote_job_json) as ManagedMediaJob;
  if(job.kind!=="video")return reply.code(404).send({error:{code:"managed_result_unavailable"}});
  return reply.type("video/mp4").header("cache-control","private, no-store").send(await backend.content(job.id,job));
 });
}
