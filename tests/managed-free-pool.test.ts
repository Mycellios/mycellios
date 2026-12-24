import { afterEach, describe, expect, it, vi } from "vitest";
import { freeCloudBackends } from "../src/coordinator/managed-free-cloud.js";
import { FREE_ROUTE_ID, freeRouteModel } from "../src/coordinator/managed-free-offers.js";
import { freePool } from "../src/coordinator/managed-free-pool.js";
import { ManagedTextRouter, type ManagedTextBackend } from "../src/coordinator/managed-text-router.js";

const request = {model:FREE_ROUTE_ID, messages:[{role:"user",content:"hello"}]};
const result = {response:{},receiptId:"receipt",inputTokens:4,outputTokens:2,usd:"0"};
const bind = async (_id:string) => {};
type Run = ReturnType<ManagedTextBackend["quote"]>["run"];
function source(id:string, run:Run, price="0"):ManagedTextBackend {
  return {id, ensureFresh:async()=>{}, catalog:()=>[freeRouteModel([id],0)!],
    quote:body=>({body,maximumUsd:price,maximumMicrounits:0,expiresAt:Date.now()+60_000,run})};
}
const router = (...extras:ManagedTextBackend[]) => new ManagedTextRouter(freePool(source("openrouter",async()=>result),extras));
const env = {MYCELLIOS_FREE_OPENROUTER_KEY:"test-only", MYCELLIOS_FREE_OPENROUTER_FREE_ONLY:"true"};
const model = {id:"vendor/chat:free",context_length:32768,supported_parameters:["tools"],pricing:{prompt:"0",completion:"0"}};
const answer = {id:"remote-id",choices:[{index:0,message:{role:"assistant",tool_calls:[{function:{
  name:"get_weather",arguments:'{"city":"Madrid"}'}}]}}],usage:{prompt_tokens:4,completion_tokens:2,cost:"0"}};

afterEach(()=>vi.useRealTimers());
describe("managed free sources",()=>{
  it("requires a dedicated free-only account and an allowed model",()=>{
    expect(freeCloudBackends(["*"],{MYCELLIOS_MANAGED_OPENROUTER_KEY:"paid"})).toEqual([]);
    expect(freeCloudBackends(["*"],{...env,MYCELLIOS_MANAGED_OPENROUTER_KEY:"test-only"})).toEqual([]);
    expect(freeCloudBackends(["*"],{MYCELLIOS_FREE_GROQ_KEY:"test",MYCELLIOS_FREE_GROQ_MODEL:"chat"})).toEqual([]);
    expect(freeCloudBackends(["other"],{MYCELLIOS_FREE_GROQ_KEY:"test",MYCELLIOS_FREE_GROQ_MODEL:"chat",MYCELLIOS_FREE_GROQ_FREE_ONLY:"true"})).toEqual([]);
  });
  it("probes exact-zero OpenRouter models once, pins zero maxima and rejects paid extras",async()=>{
    const transport=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({data:[
      {...model,id:"vendor/ordinary"},{...model,id:"scaledown/toolcall:free"},
      {...model,id:"vendor/bad:free",pricing:{...model.pricing,request:"0.000000001"}},
      {...model,id:"vendor/plain:free",supported_parameters:[]},model]}))
      .mockResolvedValueOnce(Response.json(answer)).mockResolvedValueOnce(Response.json(answer));
    const [backend]=freeCloudBackends(["*"],env,transport);
    await Promise.all([backend!.ensureFresh(),backend!.ensureFresh()]);
    expect(backend!.catalog()).toHaveLength(1);
    expect(()=>backend!.quote({...request,plugins:[{id:"web"}]})).toThrow("unsupported");
    expect(await backend!.quote(request).run()).toMatchObject({receiptId:"remote-id",inputTokens:4,outputTokens:2,usd:"0"});
    expect(transport).toHaveBeenCalledTimes(3);
    for(const [,init] of transport.mock.calls.slice(1)) {
      expect(init?.redirect).toBe("error");
      expect(JSON.parse(String(init?.body))).toMatchObject({model:model.id,stream:false,
        provider:{allow_fallbacks:false,max_price:{prompt:0,completion:0,request:0,image:0}}});
    }
  });
  it("rotates failed candidates and caps probes over a rolling day",async()=>{
    vi.useFakeTimers();
    const sent:string[]=[];
    const transport:typeof fetch=async(_,init)=>{
      if (!init?.body) return Response.json({data:[model,{...model,id:"other/chat:free"}]});
      sent.push(JSON.parse(String(init.body)).model);
      return Response.json({...answer,choices:[{message:{content:"no tool"}}]});
    };
    const [backend]=freeCloudBackends(["*"],env,transport);
    for(let i=0;i<12;i++){await backend!.ensureFresh();vi.advanceTimersByTime(16*60_000);}
    expect(backend!.catalog()).toEqual([]);
    expect(sent).toHaveLength(6);
    expect(new Set(sent).size).toBe(2);
    vi.advanceTimersByTime(86_400_000);
    await backend!.ensureFresh();
    expect(sent).toHaveLength(7);
  });
  it("rechecks prices frequently while healthy tool qualifications last six hours",async()=>{
    vi.useFakeTimers();
    let probes=0, listings=0, priced=false;
    const transport:typeof fetch=async(_,init)=>{
      if(init?.body){probes++;return Response.json(answer);}
      listings++;
      return Response.json({data:[priced ? {...model,pricing:{prompt:"1",completion:"0"}} : model]});
    };
    const [backend]=freeCloudBackends(["*"],env,transport);
    for(let i=0;i<144;i++){
      await backend!.ensureFresh();
      expect(backend!.catalog()).toHaveLength(1);
      vi.advanceTimersByTime(600_000);
    }
    expect(probes).toBe(4);
    expect(listings).toBe(144);
    priced=true;
    await backend!.ensureFresh();
    expect(backend!.catalog()).toEqual([]);
    expect(probes).toBe(4);
  });
  it("never admits a failed tool probe or a charged probe",async()=>{
    const transport=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({data:[model]}))
      .mockResolvedValueOnce(Response.json({...answer,usage:{...answer.usage,cost:"0.01"}}));
    const [backend]=freeCloudBackends(["*"],env,transport);
    await backend!.ensureFresh();
    expect(backend!.catalog()).toEqual([]);
  });
  it("connects pinned Groq and Workers AI endpoints and requires real usage",async()=>{
    const transport=vi.fn<typeof fetch>().mockImplementation(async()=>Response.json(answer));
    const sources=freeCloudBackends(["*"],{
      MYCELLIOS_FREE_GROQ_KEY:"test",MYCELLIOS_FREE_GROQ_FREE_ONLY:"true",MYCELLIOS_FREE_GROQ_MODEL:"chat",
      MYCELLIOS_FREE_CLOUDFLARE_KEY:"test2",MYCELLIOS_FREE_CLOUDFLARE_FREE_ONLY:"true",
      MYCELLIOS_FREE_CLOUDFLARE_ACCOUNT_ID:"a".repeat(32),MYCELLIOS_FREE_CLOUDFLARE_MODEL:"@cf/vendor/chat",
    },transport);
    await Promise.all(sources.map(s=>s.ensureFresh()));
    expect(transport.mock.calls.map(([url])=>String(url))).toEqual(["https://api.groq.com/openai/v1/chat/completions",
      "https://api.cloudflare.com/client/v4/accounts/"+"a".repeat(32)+"/ai/v1/chat/completions"]);
    transport.mockResolvedValueOnce(Response.json({...answer,usage:undefined}));
    await expect(sources[0]!.quote(request).run()).rejects.toThrow();
    expect(sources[0]!.catalog()).toEqual([]);
  });
  it("recognizes only documented Workers AI refusals without evidence of work",async()=>{
    for (const [code, retry, payload] of [[3036,true,null],[3040,true,{}],[3036,false,{usage:{}}],[9999,false,null]] as const) {
      const transport=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(answer))
        .mockResolvedValueOnce(Response.json({success:false,errors:[{code}],result:payload},{status:429}));
      const [backend]=freeCloudBackends(["*"],{
        MYCELLIOS_FREE_CLOUDFLARE_KEY:"test",MYCELLIOS_FREE_CLOUDFLARE_FREE_ONLY:"true",
        MYCELLIOS_FREE_CLOUDFLARE_ACCOUNT_ID:"a".repeat(32),MYCELLIOS_FREE_CLOUDFLARE_MODEL:"@cf/vendor/chat",
      },transport);
      await backend!.ensureFresh();
      const second=vi.fn(async()=>result);
      const r=router(backend!,source("free-native",second));
      const call=r.execute(r.quote(request),undefined,undefined,undefined,undefined,bind);
      if(retry) await expect(call).resolves.toMatchObject({usd:"0"});
      else await expect(call).rejects.toThrow("unavailable");
      expect(second).toHaveBeenCalledTimes(retry?1:0);
    }
  });
  it("switches on an explicit allowance refusal only, never a proxy status or usage-bearing error",async()=>{
    for(const body of [{error:{code:429}}, {error:{code:429},usage:{prompt_tokens:1}}, {}]){
      const transport=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({data:[model]}))
        .mockResolvedValueOnce(Response.json(answer)).mockResolvedValueOnce(Response.json(body,{status:429}));
      const [backend]=freeCloudBackends(["*"],env,transport);
      await backend!.ensureFresh();
      const second=vi.fn(async()=>result);
      const r=router(backend!,source("free-native",second));
      const call=r.execute(r.quote(request),undefined,undefined,undefined,undefined,bind);
      if(body.error && !body.usage) await expect(call).resolves.toMatchObject({usd:"0"});
      else await expect(call).rejects.toThrow("unavailable");
      expect(second).toHaveBeenCalledTimes(body.error && !body.usage ? 1 : 0);
    }
  });
  it("never waits for extra probes during startup or with a ready source",async()=>{
    const stalled={...source("free-native",async()=>result),catalog:()=>[],ensureFresh:()=>new Promise<void>(()=>{})};
    const r=router(stalled,source("free-groq",async()=>result));
    await r.ensureFresh();
    await r.ensureFresh(request);
    expect(r.catalog()).toHaveLength(1);
  });
  it("binds only exact zero, spreads concurrent work, and reserves the fourth slot for signed-in openings",async()=>{
    const gate=Promise.withResolvers<void>();
    const ids:string[]=[];
    const held=async()=>{await gate.promise;return result;};
    const r=router(source("free-native",held),source("free-groq",held),source("free-cloudflare",held,"0.0000000001"));
    const start=(account:string)=>r.execute(r.quoteForAccount(request,account),undefined,undefined,undefined,undefined,async id=>{ids.push(id);});
    const pending=Array.from({length:6},()=>start("guest:abc"));
    await expect(start("guest:abc")).rejects.toThrow("exhausted");
    pending.push(start("alice"),start("bob"));
    await expect(start("eve")).rejects.toThrow("exhausted");
    gate.resolve();
    await Promise.all(pending);
    expect(ids).toEqual(Array(4).fill(["free-native","free-groq"]).flat());
  });
  it("rebinds on explicit refusal but never on ambiguous errors or after a chunk",async()=>{
    for (const reason of ["refusal","timeout","partial"]) {
      const second=vi.fn(async()=>result);
      const r=router(source("free-native",async chunk=>{
        if(reason==="partial") chunk?.({choices:[]});
        throw new Error(reason==="timeout"?"timeout":"managed_free_tier_exhausted");
      }),source("free-groq",second));
      const call=r.execute(r.quote(request),()=>{},undefined,undefined,undefined,bind);
      if(reason==="refusal") await expect(call).resolves.toMatchObject({usd:"0"});
      else await expect(call).rejects.toThrow(reason==="partial"?"incomplete":"timeout");
      expect(second).toHaveBeenCalledTimes(reason==="refusal"?1:0);
    }
  });
});
