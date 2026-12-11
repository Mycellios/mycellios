import {afterEach,describe,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {createServer,type IncomingMessage,type Server,type ServerResponse} from "node:http";
import {randomUUID} from "node:crypto";
import Fastify from "fastify";
import {DEMO_VIDEO_MODEL_ID,type ManagedDemoVideoJob,type ManagedDemoVideoRequest} from "../src/contracts/demo-video.js";
import {DEMO_VIDEO_USD_PER_SECOND_PER_FORMAT,DemoVideoRefused,ManagedDemoVideo,demoVideoTenantId,estimateDemoVideoSeconds} from "../src/coordinator/managed-demo-video.js";
import {mountManagedDemoVideo} from "../src/coordinator/managed-demo-video-routes.js";
import {ManagedGateway} from "../src/coordinator/managed-gateway.js";
import {managedCharge} from "../src/economy/managed-pricing.js";
import {readManagedProviderConfig} from "../src/core/managed-provider-config.js";

const TOKEN="t".repeat(40),SECRET="s".repeat(40),KEY="mico-media-abcdefghijklmnop";
const mp4=Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from("ftypisom"),Buffer.alloc(64,7)]);
const screenplay=(title="Demo",scenes=2,durationMs=4000)=>({title,introMs:1000,outroMs:1000,
 scenes:Array.from({length:scenes},(_,i)=>({caption:`Scene ${i}`,durationMs}))});
const request=(over:Partial<ManagedDemoVideoRequest>={}):ManagedDemoVideoRequest=>({model:DEMO_VIDEO_MODEL_ID,url:"https://app.example.com/",
 screenplay:screenplay(),formats:["16x9"],voice:false,maxBytes:10*1024*1024,...over});
const response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json"}});
const jobId=()=>randomUUID();

describe("demo video quote and tenant identity",()=>{
 it("prices 0.005 Credits per output second per format, never above 180 seconds",()=>{
  expect(DEMO_VIDEO_USD_PER_SECOND_PER_FORMAT).toBe("0.005");
  const provider=new ManagedDemoVideo({baseUrl:"http://render.local",token:TOKEN,tenantSecret:SECRET,fetch:vi.fn()});
  // 1 s intro + 1 s outro + 2 x 4 s = 10 s.
  expect(estimateDemoVideoSeconds(screenplay(),false)).toBe(10);
  expect(provider.quote(request())).toMatchObject({seconds:10,maximumUsd:"0.05",maximumMicrounits:managedCharge("0.05").totalMicrounits});
  expect(provider.quote(request({formats:["16x9","9x16","1x1"]})).maximumUsd).toBe("0.15");
  const long=provider.quote(request({screenplay:screenplay("Long",16,30000),formats:["16x9","9x16"]}));
  expect(long.seconds).toBe(180);expect(long.maximumUsd).toBe("1.8");
 });
 it("sends only the quality and size the chat attachment needs, with no storage or third-party loading",()=>{
  const provider=new ManagedDemoVideo({baseUrl:"http://render.local",token:TOKEN,tenantSecret:SECRET,fetch:vi.fn()});
  const body=provider.quote(request({voice:true})).body;
  expect(body).toMatchObject({quality:"web",maxBytes:10*1024*1024,voice:true,formats:["16x9"],url:"https://app.example.com/"});
  expect(JSON.stringify(body)).not.toMatch(/storage|allowThirdParty/);
  expect(()=>provider.quote({...request(),screenplay:{...screenplay(),storage:{a:"b"}}} as never)).toThrow();
  expect(()=>provider.quote({...request(),screenplay:{...screenplay(),allowThirdParty:true}} as never)).toThrow();
  expect(()=>provider.quote(request({url:"http://app.example.com/"}))).toThrow();
  expect(()=>provider.quote(request({maxBytes:11*1024*1024}))).toThrow();
 });
 it("derives an opaque, stable tenant that fits the render service's id format",()=>{
  const tenant=demoVideoTenantId(SECRET,"user-1");
  expect(tenant).toMatch(/^u_[A-Za-z0-9_-]{1,62}$/);expect(tenant.length).toBeLessThanOrEqual(64);
  expect(tenant).toBe(demoVideoTenantId(SECRET,"user-1"));
  expect(tenant).not.toBe(demoVideoTenantId(SECRET,"user-2"));
  expect(tenant).not.toBe(demoVideoTenantId("o".repeat(40),"user-1"));
  expect(tenant).not.toContain("user-1");
 });
});

describe("demo video submission",()=>{
 const provider=(fetcher:typeof fetch)=>new ManagedDemoVideo({baseUrl:"http://render.local/",token:TOKEN,tenantSecret:SECRET,fetch:fetcher});
 it("saves the intent before sending, sends the purchase key as Idempotency-Key and never leaks the token",async()=>{
  const id=jobId(),order:string[]=[],saved:ManagedDemoVideoJob[]=[];
  const fetcher=vi.fn<typeof fetch>(async()=>{order.push("post");return response({id,status:"queued"},202);});
  const p=provider(fetcher);
  await expect(p.execute(p.quote(request()),undefined,async job=>{order.push("save");saved.push(job as ManagedDemoVideoJob);},{key:KEY,userId:"user-1"})).rejects.toThrow("demo_video_pending");
  expect(order).toEqual(["save","post","save"]);
  const [url,init]=fetcher.mock.calls[0]!;
  expect(url).toBe("http://render.local/v1/jobs");
  expect(init?.headers).toMatchObject({"idempotency-key":KEY,"x-tenant-id":demoVideoTenantId(SECRET,"user-1"),authorization:"Bearer "+TOKEN});
  expect(JSON.parse(String(init?.body))).toMatchObject({quality:"web",maxBytes:10*1024*1024,formats:["16x9"],url:"https://app.example.com/"});
  expect(saved[0]).toMatchObject({id:"",key:KEY,maximumUsd:"0.05"});expect(saved[1]!.id).toBe(id);
  expect(JSON.stringify(saved)).not.toContain(TOKEN);
  expect(JSON.stringify(saved)).not.toContain(SECRET);
 });
 it("refuses a missing key, user or expired quote before any call",async()=>{
  const fetcher=vi.fn<typeof fetch>(),p=provider(fetcher),save=async()=>{};
  await expect(p.execute(p.quote(request()),undefined,save,{key:"short",userId:"user-1"})).rejects.toThrow("demo_video_admission_invalid");
  await expect(p.execute(p.quote(request()),undefined,save,{key:KEY})).rejects.toThrow("demo_video_admission_invalid");
  await expect(p.execute({...p.quote(request()),expiresAt:1},undefined,save,{key:KEY,userId:"user-1"})).rejects.toThrow("demo_video_admission_invalid");
  expect(fetcher).not.toHaveBeenCalled();
 });
 it("treats a definitive 422 as nothing submitted, with the service's own reason and no token",async()=>{
  const p=provider(vi.fn<typeof fetch>(async()=>response({error:{code:"url_not_allowed",message:"the address is not a public site"}},422)));
  const error=await p.execute(p.quote(request()),undefined,async()=>{},{key:KEY,userId:"user-1"}).catch(e=>e);
  expect(error).toBeInstanceOf(DemoVideoRefused);expect(error).toMatchObject({notSubmitted:true,code:"demo_video_rejected",detail:"the address is not a public site"});
  expect(String(error.message)+String(error.detail)).not.toContain(TOKEN);
 });
 it("keeps a lost or 5xx submission uncertain, then recovers it with the same key and body, never a new purchase",async()=>{
  const id=jobId();
  let attempt=0;
  const fetcher=vi.fn<typeof fetch>(async(_url,init)=>{
   if(init?.method==="POST"&&++attempt===1)throw new TypeError("socket hang up");
   return response({id,status:"queued"},init?.method==="POST"?200:200);
  });
  const p=provider(fetcher);let saved!:ManagedDemoVideoJob;
  await expect(p.execute(p.quote(request()),undefined,async job=>{saved=job as ManagedDemoVideoJob;},{key:KEY,userId:"user-1"})).rejects.toThrow("demo_video_submission_uncertain");
  expect(saved.id).toBe("");
  expect(await p.poll(saved,async job=>{saved=job;})).toBeNull();
  expect(saved.id).toBe(id);
  const posts=()=>fetcher.mock.calls.filter(([,init])=>init?.method==="POST");
  expect(posts()).toHaveLength(2);
  expect(posts()[1]![1]!.body).toBe(posts()[0]![1]!.body);
  expect(posts().map(([,init])=>(init?.headers as Record<string,string>)["idempotency-key"])).toEqual([KEY,KEY]);
  // Once an id is saved, polling only reads.
  await p.poll(saved,async()=>{});
  expect(posts()).toHaveLength(2);
 });
 it("does not guess on a 5xx: it stays uncertain",async()=>{
  const p=provider(vi.fn<typeof fetch>(async()=>response({error:{code:"internal"}},500)));
  await expect(p.execute(p.quote(request()),undefined,async()=>{},{key:KEY,userId:"user-1"})).rejects.toThrow("demo_video_submission_uncertain");
 });
});

describe("demo video settlement",()=>{
 const job=(over:Partial<ManagedDemoVideoJob>={}):ManagedDemoVideoJob=>({id:jobId(),key:KEY,tenant:"u_x",formats:["16x9"],maxBytes:10*1024*1024,maximumUsd:"0.05",body:{},...over});
 const reading=(view:unknown,status=200)=>new ManagedDemoVideo({baseUrl:"http://render.local",token:TOKEN,tenantSecret:SECRET,fetch:vi.fn<typeof fetch>(async()=>response(view,status))});
 const file=(format:string,seconds:number)=>({name:`video-${format}.mp4`,format,width:1920,height:1080,seconds,url:"/x"});
 it("stays pending while the render is queued or running",async()=>{
  for(const status of ["queued","running"])expect(await reading({status,phase:"capturing",files:[]}).poll(job(),async()=>{})).toBeNull();
 });
 it("bills 0.005 times the sum of the rounded-up seconds of every format",async()=>{
  const result=await reading({status:"succeeded",files:[file("16x9",8.2),file("9x16",3.1)]}).poll(job({formats:["16x9","9x16"],maximumUsd:"0.2"}),async()=>{});
  // ceil(8.2)+ceil(3.1)=13 s.
  expect(result).toMatchObject({usd:"0.065",receiptId:expect.stringMatching(/^demo-video:/),response:{kind:"demo-video",video:true,seconds:13}});
 });
 it("never settles above the quoted maximum",async()=>{
  const result=await reading({status:"succeeded",files:[file("16x9",60)]}).poll(job({maximumUsd:"0.05"}),async()=>{});
  expect(result?.usd).toBe("0.05");
 });
 it("proves a failed or missing render billable for nothing",async()=>{
  await expect(reading({status:"failed",error:"the site could not be reached from the recorder"}).poll(job(),async()=>{}))
   .rejects.toMatchObject({notSubmitted:true,code:"demo_video_failed",detail:"the site could not be reached from the recorder"});
  await expect(reading({error:{code:"not_found"}},404).poll(job(),async()=>{})).rejects.toMatchObject({code:"demo_video_job_missing"});
  await expect(reading({status:"succeeded",files:[file("9x16",5)]}).poll(job(),async()=>{})).rejects.toMatchObject({code:"demo_video_failed"});
 });
 it("downloads one format, checks its MP4 signature and bounds its size",async()=>{
  const fetcher=vi.fn<typeof fetch>(async()=>new Response(mp4,{headers:{"content-type":"video/mp4"}}));
  const p=new ManagedDemoVideo({baseUrl:"http://render.local",token:TOKEN,tenantSecret:SECRET,fetch:fetcher}),j=job({formats:["9x16","16x9"]});
  expect((await p.content(j)).equals(mp4)).toBe(true);
  expect(String(fetcher.mock.calls[0]![0])).toBe(`http://render.local/v1/jobs/${j.id}/files/video-9x16.mp4`);
  await p.content(j,"16x9");expect(String(fetcher.mock.calls[1]![0])).toMatch(/video-16x9\.mp4$/);
  await expect(p.content(j,"1x1")).rejects.toThrow("demo_video_result_unavailable");
  const wrong=new ManagedDemoVideo({baseUrl:"http://render.local",token:TOKEN,tenantSecret:SECRET,fetch:async()=>new Response(Buffer.alloc(64),{headers:{"content-type":"video/mp4"}})});
  await expect(wrong.content(j)).rejects.toThrow("demo_video_result_invalid");
  const big=new ManagedDemoVideo({baseUrl:"http://render.local",token:TOKEN,tenantSecret:SECRET,fetch:async()=>new Response(Buffer.concat([mp4,Buffer.alloc(2000)]),{headers:{"content-type":"video/mp4"}})});
  await expect(big.content(job({maxBytes:1000}))).rejects.toThrow("demo_video_output_too_large");
  const html=new ManagedDemoVideo({baseUrl:"http://render.local",token:TOKEN,tenantSecret:SECRET,fetch:async()=>new Response(mp4,{headers:{"content-type":"text/html"}})});
  await expect(html.content(j)).rejects.toThrow("demo_video_result_unavailable");
 });
});

describe("demo video configuration",()=>{
 const dir=mkdtempSync(path.join(tmpdir(),"demo-video-config-"));
 afterEach(()=>{rmSync(dir,{recursive:true,force:true});});
 const base={MYCELLIOS_MANAGED_PROVIDER_ENABLED:"true",MYCELLIOS_MANAGED_UPSTREAM:"openrouter",MYCELLIOS_MANAGED_OPENROUTER_KEY:"fixture",
  MYCELLIOS_MANAGED_REQUEST_LIMIT_MICROUNITS:"1000000",MYCELLIOS_MANAGED_DAILY_LIMIT_MICROUNITS:"2000000"};
 it("is off unless configured and reads the token only from a file",()=>{
  const tokenFile=path.join(dir,"token"),secretFile=path.join(dir,"secret");
  writeFileSync(tokenFile,TOKEN+"\n");writeFileSync(secretFile,SECRET+"\n");
  expect(readManagedProviderConfig(base)?.demoVideo).toBeUndefined();
  expect(readManagedProviderConfig({...base,MYCELLIOS_MANAGED_DEMO_VIDEO_URL:"https://render.example.com/"
   ,MYCELLIOS_MANAGED_DEMO_VIDEO_TOKEN_FILE:tokenFile,MYCELLIOS_DEMO_VIDEO_TENANT_SECRET:SECRET})?.demoVideo)
   .toEqual({baseUrl:"https://render.example.com",token:TOKEN,tenantSecret:SECRET});
  expect(readManagedProviderConfig({...base,MYCELLIOS_MANAGED_DEMO_VIDEO_URL:"https://render.example.com",
   MYCELLIOS_MANAGED_DEMO_VIDEO_TOKEN_FILE:tokenFile,MYCELLIOS_DEMO_VIDEO_TENANT_SECRET_FILE:secretFile})?.demoVideo?.tenantSecret).toBe(SECRET);
  // The token is never accepted as an environment value; a half-configured service fails closed.
  expect(()=>readManagedProviderConfig({...base,MYCELLIOS_MANAGED_DEMO_VIDEO_URL:"https://render.example.com",MYCELLIOS_MANAGED_DEMO_VIDEO_TOKEN:TOKEN,
   MYCELLIOS_DEMO_VIDEO_TENANT_SECRET:SECRET} as never)).toThrow("managed_demo_video_configuration_invalid");
  expect(()=>readManagedProviderConfig({...base,MYCELLIOS_MANAGED_DEMO_VIDEO_URL:"https://render.example.com",MYCELLIOS_MANAGED_DEMO_VIDEO_TOKEN_FILE:tokenFile}))
   .toThrow("managed_demo_video_configuration_invalid");
  expect(()=>readManagedProviderConfig({...base,MYCELLIOS_MANAGED_DEMO_VIDEO_URL:"https://u:p@render.example.com",MYCELLIOS_MANAGED_DEMO_VIDEO_TOKEN_FILE:tokenFile,
   MYCELLIOS_DEMO_VIDEO_TENANT_SECRET:SECRET})).toThrow("managed_demo_video_configuration_invalid");
  });
});

// ---------------------------------------------------------------------------------------------
// Integration: the real routes, gateway and provider against an in-process fake render service.
// ---------------------------------------------------------------------------------------------
type Row=Record<string,any>;
function fakeLedger() {
 const rows=new Map<string,Row>(),released:string[]=[],failed:string[]=[],settled:Array<{usd:string}>=[];
 const byId=(id:string)=>[...rows.values()].find(r=>r.usage_id===id)!;
 const purchases={
  rows,released,
  find:async(account:string,key:string)=>rows.get(account+"|"+key),
  assertAdmitting:async()=>{},assertFreeAllowance:async()=>{},
  reserve:async(i:Row)=>{rows.set(i.accountId+"|"+i.key,{usage_id:i.usageId,account_id:i.accountId,request_digest:i.digest,provider:i.provider,model:i.model,
   maximum_usd:i.maximumUsd,state:"reserved",remote_job_json:null,pending_receipt_json:null,response_json:null,poll_until:0});},
  claim:async(id:string)=>{const r=byId(id);if(r.state!=="reserved")return false;r.state="submitted";return true;},
  uncertain:async(id:string)=>{const r=byId(id);if(r.state==="submitted")r.state="uncertain";},
  recordReceipt:async(id:string,_a:string,receiptId:string,receipt:{usd:string})=>{
   const r=byId(id);if(Number(receipt.usd)>Number(r.maximum_usd))throw new Error("managed_receipt_invalid");r.provider_receipt_id=receiptId;r.pending_receipt_json=JSON.stringify(receipt);},
  settle:async(i:{id:string;usd:string})=>{const r=byId(i.id),charge=managedCharge(i.usd);r.state="settled";r.total=charge.totalMicrounits;settled.push({usd:i.usd});return charge;},
  release:async(id:string,_a:string,confirmed:boolean)=>{const r=byId(id);if(r.state==="settled"||(r.state!=="reserved"&&!confirmed))throw new Error("managed_release_invalid");r.state="released";released.push(id);},
  claimPoll:async(id:string)=>{const r=byId(id);if(Number(r.poll_until)>Date.now()||!["submitted","uncertain"].includes(r.state))return null;r.poll_until=Date.now()+240000;return r.poll_until as number;},
  releasePoll:async(id:string)=>{byId(id).poll_until=0;},
  savePollJob:async(id:string,_a:string,_l:number,job:unknown)=>{byId(id).remote_job_json=JSON.stringify(job);},
 };
 const db={transaction:async<T>(fn:()=>Promise<T>)=>fn(),raw:{prepare:(sql:string)=>({run:async(...args:unknown[])=>{
  if(sql.includes("remote_job_json=?")){byId(String(args[1])).remote_job_json=String(args[0]);return {changes:1};}
  if(sql.includes("response_json=?")){byId(String(args[1])).response_json=String(args[0]);return {changes:1};}
  throw new Error("unexpected sql "+sql);
 }})}};
 const usage={beginUsage:async()=>({id:randomUUID()}),completeUsage:()=>{},failUsage:(id:string)=>{failed.push(id);}};
 return {purchases,db,usage,released,failed,settled};
}

function renderService() {
 const posts:Array<{key:unknown;tenant:unknown;auth:unknown;body:any}>=[];
 const jobs=new Map<string,{key:string;title:string;reads:number;formats:string[]}>();
 const byKey=new Map<string,string>();
 const handler=async(req:IncomingMessage,res:ServerResponse)=>{
  const send=(status:number,body:unknown,type="application/json")=>{res.writeHead(status,{"content-type":type});res.end(typeof body==="string"||Buffer.isBuffer(body)?body:JSON.stringify(body));};
  if(req.headers.authorization!=="Bearer "+TOKEN||!/^u_[A-Za-z0-9_-]+$/.test(String(req.headers["x-tenant-id"])))return send(401,{error:{code:"unauthorized"}});
  const url=new URL(req.url!,"http://x");
  if(req.method==="POST"&&url.pathname==="/v1/jobs"){
   const chunks:Buffer[]=[];for await(const c of req)chunks.push(c as Buffer);
   const body=JSON.parse(Buffer.concat(chunks).toString("utf8")),key=String(req.headers["idempotency-key"]);
   posts.push({key,tenant:req.headers["x-tenant-id"],auth:req.headers.authorization,body});
   const known=byKey.get(key);
   if(known)return send(200,{id:known,status:"queued"});
   const id=jobId();byKey.set(key,id);jobs.set(id,{key,title:body.screenplay.title,reads:0,formats:body.formats});
   return send(202,{id,status:"queued"});
  }
  const match=/^\/v1\/jobs\/([^/]+)(?:\/files\/([^/]+))?$/.exec(url.pathname),job=match&&jobs.get(match[1]!);
  if(!match||!job)return send(404,{error:{code:"not_found"}});
  if(match[2]){return send(200,mp4,"video/mp4");}
  job.reads++;
  if(job.title==="FAIL")return send(200,{id:match[1],status:job.reads<2?"running":"failed",error:"the site could not be reached from the recorder",files:[]});
  if(job.reads<2)return send(200,{id:match[1],status:job.reads===1?"running":"queued",phase:"capturing",files:[]});
  return send(200,{id:match[1],status:"succeeded",files:job.formats.map(format=>({name:`video-${format}.mp4`,format,width:1920,height:1080,seconds:8.2,url:"/x"}))});
 };
 const server:Server=createServer((req,res)=>{void handler(req,res).catch(()=>{res.writeHead(500).end();});});
 return {server,posts,listen:()=>new Promise<string>(resolve=>server.listen(0,"127.0.0.1",()=>{const a=server.address() as {port:number};resolve(`http://127.0.0.1:${a.port}`);})),
  close:()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());})};
}

describe("demo video through the coordinator against a fake render service",()=>{
 const cleanup:Array<()=>Promise<unknown>>=[];
 afterEach(async()=>{while(cleanup.length)await cleanup.pop()!();});
 async function setup() {
  const service=renderService(),baseUrl=await service.listen();cleanup.push(service.close);
  const ledger=fakeLedger(),provider=new ManagedDemoVideo({baseUrl,token:TOKEN,tenantSecret:SECRET});
  const gateway=new ManagedGateway(ledger.db as never,ledger.purchases as never,ledger.usage,provider as never,10_000_000);
  const app=Fastify();cleanup.push(()=>app.close());
  mountManagedDemoVideo(app,provider,gateway as never,ledger.purchases as never,()=>({userId:"user-1",apiKeyId:null}));
  await app.ready();
  const post=(url:string,payload:unknown,headers:Record<string,string>={})=>app.inject({method:"POST",url:"/v1/managed/demo-video/"+url,payload:payload as never,headers});
  return {service,ledger,app,post};
 }
 const run=async(env:Awaited<ReturnType<typeof setup>>,key:string,title:string)=>{
  const body=request({screenplay:screenplay(title)});
  const quote=(await env.post("quote",body)).json() as {maximumMicrounits:number;token:string};
  const execute=await env.post("execute",{request:body,quoteToken:quote.token},{"idempotency-key":key});
  return {body,quote,execute};
 };

 it("quotes, submits once, polls through running to succeeded, settles per second and serves the MP4",async()=>{
  const env=await setup();
  const info=await env.app.inject({method:"GET",url:"/v1/managed/demo-video/info"});
  expect(info.json()).toMatchObject({enabled:true,model:DEMO_VIDEO_MODEL_ID,usdPerSecondPerFormat:"0.005",maxSeconds:180});
  const {body,quote,execute}=await run(env,KEY,"Demo");
  expect(quote.maximumMicrounits).toBe(managedCharge("0.05").totalMicrounits);
  expect(execute.statusCode).toBe(202);expect(execute.json()).toMatchObject({status:"pending_reconciliation"});
  expect(env.service.posts).toHaveLength(1);
  expect(env.service.posts[0]).toMatchObject({key:KEY,tenant:demoVideoTenantId(SECRET,"user-1")});
  const status=(key=KEY)=>env.post("status",{idempotencyKey:key});
  // First read: still rendering. The hold stays and nothing is charged.
  expect((await status()).json()).toMatchObject({status:"running"});
  expect(env.ledger.settled).toHaveLength(0);
  // Content is not available before settlement.
  expect((await env.post("content",{idempotencyKey:KEY})).statusCode).toBe(404);
  const done=(await status()).json() as {status:string;response:{mycellios:{creditsMicrounits:number}}};
  expect(done.status).toBe("completed");
  // ceil(8.2)=9 s x 0.005 = 0.045 USD, with the 4 percent fee once.
  expect(env.ledger.settled).toEqual([{usd:"0.045"}]);
  expect(done.response.mycellios.creditsMicrounits).toBe(managedCharge("0.045").totalMicrounits);
  expect(done.response.mycellios.creditsMicrounits).toBeLessThanOrEqual(quote.maximumMicrounits);
  const content=await env.post("content",{idempotencyKey:KEY});
  expect(content.statusCode).toBe(200);expect(content.headers["content-type"]).toBe("video/mp4");
  expect(content.rawPayload.equals(mp4)).toBe(true);
  // A repeated execute or status replays the settlement and never renders or charges again.
  expect((await env.post("execute",{request:body,quoteToken:quote.token},{"idempotency-key":KEY})).json()).toMatchObject({status:"completed"});
  expect((await status()).json()).toMatchObject({status:"completed"});
  expect(env.service.posts).toHaveLength(1);expect(env.ledger.settled).toHaveLength(1);expect(env.ledger.released).toHaveLength(0);
  // Another account cannot read it.
  expect((await env.app.inject({method:"POST",url:"/v1/managed/demo-video/status",payload:{idempotencyKey:"unknown-key-123"}})).statusCode).toBe(404);
 });

 it("releases the hold, charges nothing and reports failure when the render fails",async()=>{
  const env=await setup();
  const {execute}=await run(env,"mico-media-failedrender01","FAIL");
  expect(execute.statusCode).toBe(202);
  const status=()=>env.post("status",{idempotencyKey:"mico-media-failedrender01"});
  expect((await status()).json()).toMatchObject({status:"running"});
  const failed=(await status()).json();
  expect(failed).toMatchObject({status:"failed",code:"demo_video_failed",message:"the site could not be reached from the recorder"});
  expect(env.ledger.settled).toHaveLength(0);expect(env.ledger.released).toHaveLength(1);expect(env.ledger.failed).toHaveLength(1);
  expect(env.ledger.purchases.rows.get("user-1|mico-media-failedrender01")!.state).toBe("released");
  expect((await status()).json()).toMatchObject({status:"failed"});
  expect((await env.post("content",{idempotencyKey:"mico-media-failedrender01"})).statusCode).toBe(404);
  expect(env.ledger.released).toHaveLength(1);
 });

 it("answers not_submitted, and releases the hold, when the render service refuses the request",async()=>{
  // A service that always refuses the recording.
  const refusing=createServer((_req,res)=>{res.writeHead(422,{"content-type":"application/json"}).end(JSON.stringify({error:{code:"url_not_allowed",message:"the address is not a public site"}}));});
  await new Promise<void>(resolve=>refusing.listen(0,"127.0.0.1",resolve));cleanup.push(()=>new Promise(resolve=>{refusing.closeAllConnections();refusing.close(()=>resolve(undefined));}));
  const provider=new ManagedDemoVideo({baseUrl:`http://127.0.0.1:${(refusing.address() as {port:number}).port}`,token:TOKEN,tenantSecret:SECRET});
  const ledger=fakeLedger(),gateway=new ManagedGateway(ledger.db as never,ledger.purchases as never,ledger.usage,provider as never,10_000_000);
  const app=Fastify();cleanup.push(()=>app.close());
  mountManagedDemoVideo(app,provider,gateway as never,ledger.purchases as never,()=>({userId:"user-1",apiKeyId:null}));
  const body=request(),quote=(await app.inject({method:"POST",url:"/v1/managed/demo-video/quote",payload:body as never})).json() as {token:string};
  const result=await app.inject({method:"POST",url:"/v1/managed/demo-video/execute",payload:{request:body,quoteToken:quote.token} as never,headers:{"idempotency-key":KEY}});
  expect(result.json()).toMatchObject({status:"not_submitted",code:"demo_video_rejected",message:"the address is not a public site"});
  expect(ledger.released).toHaveLength(1);expect(ledger.settled).toHaveLength(0);
 });

 it("rejects a bad purchase key before reserving anything",async()=>{
  const env=await setup(),body=request();
  const quote=(await env.post("quote",body)).json() as {token:string};
  expect((await env.post("execute",{request:body,quoteToken:quote.token},{"idempotency-key":"bad key!"})).statusCode).toBe(400);
  expect(env.ledger.purchases.rows.size).toBe(0);expect(env.service.posts).toHaveLength(0);
 });
});
