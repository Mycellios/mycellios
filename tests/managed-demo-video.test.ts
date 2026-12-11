import {afterEach,describe,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {createServer,type IncomingMessage,type Server,type ServerResponse} from "node:http";
import {randomUUID} from "node:crypto";
import Fastify from "fastify";
import {DEMO_VIDEO_MODEL_ID,ManagedDemoVideoRequestSchema,type ManagedDemoVideoJob,type ManagedDemoVideoRequest} from "../src/contracts/demo-video.js";
import {DEMO_VIDEO_USD_PER_SECOND_PER_FORMAT,DemoVideoRefused,ManagedDemoVideo,demoVideoMilliseconds,demoVideoTenantId,estimateDemoVideoSeconds} from "../src/coordinator/managed-demo-video.js";
import {mountManagedDemoVideo} from "../src/coordinator/managed-demo-video-routes.js";
import {ManagedGateway} from "../src/coordinator/managed-gateway.js";
import {managedCharge} from "../src/economy/managed-pricing.js";
import {readManagedProviderConfig} from "../src/core/managed-provider-config.js";

const TOKEN="t".repeat(40),SECRET="s".repeat(40),KEY="mico-media-abcdefghijklmnop";
const mp4=Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from("ftypisom"),Buffer.alloc(64,7)]);
const screenplay=(title="Demo",scenes=2,durationMs=3500)=>({title,introMs:500,outroMs:500,
 scenes:Array.from({length:scenes},(_,i)=>({caption:`Scene ${i}`,durationMs}))});
const request=(over:Partial<ManagedDemoVideoRequest>={}):ManagedDemoVideoRequest=>({model:DEMO_VIDEO_MODEL_ID,url:"https://app.example.com/",
 screenplay:screenplay(),formats:["16x9"],voice:false,maxBytes:10*1024*1024,...over});
const response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json"}});
const jobId=()=>randomUUID();

describe("demo video quote and tenant identity",()=>{
 it("prices 0.005 Credits per output second per format, never above 180 seconds",()=>{
  expect(DEMO_VIDEO_USD_PER_SECOND_PER_FORMAT).toBe("0.005");
  const provider=new ManagedDemoVideo({baseUrl:"http://render.local",token:TOKEN,tenantSecret:SECRET,fetch:vi.fn()});
  // 0.5 s intro + 0.5 s outro + 2 x 3.5 s = 8 s of worst cases, plus the 25% margin = 10 s.
  expect(estimateDemoVideoSeconds(screenplay(),false)).toBe(10);
  expect(provider.quote(request())).toMatchObject({seconds:10,maximumUsd:"0.05",maximumMicrounits:managedCharge("0.05").totalMicrounits});
  expect(provider.quote(request({formats:["16x9","9x16","1x1"]})).maximumUsd).toBe("0.15");
  // 12 x 15 s + 1 s + 1 s = 182 s would be cut by the service, so it is refused instead of quoted.
  expect(()=>provider.quote(request({screenplay:screenplay("Long",12,15000),formats:["16x9","9x16"]}))).toThrow(DemoVideoRefused);
  expect(estimateDemoVideoSeconds(screenplay("Long",16,30000),false)).toBe(180);
  // 169 s of worst cases fit the limit; the margin is capped at it, and that cap is the bound the service enforces.
  const edge=provider.quote(request({screenplay:{...screenplay("Edge",11,15000),introMs:2000,outroMs:2000},formats:["16x9","9x16"]}));
  expect(edge.seconds).toBe(180);expect(edge.maximumUsd).toBe("1.8");
  expect(edge.body.maxDurationMs).toBe(180000);
  // The quoted maximum is what the service is told it may record, never more.
  expect(provider.quote(request()).body.maxDurationMs).toBe(10_000);
 });
 it("never quotes below what the engine renders: speech, typing and motion lead and tail, with a 25% margin",()=>{
  const bare={title:"T",introMs:0,outroMs:0};
  const seconds=(ms:number)=>Math.ceil(ms*1.25/1000);
  // A caption is spoken when there is no voiceover: 240 + 100 x 80 + 420 ms beats the 4200 ms default.
  expect(estimateDemoVideoSeconds({...bare,scenes:[{caption:"x".repeat(100)}]},true)).toBe(seconds(240+8000+420));
  expect(estimateDemoVideoSeconds({...bare,scenes:[{caption:"x".repeat(100)}]},false)).toBe(seconds(4200));
  // The voiceover wins over the caption.
  expect(estimateDemoVideoSeconds({...bare,scenes:[{caption:"x".repeat(100),voiceover:"hi"}]},true)).toBe(seconds(4200));
  // Acronyms, digits and symbols are read out at length, far above plain lowercase text.
  const numbers="1999, 2026, $1,234.56, 24/7, HTTP/2, API, SQL, URL, PDF, 99.9%.";
  expect(demoVideoMilliseconds({...bare,scenes:[{voiceover:numbers}]},true)).toBeGreaterThanOrEqual(14_000);
  // A respelling is measured after it is applied, whole words only, whatever the case.
  const long="internationalization and telecommunications infrastructure demonstration";
  const respelled={...bare,voice:{enabled:true,lang:"en" as const,pronounce:{x:long}},scenes:[{voiceover:"X x x x x"}]};
  const plain={...respelled,voice:{enabled:true,lang:"en" as const}};
  expect(demoVideoMilliseconds(respelled,true)).toBeGreaterThanOrEqual(29_000);
  expect(demoVideoMilliseconds(plain,true)).toBeLessThan(demoVideoMilliseconds(respelled,true));
  // Motion typing: every character at its worst (310 after punctuation, 180 for a space, 110 else), exact holds.
  const type=(text:string,over:object={})=>({...bare,scenes:[{motion:true,durationMs:1000,actions:[{type:{selector:"#q",text,...over}}]}]});
  const fixed=900+160+1050+1000+200+140+180+420+900;
  expect(demoVideoMilliseconds(type("a, b."),false)).toBe(Math.ceil((fixed+110+310+180+110+310)*1.25));
  expect(demoVideoMilliseconds(type("ab",{replace:false,submit:true}),false)).toBe(Math.ceil((fixed-180+260+220)*1.25));
  // Default pauses count when an action gives no `after`, and a wait is exact.
  const clicks={...bare,scenes:[{motion:true,durationMs:1000,actions:[{click:"#a"},{click:"#b"},{wait:1000}]}]};
  expect(estimateDemoVideoSeconds(clicks,false)).toBe(seconds(900+160+2*(1050+1000+200+420)+1000+900));
  // A recording the engine would cut at 180 s is refused up front, never quoted.
  const provider=new ManagedDemoVideo({baseUrl:"http://render.local",token:TOKEN,tenantSecret:SECRET,fetch:vi.fn()});
  expect(()=>provider.quote(request({screenplay:type(".".repeat(1200))}))).toThrow(DemoVideoRefused);
  expect(estimateDemoVideoSeconds(type("y".repeat(2000)),false)).toBe(180);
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
  // Without `recover` a poll never repeats a submission that may still be in flight.
  expect(await p.poll(saved,async()=>{})).toBeNull();
  expect(fetcher.mock.calls.filter(([,init])=>init?.method==="POST")).toHaveLength(1);
  expect(await p.poll(saved,async job=>{saved=job;},{recover:true})).toBeNull();
  expect(saved.id).toBe(id);
  const posts=()=>fetcher.mock.calls.filter(([,init])=>init?.method==="POST");
  expect(posts()).toHaveLength(2);
  expect(posts()[1]![1]!.body).toBe(posts()[0]![1]!.body);
  expect(posts().map(([,init])=>(init?.headers as Record<string,string>)["idempotency-key"])).toEqual([KEY,KEY]);
  // Once an id is saved, polling only reads.
  await p.poll(saved,async()=>{},{recover:true});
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
 const file=(format:string,seconds:number,bytes=2_000_000)=>({name:`video-${format}.mp4`,format,width:1920,height:1080,seconds,bytes,url:"/x"});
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
  // A snapshot, like a database read: later writes do not show through a row already read.
  find:async(account:string,key:string)=>{const r=rows.get(account+"|"+key);return r&&{...r};},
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
  return send(200,{id:match[1],status:"succeeded",files:job.formats.map(format=>({name:`video-${format}.mp4`,format,width:1920,height:1080,seconds:8.2,bytes:mp4.length,url:"/x"}))});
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
  // 0.005 upstream per second per format plus the standard 4 percent managed fee.
  expect(info.json()).toMatchObject({enabled:true,model:DEMO_VIDEO_MODEL_ID,usdPerSecondPerFormat:"0.005",serviceFeeBasisPoints:400,maxSeconds:180});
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

// ---------------------------------------------------------------------------------------------
// Review fixes: races, refusals, queue limits, verified output, input limits.
// ---------------------------------------------------------------------------------------------
type Scripted=(req:{method:string;path:string;key:string;n:number;body:any})=>Promise<[number,unknown,string?]>|[number,unknown,string?];
function scriptedService(script:Scripted) {
 const calls:Array<{method:string;path:string;key:string}>=[];
 const server:Server=createServer((req,res)=>{void(async()=>{
  const chunks:Buffer[]=[];for await(const c of req)chunks.push(c as Buffer);
  const url=new URL(req.url!,"http://x"),key=String(req.headers["idempotency-key"]);
  calls.push({method:req.method!,path:url.pathname,key});
  const text=Buffer.concat(chunks).toString("utf8");
  const [status,body,type="application/json"]=await script({method:req.method!,path:url.pathname,key,n:calls.length,body:text?JSON.parse(text):undefined});
  res.writeHead(status,{"content-type":type});res.end(typeof body==="string"||Buffer.isBuffer(body)?body:JSON.stringify(body));
 })().catch(()=>{res.writeHead(500).end();});});
 return {calls,posts:()=>calls.filter(c=>c.method==="POST"),
  listen:()=>new Promise<string>(resolve=>server.listen(0,"127.0.0.1",()=>resolve(`http://127.0.0.1:${(server.address() as {port:number}).port}`))),
  close:()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());})};
}

describe("demo video hardening",()=>{
 const cleanup:Array<()=>Promise<unknown>>=[];
 afterEach(async()=>{while(cleanup.length)await cleanup.pop()!();});
 async function setupWith(script:Scripted) {
  const service=scriptedService(script),baseUrl=await service.listen();cleanup.push(service.close);
  const ledger=fakeLedger(),provider=new ManagedDemoVideo({baseUrl,token:TOKEN,tenantSecret:SECRET});
  const gateway=new ManagedGateway(ledger.db as never,ledger.purchases as never,ledger.usage,provider as never,10_000_000);
  const app=Fastify();cleanup.push(()=>app.close());
  mountManagedDemoVideo(app,provider,gateway as never,ledger.purchases as never,()=>({userId:"user-1",apiKeyId:null}));
  await app.ready();
  const post=(url:string,payload:unknown,headers:Record<string,string>={})=>app.inject({method:"POST",url:"/v1/managed/demo-video/"+url,payload:payload as never,headers});
  const execute=async(key=KEY,body=request())=>{
   const quote=(await post("quote",body)).json() as {token:string};
   return post("execute",{request:body,quoteToken:quote.token},{"idempotency-key":key});
  };
  const row=(key=KEY)=>ledger.purchases.rows.get("user-1|"+key)!;
  return {service,ledger,app,post,execute,row,status:(key=KEY)=>post("status",{idempotencyKey:key}),provider};
 }
 const ID="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
 const succeeded=(over:Record<string,unknown>={})=>({id:ID,status:"succeeded",files:[{name:"video-16x9.mp4",format:"16x9",width:1920,height:1080,seconds:8.2,bytes:mp4.length,url:"/x"}],...over});

 it("never replays the submission while it is still in flight: a slow 'storing' submit and a concurrent status read",async()=>{
  const stored=new Set<string>();
  const env=await setupWith(async r=>{
   if(r.method==="POST"){
    if(stored.has(r.key))return [200,{id:ID,status:"storing"}];
    stored.add(r.key);await new Promise(resolve=>setTimeout(resolve,150));return [202,{id:ID,status:"queued"}];
   }
   // The service hides a job that is still being stored.
   if(!stored.has(KEY))return [404,{error:{code:"not_found"}}];
   return [200,{id:ID,status:"queued",files:[]}];
  });
  const executing=env.execute();
  await new Promise(resolve=>setTimeout(resolve,50));
  expect(env.row().state).toBe("submitted");
  const during=await env.status();
  expect(during.json()).toMatchObject({status:"running"});
  expect(env.service.posts()).toHaveLength(1);
  expect(env.ledger.released).toHaveLength(0);
  expect((await executing).statusCode).toBe(202);
  // The answer arrived with the job id, so later reads only read.
  expect(env.row().state).toBe("uncertain");expect(JSON.parse(env.row().remote_job_json).id).toBe(ID);
  expect((await env.status()).json()).toMatchObject({status:"running"});
  expect(env.ledger.released).toHaveLength(0);expect(env.service.posts()).toHaveLength(1);
 });
 it("recovers a submission whose process died long ago in state 'submitted'",async()=>{
  const env=await setupWith(r=>r.method==="POST"?[202,{id:ID,status:"queued"}]:[200,{id:ID,status:"queued",files:[]}]);
  await env.execute();
  env.row().state="submitted";env.row().remote_job_json=JSON.stringify({...JSON.parse(env.row().remote_job_json),id:""});
  expect((await env.status()).json()).toMatchObject({status:"running"});
  expect(env.service.posts()).toHaveLength(1);
  env.row().created_at=Date.now()-10*60_000;
  expect((await env.status()).json()).toMatchObject({status:"running"});
  expect(env.service.posts()).toHaveLength(2);
  expect(env.service.posts().map(c=>c.key)).toEqual([KEY,KEY]);
 });

 it("after a lost answer, one repeated submission under the same key; a still-storing or not-yet-readable job stays pending",async()=>{
  for(const second of [{id:ID,status:"storing"},{id:ID,status:"queued"}]) {
   let first=true;
   const env=await setupWith(async r=>{
    if(r.method==="POST"){if(first){first=false;return [500,{error:{code:"internal"}}];}return [200,second];}
    return [404,{error:{code:"not_found"}}];
   });
   const key="mico-media-"+second.status+"-recovery1";
   expect((await env.execute(key)).json()).toMatchObject({status:"pending_reconciliation"});
   expect(env.row(key).state).toBe("uncertain");
   expect((await env.status(key)).json()).toMatchObject({status:"running"});
   expect(JSON.parse(env.row(key).remote_job_json).id).toBe(ID);
   expect(env.ledger.released).toHaveLength(0);
   // The job is now known: a later 404 really is a missing job, and only then is the hold released.
   expect((await env.status(key)).json()).toMatchObject({status:"failed",code:"demo_video_job_missing"});
   expect(env.service.posts()).toHaveLength(2);
   await cleanup.pop()!();await cleanup.pop()!();
  }
 });

 it("maps 401 and 403 on the first submission to a generic unavailable refusal, hold released, no upstream text",async()=>{
  for(const status of [401,403]) {
   const env=await setupWith(()=>[status,{error:{code:"unauthorized",message:"missing or invalid token"}}]);
   const result=await env.execute("mico-media-auth-"+status+"-0001");
   expect(result.json()).toEqual({status:"not_submitted",code:"demo_video_unavailable"});
   expect(result.body).not.toMatch(/token|invalid/);
   expect(env.ledger.released).toHaveLength(1);
   await cleanup.pop()!();await cleanup.pop()!();
  }
 });

 it("keeps 401, 403, 404, 405 and 409 uncertain on a repeated submission and on a first 409/404/405, never a user refusal",async()=>{
  for(const status of [401,403,404,405,409]) {
   let first=true;
   const env=await setupWith(r=>{
    if(r.method==="POST"&&first&&status>=404){first=false;return [status,{error:{code:"x",message:"this idempotency key was used for a different request"}}];}
    if(r.method==="POST"&&first){first=false;return [500,{}];}
    return [status,{error:{code:"x",message:"missing or invalid token"}}];
   });
   const key="mico-media-uncertain-"+status;
   const executed=await env.execute(key);
   // A first 401/403 is handled above; here the first answer is a 5xx (401/403) or 404/405/409 itself.
   expect(executed.json()).toMatchObject({status:"pending_reconciliation"});
   expect(env.row(key).state).toBe("uncertain");
   const polled=await env.status(key);
   expect(polled.statusCode).toBeGreaterThanOrEqual(500);
   expect(polled.body).not.toMatch(/token|idempotency|invalid/);
   expect(env.row(key).state).toBe("uncertain");expect(env.ledger.released).toHaveLength(0);
   await cleanup.pop()!();await cleanup.pop()!();
  }
 });

 it("treats a full queue (429) as nothing created: busy refusal, hold released, no later resubmission",async()=>{
  const env=await setupWith(()=>[429,{error:{code:"queue_full",message:"the render queue is full; try again later"}}]);
  const result=await env.execute();
  expect(result.json()).toEqual({status:"not_submitted",code:"demo_video_busy"});
  expect(env.ledger.released).toHaveLength(1);expect(env.row().state).toBe("released");
  expect((await env.status()).json()).toMatchObject({status:"failed"});
  expect(env.service.posts()).toHaveLength(1);
 });

 it("keeps the job on the service when the content is fetched, and deletes it only on the acknowledgement",async()=>{
  const env=await setupWith(r=>{
   if(r.method==="POST")return [202,{id:ID,status:"queued"}];
   if(r.method==="DELETE")return [500,{}];
   if(r.path.endsWith(".mp4"))return [200,mp4,"video/mp4"];
   return [200,succeeded()];
  });
  const deletes=()=>env.service.calls.filter(c=>c.method==="DELETE");
  await env.execute();
  // Not settled yet: nothing to acknowledge.
  expect((await env.post("done",{idempotencyKey:KEY})).statusCode).toBe(404);
  expect((await env.status()).json()).toMatchObject({status:"completed"});
  // Fetching the content, even repeatedly (a dropped download, a restart), never deletes.
  for(let i=0;i<2;i++)expect((await env.post("content",{idempotencyKey:KEY})).statusCode).toBe(200);
  await new Promise(resolve=>setTimeout(resolve,50));expect(deletes()).toHaveLength(0);
  // The acknowledgement deletes, tolerates a failing delete and is idempotent.
  for(let i=0;i<2;i++){
   const done=await env.post("done",{idempotencyKey:KEY});
   expect(done.statusCode).toBe(200);expect(done.json()).toEqual({status:"done"});
  }
  expect(deletes()).toHaveLength(2);expect(deletes()[0]!.path).toBe("/v1/jobs/"+ID);
  // Unknown purchases and other accounts' keys are not found.
  expect((await env.post("done",{idempotencyKey:"mico-media-unknown-0001"})).statusCode).toBe(404);
  expect((await env.post("done",{})).statusCode).toBe(404);
 });

 it("deletes a failed job from the service after the hold is released",async()=>{
  const env=await setupWith(r=>{
   if(r.method==="POST")return [202,{id:ID,status:"queued"}];
   if(r.method==="DELETE")return [204,""];
   return [200,{id:ID,status:"failed",error:"the site could not be reached from the recorder",files:[]}];
  });
  await env.execute();
  expect((await env.status()).json()).toMatchObject({status:"failed",code:"demo_video_failed"});
  expect(env.ledger.released).toHaveLength(1);
  await vi.waitFor(()=>expect(env.service.calls.filter(c=>c.method==="DELETE")).toHaveLength(1));
  expect(env.service.calls.find(c=>c.method==="DELETE")!.path).toBe("/v1/jobs/"+ID);
 });

 it("deletes a failed job whose id was only learned by a recovering status poll",async()=>{
  let first=true;
  const env=await setupWith(r=>{
   if(r.method==="POST"&&first){first=false;return [500,{}];}
   if(r.method==="POST")return [200,{id:ID,status:"failed"}];
   if(r.method==="DELETE")return [204,""];
   return [200,{id:ID,status:"failed",error:"the recording ran longer than quoted",files:[]}];
  });
  const key="mico-media-recovered-failed-0001";
  expect((await env.execute(key)).json()).toMatchObject({status:"pending_reconciliation"});
  expect((await env.status(key)).json()).toMatchObject({status:"failed"});
  expect(env.ledger.released).toHaveLength(1);
  await vi.waitFor(()=>expect(env.service.calls.filter(c=>c.method==="DELETE").map(c=>c.path)).toEqual(["/v1/jobs/"+ID]));
 });

 it("keeps a repeated submission uncertain on 400, 413, 415 and 422: the site's DNS is checked before the key",async()=>{
  for(const status of [400,413,415,422]) {
   let first=true;
   const env=await setupWith(r=>{
    if(r.method==="POST"&&first){first=false;return [500,{}];}
    return [status,{error:{code:"url_not_allowed",message:"example.com is not reachable from the recorder"}}];
   });
   const key="mico-media-dns-"+status+"-0001";
   expect((await env.execute(key)).json()).toMatchObject({status:"pending_reconciliation"});
   const polled=await env.status(key);
   expect(polled.statusCode).toBeGreaterThanOrEqual(500);
   expect(polled.body).not.toContain("reachable");
   expect(env.row(key).state).toBe("uncertain");expect(env.ledger.released).toHaveLength(0);
   await cleanup.pop()!();await cleanup.pop()!();
  }
  // The first submission, in contrast, is refused for good by the same answers.
  const env=await setupWith(()=>[422,{error:{code:"url_not_allowed",message:"the address is not a public site"}}]);
  expect((await env.execute("mico-media-first-422-0001")).json()).toMatchObject({status:"not_submitted",code:"demo_video_rejected"});
 });

 it("refuses to settle before the output is verified: missing, empty or oversized files release the hold",async()=>{
  const cases:Array<[string,unknown]>=[["no bytes",{...succeeded().files[0],bytes:undefined}],["zero bytes",{...succeeded().files[0],bytes:0}],
   ["oversized",{...succeeded().files[0],bytes:10*1024*1024+1}]];
  for(const [index,[,fileView]] of cases.entries()) {
   const env=await setupWith(r=>r.method==="POST"?[202,{id:ID,status:"queued"}]:[200,succeeded({files:[fileView]})]);
   const key="mico-media-verify-"+index+"-0001";
   await env.execute(key);
   expect((await env.status(key)).json()).toMatchObject({status:"failed",code:"demo_video_failed"});
   expect(env.ledger.settled).toHaveLength(0);expect(env.ledger.released).toHaveLength(1);
   await cleanup.pop()!();await cleanup.pop()!();
  }
 });
});

describe("demo video request limits",()=>{
 const withUrl=(url:string)=>({...request(),url});
 it("accepts only same-origin paths as scene urls",()=>{
  const scene=(url:string)=>request({screenplay:{title:"T",scenes:[{url}]}});
  for(const ok of ["/","/pricing","/a/b?x=1#y"])expect(ManagedDemoVideoRequestSchema.safeParse(scene(ok)).success,ok).toBe(true);
  for(const bad of ["https://evil.example/","//evil.example/x","pricing","/a b","\\evil","/a\\b","http://127.0.0.1/"])
   expect(ManagedDemoVideoRequestSchema.safeParse(scene(bad)).success,bad).toBe(false);
 });
 it("rejects explicit ports, localhost and non-public IP literals as the recorded site",()=>{
  for(const ok of ["https://app.example.com/","https://app.example.com:443/","https://93.184.216.34/","https://[2606:4700::1111]/"])
   expect(ManagedDemoVideoRequestSchema.safeParse(withUrl(ok)).success,ok).toBe(true);
  for(const bad of ["https://192.88.99.1/","https://[3fff::1]/","https://app.example.com:8443/","https://app.example.com:80/","http://app.example.com/","https://localhost/","https://app.localhost/",
   "https://127.0.0.1/","https://10.1.2.3/","https://172.16.0.1/","https://192.168.1.1/","https://169.254.169.254/","https://100.64.0.1/","https://0.0.0.0/",
   "https://2130706433/","https://[::1]/","https://[fe80::1]/","https://[fd00::1]/","https://[::ffff:127.0.0.1]/","https://[2001:db8::1]/","https://printer.local/","https://u:p@app.example.com/"])
   expect(ManagedDemoVideoRequestSchema.safeParse(withUrl(bad)).success,bad).toBe(false);
 });
});
