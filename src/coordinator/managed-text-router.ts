import { FREE_ROUTE_ID } from "./managed-free-offers.js";
import { isDirectFree } from "../contracts/managed-provider.js";
import { isVast, type MuseAdmission } from "./managed-vast-queue.js";
import type {ManagedModel,ManagedTextRoute} from "../contracts/managed-provider.js";
import {MANAGED_KOKORO_MODEL} from "../contracts/speech.js";
import type {GatewayProvider,GatewayQuote} from "./managed-gateway.js";
import type {ManagedTextRequest,ManagedTextResult} from "./managed-openrouter.js";

const zero = (price: string) => /^0(?:\.0+)?$/.test(price);

export class VastCatalogUnavailable extends Error {}

type Chunk=(v:Record<string,unknown>)=>void;
type Submitted=(job:unknown)=>Promise<void>;
interface BackendQuote extends GatewayQuote {run(chunk?:Chunk,submitted?:Submitted,payload?:unknown,client?:AbortSignal):Promise<ManagedTextResult>}
export interface ManagedTextBackend {
 museAdmission?(request: ManagedTextRequest, hint: unknown): MuseAdmission | undefined;
 readonly id:string;ensureFresh(request?:ManagedTextRequest):Promise<void>;catalog():ManagedModel[];quote(request:ManagedTextRequest,accountId?:string):BackendQuote;
 recover?(job:unknown,signal?:AbortSignal,onMissing?:()=>void,audit?:(usd:string,receiptId:string)=>void):Promise<ManagedTextResult|null>;
}
/** Keep each adapter's quote type paired with its own execute implementation. */
export function managedTextBackend<Q extends GatewayQuote>(id:string,adapter:GatewayProvider<ManagedTextRequest,Q,ManagedModel>):ManagedTextBackend {
 return {id,ensureFresh:()=>adapter.ensureFresh(),catalog:()=>adapter.catalog(),...(adapter.recover?{recover:(job:unknown,signal?:AbortSignal,onMissing?:()=>void,audit?:(usd:string,receiptId:string)=>void)=>adapter.recover!(job,signal,onMissing,audit)}:{}),quote:(request,accountId)=>{
  const q=adapter.quote(request,accountId);return {...q,run:(chunk,submitted,payload)=>adapter.execute(q,chunk,submitted,payload)};
 }};
}
export interface RoutedTextQuote extends GatewayQuote {
 provider:string;publicModel:string;inner:BackendQuote;
 body:{max_tokens?:number;route:{backend:string;model:string;publicModel:string};request:GatewayQuote["body"]};
}

/** First-party model names with private, operator-selected transport. No fallback or payer switching. */
export class ManagedTextRouter {
 readonly provider="mycellios";
 private readonly backends=new Map<string,ManagedTextBackend>();
 private readonly unavailable=new Set<string>();
 private readonly routes:readonly ManagedTextRoute[];
 constructor(backends:readonly ManagedTextBackend[],routes:readonly ManagedTextRoute[]=[]) {
  for(const b of backends){if(!/^[a-z][a-z0-9-]{0,63}$/.test(b.id)||this.backends.has(b.id))throw new Error("managed_backend_invalid");this.backends.set(b.id,b);}
  if(!backends.length||routes.length>100)throw new Error("managed_routes_invalid");
  const ids=new Set<string>();
  for(const r of routes){if(!r||typeof r.id!=="string"||!/^mycellios\/managed\/[A-Za-z0-9._:/-]{1,180}$/.test(r.id)||ids.has(r.id)||isDirectFree(r.id)||r.backend==="direct-free"
   ||!this.backends.has(r.backend)||typeof r.model!=="string"||r.model.length<1||r.model.length>256
   ||(r.name!==undefined&&(typeof r.name!=="string"||!r.name.trim()||r.name.length>200))
   ||Object.keys(r).some(k=>!["id","backend","model","name"].includes(k)))throw new Error("managed_routes_invalid");ids.add(r.id);}
  this.routes=routes.map(r=>({...r}));
 }
 museAdmission(request: ManagedTextRequest, hint: unknown) {
  return this.backends.get("vast-gguf")?.museAdmission?.(request, hint);
 }
 async ensureFresh(request?:ManagedTextRequest, phase?:"quote"|"dispatch"){
  await Promise.all([...this.backends.values()].map(async backend=>{
   if(request){
    // Each special route refreshes only its own backend; a general request refreshes
    // every backend except the special ones. Free refreshes the native backend and
    // the AntSeed adapters (guests use the AntSeed pool; registered accounts use native).
    if(request.model===FREE_ROUTE_ID){if(backend.id!=="free-native"&&backend.id!=="antseed"&&backend.id!=="antseed-gateway")return;}
    else if(isDirectFree(request.model)){if(backend.id!=="direct-free")return;}
    else if(isVast(request.model)){if(backend.id!=="vast-gguf")return;}
    else if(backend.id==="vast-gguf"||backend.id==="direct-free")return;
   }
   try{
    await backend.ensureFresh(request);
    this.unavailable.delete(backend.id);
   }catch(error){
    this.unavailable.add(backend.id);
    if(phase==="quote" && request && isVast(request.model) && error instanceof VastCatalogUnavailable)throw new Error("managed_vast_catalog_unavailable");
   }
  }));
 }
 private entries(directOnly = false, forGuest = false){
  const result:Array<{route:ManagedTextRoute;backend:ManagedTextBackend;model:ManagedModel}>=[];
  for(const backend of this.backends.values()) {
   if(this.unavailable.has(backend.id) || (directOnly && backend.id!=="direct-free"))continue;
   const available=backend.catalog().filter(m=>isDirectFree(m.id)===(backend.id==="direct-free"));
   if(backend.id==="direct-free"){
    for(const model of available)result.push({route:{id:model.id,backend:backend.id,model:model.id},backend,model});
    continue;
   }
   const speech=available.find(m=>backend.id==="antseed-gateway"&&m.id===MANAGED_KOKORO_MODEL&&m.modality==="speech");
   if(speech)result.push({route:{id:speech.id,backend:backend.id,model:speech.id},backend,model:speech});
   const models=available.filter(m=>m.modality==="text" && (backend.id==="vast-gguf" || !m.id.startsWith("mycellios/managed/vast/")));
   if(forGuest && (backend.id==="antseed" || backend.id==="antseed-gateway")){
    // Guest exception, exactly as before Free went native-only: the AntSeed free
    // pool behind the stable Free id, from the adapter's automatic catalog entry.
    // Operator textRoutes never create or redirect this entry, and the native
    // backend is excluded so a guest turn never enters the stored native job store.
    const free=models.find(m=>m.id===FREE_ROUTE_ID && [m.pricing.input,m.pricing.output,m.pricing.request??"0"].every(zero));
    if(free)result.push({route:{id:FREE_ROUTE_ID,backend:backend.id,model:FREE_ROUTE_ID},backend,model:free});
    continue;
   }
   if(forGuest && backend.id==="free-native")continue;
   const routes=this.routes.length && backend.id!=="vast-gguf"?this.routes.filter(r=>r.backend===backend.id):models.map(m=>({id:m.id,backend:backend.id,model:m.id}));
   for(const route of routes){const model=models.find(m=>m.id===route.model);if(model)result.push({route,backend,model});}
  }
  // Mycellios Free for registered accounts is served only by the distributed
  // network, at exact zero. No external supplier, mapping or rename reaches it,
  // so their offers are dropped before they could collide with the native one.
  // Guests (forGuest) keep only the AntSeed pool entries built above.
  const owned=result.filter(({route,backend,model})=>forGuest && route.id===FREE_ROUTE_ID
    ? (backend.id==="antseed" || backend.id==="antseed-gateway") && model.id===FREE_ROUTE_ID
    : (route.id!==FREE_ROUTE_ID && model.id!==FREE_ROUTE_ID) ||
    (backend.id==="free-native" && route.id===FREE_ROUTE_ID && model.id===FREE_ROUTE_ID &&
    [model.pricing.input,model.pricing.output,model.pricing.request??"0"].every(zero)));
  // Colliding automatic names are unavailable rather than silently choosing another payer/backend.
  const counts=new Map<string,number>();for(const e of owned)counts.set(e.route.id,(counts.get(e.route.id)??0)+1);
  return owned.filter(({route})=>counts.get(route.id)===1);
 }
 catalog():ManagedModel[]{return this.entries().filter(({model})=>model.modality==="text" || isDirectFree(model.id)).map(({route,model})=>({...model,id:route.id,name:route.name??model.name,owned_by:"mycellios",processing:"external"}));}
 quoteForAccount(request:ManagedTextRequest,accountId:string):RoutedTextQuote {
  return (request.model===FREE_ROUTE_ID || isDirectFree(request.model) || request.model.startsWith("mycellios/managed/vast/")) ? this.quote(request,accountId) : this.quote(request);
 }
 quote(request:ManagedTextRequest,accountId?:string):RoutedTextQuote {
  const entries=this.entries(isDirectFree(request.model), request.model===FREE_ROUTE_ID && accountId?.startsWith("guest:")===true);
  const aliases=request.model===FREE_ROUTE_ID || isDirectFree(request.model) || this.routes.length || request.model.startsWith("mycellios/managed/vast/") ? [] : entries.filter(e=>e.model.aliases?.includes(request.model));
  const entry=entries.find(e=>e.route.id===request.model)??(aliases.length===1?aliases[0]:undefined);
  if(!entry)throw new Error("managed_model_unavailable");
  const inner=entry.backend.quote({...request,model:entry.route.model},accountId);
  // A stale catalog or an operator alias must never make the automatic first turn billable.
  if(request.model===FREE_ROUTE_ID && (inner.maximumMicrounits!==0 || !zero(inner.maximumUsd)))
   throw new Error("managed_model_unavailable");
  return {...(inner.authorize ? {authorize:inner.authorize} : {}),maximumUsd:inner.maximumUsd,maximumMicrounits:inner.maximumMicrounits,expiresAt:inner.expiresAt,
   provider:entry.backend.id === "vast-gguf" && inner.provider === "salad-muse"
     && request.model === "mycellios/managed/vast/muse" ? "salad-muse" : entry.backend.id,
   publicModel:request.model,inner,fundingCostBasisPoints:inner.fundingCostBasisPoints??0,
   ...(inner.billingContext===undefined?{}:{billingContext:inner.billingContext}),
   body:{...(inner.body.max_tokens===undefined?{}:{max_tokens:inner.body.max_tokens}),route:{backend:entry.backend.id,model:entry.route.model,publicModel:request.model},request:inner.body}};
 }
 async execute(q:RoutedTextQuote,chunk?:Chunk,submitted?:Submitted,payload?:unknown,client?:AbortSignal):Promise<ManagedTextResult> {
  const backend=q.provider;
  const result=await q.inner.run(chunk?v=>chunk({...v,...(v.model?{model:q.publicModel}:{})}):undefined,
   submitted?job=>submitted({backend,publicModel:q.publicModel,job}):undefined,payload,client);
  return {...result,response:{...result.response,model:q.publicModel}};
 }
 isConfiguredTextRoute(id:string,backend:string) {
  return this.routes.some(r=>r.id===id && r.backend===backend && r.model!==MANAGED_KOKORO_MODEL);
 }
 async recover(value:unknown,signal?:AbortSignal,onMissing?:()=>void,audit?:(usd:string,receiptId:string)=>void):Promise<ManagedTextResult|null> {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const saved=value as {backend:string;publicModel:string;job:unknown};
  const result=await this.backends.get(saved.backend)?.recover?.(saved.job,signal,onMissing,audit);
  return result?{...result,response:{...result.response,model:saved.publicModel}}:null;
 }
}
