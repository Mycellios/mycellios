import { DirectFreeQueue } from "../src/coordinator/direct-free-queue.js";
import { directFreeBackend } from "../src/coordinator/managed-direct-free.js";
import {visibleModels,vastBackend} from "../src/coordinator/managed-vast.js";
import {wavFromSamples} from "../src/coordinator/long-form-transcription.js";
import {describe,it,expect,vi} from "vitest";
import {managedTextBackend,ManagedTextRouter} from "../src/coordinator/managed-text-router.js";
import type {ManagedModel} from "../src/contracts/managed-provider.js";
const source="mycellios/managed/vendor/text",alias="mycellios/managed/assistant";
function adapter(name:string){
 const row:ManagedModel={id:source,name:"Text",modality:"text",owned_by:"mycellios",processing:"external",pricing:{currency:"credits",unit:"token",serviceFeeBasisPoints:400,input:"0.00000104",output:"0.00000208"}};
 const execute=vi.fn(async(_q:unknown,chunk?: (v:Record<string,unknown>)=>void)=>{chunk?.({model:source,choices:[]});return {receiptId:"receipt-"+name,usd:"0.1",inputTokens:1,outputTokens:1,response:{model:source,choices:[]}};});
 return {provider:name,ensureFresh:vi.fn(async()=>{}),catalog:()=>[row],quote:vi.fn((_req:unknown)=>({maximumUsd:"0.1",maximumMicrounits:104000,expiresAt:Date.now()+60000,body:{max_tokens:10,model:"vendor/text"}})),execute};
}
describe("optional first-party provider with private upstream routing",()=>{
 it("cannot turn Mycellios Free into a paid alias or quote, even after discovery",()=>{
  const a=adapter("openrouter"), model="mycellios/managed/free";
  const r=new ManagedTextRouter([managedTextBackend("openrouter",a)],[{id:model,backend:"openrouter",model:source}]);
  expect(r.catalog()).toEqual([]);
  expect(()=>r.quote({model,messages:[]})).toThrow("managed_model_unavailable");
  Object.assign(a.catalog()[0]!.pricing,{input:"0",output:"0"});
  expect(r.catalog()).toEqual([]);
  expect(()=>r.quote({model,messages:[]})).toThrow("managed_model_unavailable");
  expect(a.execute).not.toHaveBeenCalled();
 });
 it("keeps Mycellios identity and public model names through catalog, stream and result",async()=>{
  const a=adapter("openrouter"),r=new ManagedTextRouter([managedTextBackend("openrouter",a)],[{id:alias,backend:"openrouter",model:source,name:"Assistant"}]);
  await r.ensureFresh();expect(r.catalog()).toMatchObject([{id:alias,name:"Assistant",owned_by:"mycellios",pricing:{serviceFeeBasisPoints:400}}]);
  const q=r.quote({model:alias,messages:[{role:"user",content:"Hello"}]});expect(q.provider).toBe("openrouter");
  expect(a.quote.mock.calls[0]![0]).toMatchObject({model:source});const chunk=vi.fn();expect((await r.execute(q,chunk)).response.model).toBe(alias);
  expect(chunk).toHaveBeenCalledWith({model:alias,choices:[]});expect(a.execute).toHaveBeenCalledTimes(1);
 });
 it("can attach another adapter without changing model names, Credit pricing or the user connection",async()=>{
  for(const id of ["openrouter","antseed"]){const a=adapter(id),r=new ManagedTextRouter([managedTextBackend(id,a)],[{id:alias,backend:id,model:source}]);await r.ensureFresh();
   const q=r.quote({model:alias,messages:[]});expect(q.provider).toBe(id);expect(q.maximumMicrounits).toBe(104000);expect((await r.execute(q)).response.model).toBe(alias);}
 });
 it("never falls back to another backend if the selected backend is unavailable",async()=>{
  const a=adapter("openrouter"),b=adapter("antseed");a.ensureFresh.mockRejectedValue(new Error("down"));
  const r=new ManagedTextRouter([managedTextBackend("openrouter",a),managedTextBackend("antseed",b)],[{id:alias,backend:"openrouter",model:source}]);
  await r.ensureFresh();expect(r.catalog()).toEqual([]);expect(()=>r.quote({model:alias,messages:[]})).toThrow("unavailable");expect(a.execute).not.toHaveBeenCalled();expect(b.execute).not.toHaveBeenCalled();
 });
 it("keeps legacy public IDs unless an operator explicitly maps them",async()=>{
  const a=adapter("openrouter"),r=new ManagedTextRouter([managedTextBackend("openrouter",a)]);await r.ensureFresh();expect(r.catalog()[0]?.id).toBe(source);
 });
 it("rejects ambiguous mappings and unregistered adapters instead of guessing",()=>{
  const a=adapter("openrouter"),b=managedTextBackend("openrouter",a);
  expect(()=>new ManagedTextRouter([b],[{id:alias,backend:"unknown",model:source}])).toThrow("invalid");
  expect(()=>new ManagedTextRouter([b],[{id:alias,backend:"openrouter",model:source},{id:alias,backend:"openrouter",model:source}])).toThrow("invalid");
  expect(()=>new ManagedTextRouter([b,b])).toThrow("invalid");
  expect(new ManagedTextRouter([b,managedTextBackend("other",adapter("other"))]).catalog()).toEqual([]);
 });
});

const muse = "mycellios/managed/direct/muse-glimmer-1.5-free";
const whisper = "mycellios/managed/direct/whisper-base-free";
describe("direct free bridges", () => {
 it("reserves direct names even when the operator has no bridge", () => {
  const paid = managedTextBackend("openrouter", adapter("openrouter"));
  expect(() => new ManagedTextRouter([paid], [{id:muse, backend:paid.id, model:source}])).toThrow("managed_routes_invalid");
 });
 const settings = {
  muse:{url:"https://muse.internal/v1/chat/completions",token:"m".repeat(32)},
  whisper:{url:"https://whisper.internal/v1/chat/completions",token:"w".repeat(32)},
 };
 const chat = {model:muse,messages:[{role:"user",content:"Hello"}],stream:true,max_tokens:512};
 const audio = (data:string) => ({model:whisper,messages:[{role:"user",content:[{type:"input_audio",input_audio:{format:"wav",data}}]}]});
 const consent = {accepted:async (id:string) => id === "owner"};
 const completion = (model:string, n:number) => Response.json({id:"chatcmpl-123",model,object:"chat.completion",
   choices:[{index:0,finish_reason:"stop",message:{role:"assistant",content:"Hello"}}],
   usage:{prompt_tokens:n,completion_tokens:n,total_tokens:2*n},private:"ignored"});
 it("requires independent, fixed HTTPS credentials and never accepts a destination from chat", () => {
  for (const url of ["http://muse.internal/v1/chat/completions","https://user@muse.internal/v1/chat/completions",
    settings.muse.url+"?dest=other","https://muse.internal/other"]) {
   expect(()=>directFreeBackend({muse:{...settings.muse,url}},consent)).toThrow("managed_direct_config_invalid");
  }
  expect(()=>directFreeBackend({...settings,muse:{...settings.muse,token:settings.whisper.token}},consent)).toThrow("managed_direct_config_invalid");
  const router = new ManagedTextRouter([directFreeBackend(settings,consent)]);
  for (const invalid of [{...chat,url:settings.muse.url},{...chat,tools:[]},{...chat,messages:[{role:"user",content:"é".repeat(501)}]},
    audio("https://other/clip.wav"),audio(Buffer.alloc(46).toString("base64")),audio(wavFromSamples(new Int16Array(480001)).toString("base64"))]) {
   expect(()=>router.quoteForAccount(invalid,"owner")).toThrow("managed_request_invalid");
  }
 });
 it("limits discovery and dispatch to accounts with the required consent and isolates the paid router",async()=>{
  const transport = vi.fn<typeof fetch>().mockResolvedValue(completion("muse-glimmer-1.5-free",2));
  const paid = adapter("antseed");
  const router = new ManagedTextRouter([managedTextBackend("antseed",paid),directFreeBackend(settings,consent)],
    [{id:alias,backend:"antseed",model:source}]);
  const catalog = router.catalog();
  expect(catalog.map(m=>m.id)).toEqual([alias,muse,whisper]);
  expect((await visibleModels(catalog,null)).map(m=>m.id)).toEqual([alias]);
  expect((await visibleModels(catalog,"other",consent)).map(m=>m.id)).toEqual([alias,whisper]);
  expect((await visibleModels(catalog,"owner",consent)).map(m=>m.id)).toEqual([alias,muse,whisper]);
  expect(()=>router.quote(chat)).toThrow("managed_model_unavailable");
  expect(()=>router.quoteForAccount(chat,"guest:1")).toThrow("managed_model_unavailable");
  await expect(router.quoteForAccount(chat,"other").authorize!()).rejects.toThrow("managed_vast_consent_required");
  await router.ensureFresh(chat);
  expect(paid.ensureFresh).not.toHaveBeenCalled();
  const direct = new ManagedTextRouter([directFreeBackend(settings,consent,transport)]);
  const q = direct.quoteForAccount(chat,"owner");
  await q.authorize!();
  expect(q).toMatchObject({maximumUsd:"0",maximumMicrounits:0,provider:"direct-free"});
  expect(await direct.execute(q)).toMatchObject({usd:"0",response:{model:muse}});
  expect(transport).toHaveBeenCalledWith(settings.muse.url,expect.objectContaining({redirect:"error",
    headers:expect.objectContaining({authorization:"Bearer "+settings.muse.token})}));
  expect(JSON.parse(String(transport.mock.calls[0]![1]!.body))).toMatchObject({stream:false,max_tokens:256,model:"muse-glimmer-1.5-free"});
 });
 it("sends a bounded inline WAV once and keeps audio out of the quote and receipt",async()=>{
  const transport = vi.fn<typeof fetch>().mockResolvedValue(completion("mycellios-whisper-base-free",0));
  const router = new ManagedTextRouter([directFreeBackend(settings,consent,transport)]);
  const data = wavFromSamples(new Int16Array(480000)).toString("base64");
  const q = router.quoteForAccount(audio(data),"other");
  expect(JSON.stringify(q)).not.toContain(data);
  const result = await router.execute(q);
  expect(result).toMatchObject({usd:"0",response:{model:whisper}});
  expect(JSON.stringify(result)).not.toContain(data);
  expect(result.response).not.toHaveProperty("private");
  expect(transport).toHaveBeenCalledExactlyOnceWith(settings.whisper.url,expect.objectContaining({redirect:"error",
    headers:expect.objectContaining({authorization:"Bearer "+settings.whisper.token}),body:expect.stringContaining(data)}));
 });
 it("never retries a refusal, redirect or malformed completion on another route",async()=>{
  const paid = adapter("antseed");
  const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null,{status:429}))
   .mockResolvedValueOnce(new Response(null,{status:302})).mockResolvedValueOnce(completion("other",1));
  const router = new ManagedTextRouter([managedTextBackend("antseed",paid),directFreeBackend(settings,consent,transport)]);
  for (const error of ["managed_free_tier_exhausted","managed_direct_unavailable","managed_direct_unavailable"])
   await expect(router.execute(router.quoteForAccount(chat,"owner"))).rejects.toThrow(error);
  expect(transport).toHaveBeenCalledTimes(3);
  expect(paid.execute).not.toHaveBeenCalled();
 });
 it("serves native Muse over the private node transport at zero cost and never over HTTPS",async()=>{
  let content = "Hello";
  const node = vi.fn(async (_url:string, init:{method?:string;body?:string;headers:Record<string,string>}) => {
    if (!init.method) return Response.json({data:[{id:"muse",context_length:573440}]});
    return new Response("data: "+JSON.stringify({id:"node-1",choices:[{index:0,delta:{content},finish_reason:"stop"}],
      usage:{prompt_tokens:5,completion_tokens:2}})+"\n\ndata: [DONE]\n\n");
  });
  const https = vi.fn<typeof fetch>();
  const native = vastBackend({port:19130,secret:"a".repeat(64)},consent,node,1000);
  const config = {museNative:true,whisper:settings.whisper};
  expect(()=>directFreeBackend(config,consent)).toThrow("managed_direct_config_invalid");
  expect(()=>directFreeBackend({...config,muse:settings.muse},consent,https,native)).toThrow("managed_direct_config_invalid");
  const router = new ManagedTextRouter([directFreeBackend(config,consent,https,native)]);
  expect(router.catalog().map(m=>m.id)).toEqual([whisper]);
  await router.ensureFresh(chat,"quote");
  expect(router.catalog().map(m=>m.id)).toEqual([muse,whisper]);
  const chunk = vi.fn();
  const q = router.quoteForAccount(chat,"owner");
  expect(q).toMatchObject({maximumUsd:"0",maximumMicrounits:0,provider:"direct-free"});
  expect(await router.execute(q,chunk)).toMatchObject({usd:"0",receiptId:"vast:node-1",inputTokens:5,outputTokens:2,
    response:{model:muse,choices:[{message:{content:"Hello"}}],usage:{total_tokens:7}}});
  expect(chunk).not.toHaveBeenCalled();
  expect(JSON.parse(node.mock.calls.at(-1)![1].body!)).toMatchObject({model:"muse",max_tokens:256});
  await expect(router.execute(router.quoteForAccount(chat,"other"))).rejects.toThrow("managed_vast_consent_required");
  node.mockResolvedValueOnce(new Response(null,{status:429}));
  await expect(router.execute(q)).rejects.toThrow("managed_free_tier_exhausted");
  node.mockResolvedValueOnce(new Response(null,{status:413}));
  await expect(router.execute(q)).rejects.toMatchObject({notSubmitted:true});
  node.mockRejectedValueOnce(new Error("connection lost"));
  await expect(router.execute(q)).rejects.toThrow("managed_direct_unavailable");
  content = " ";
  await expect(router.execute(router.quoteForAccount(chat,"owner"))).rejects.toThrow("managed_direct_unavailable");
  expect(https).not.toHaveBeenCalled();
 });
 it("bounds waiting by account, model and time and removes cancelled waiters",async()=>{
  vi.useFakeTimers();
  try {
   const queue = new DirectFreeQueue();
   const release = await queue.enter("owner");
   const abort = new AbortController();
   const cancelled = queue.enter("owner",abort.signal);
   const waiting = Array.from({length:3},()=>queue.enter("owner"));
   await expect(queue.enter("owner")).rejects.toThrow("managed_free_tier_exhausted");
   abort.abort(new Error("disconnected"));
   await expect(cancelled).rejects.toThrow("disconnected");
   waiting.push(queue.enter("owner"));
   for(let i=0;i<8;i++) waiting.push(queue.enter("other-"+i));
   await expect(queue.enter("extra")).rejects.toThrow("managed_free_tier_exhausted");
   const expired = Promise.all(waiting.map(w=>expect(w).rejects.toThrow("managed_free_tier_exhausted")));
   await vi.advanceTimersByTimeAsync(20 * 60_000);
   await expired;
   release();
   (await queue.enter("owner"))();
   expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
 });
 it("hides native Muse but keeps Whisper while the node is offline",async()=>{
  const native = vastBackend({port:19130,secret:"a".repeat(64)},consent,async()=>new Response(null,{status:503}));
  const router = new ManagedTextRouter([directFreeBackend({museNative:true,whisper:settings.whisper},consent,fetch,native)]);
  await router.ensureFresh(chat,"quote");
  expect(router.catalog().map(m=>m.id)).toEqual([whisper]);
  expect(()=>router.quoteForAccount(chat,"owner")).toThrow("managed_model_unavailable");
 });
});

import { SharedMuse } from "../src/coordinator/shared-gpu.js";
it("discovers Salad Muse without Vast and enforces context and consent before sending", async () => {
  const accepted = vi.fn(async () => true);
  const bridge = vi.fn<typeof fetch>();
  const pool = new SharedMuse({ muse: "https://muse.salad.cloud", key: "fixture" });
  const backend = vastBackend(undefined, { accepted }, bridge, undefined, pool);
  const model = "mycellios/managed/vast/muse";
  const request = { model, messages: [{ role: "user" as const, content: "Hello" }] };
  const mock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({
    data: [{ id: "muse-3090", meta: { n_ctx: 32768 } }],
  }));
  try {
    await backend.ensureFresh(request);
    expect(backend.catalog().map(m => m.id)).toEqual([model]);
    expect(() => backend.quote({ ...request, max_tokens: 4097 }, "a")).toThrow("managed_request_invalid");
    expect(() => backend.quote({ ...request, messages: [{ role: "user", content: "x".repeat(30000) }] }, "a"))
      .toThrow("managed_request_invalid");
    accepted.mockResolvedValueOnce(false);
    await expect(backend.quote(request, "a").run()).rejects.toMatchObject({ notSubmitted: true });
    expect(mock).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 4; i++) {
      mock.mockResolvedValueOnce(new Response("data: " + JSON.stringify({ id: "m" + i,
        choices: [{ index: 0, delta: { content: "Hello" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 2 } }) + "\n\ndata: [DONE]\n\n"));
      await expect(backend.quote(request, "a").run()).resolves.toMatchObject({ receiptId: "salad:m" + i });
    }
    mock.mockRejectedValueOnce(new Error("connection lost"));
    await expect(backend.quote(request, "a").run()).rejects.toThrow();
    expect(mock).toHaveBeenCalledTimes(6);
    expect(bridge).not.toHaveBeenCalled();
  } finally { mock.mockRestore(); }
});

it("measures long dedicated Muse prompts after consent and before inference", async () => {
  const muse = "https://muse.salad.cloud";
  const pool = new SharedMuse({ muse, museOnly: true, key: "fixture" });
  const accepted = vi.fn(async () => true);
  const backend = vastBackend(undefined, { accepted }, undefined, undefined, pool);
  const request = { model: "mycellios/managed/vast/muse", messages: [{ role: "user" as const, content: "x".repeat(180000) }] };
  const catalog = () => Response.json({ data: [{ id: "muse-3090", meta: { n_ctx: 131072 } }] });
  const mock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(catalog()).mockResolvedValueOnce(catalog());
  try {
    expect(await new SharedMuse({ muse, key: "fixture" }).ready()).toBe(false);
    await backend.ensureFresh(request);
    expect(backend.catalog()[0]).toMatchObject({ context_length: 130048, max_input_tokens: 121856 });
    const quote = backend.quote(request, "a");
    accepted.mockResolvedValueOnce(false);
    await expect(quote.run()).rejects.toMatchObject({ notSubmitted: true });
    expect(mock).toHaveBeenCalledTimes(2);
    mock.mockResolvedValueOnce(Response.json({prompt:"large"}))
      .mockResolvedValueOnce(Response.json({tokens:Array(125953).fill(1)}));
    await expect(quote.run()).rejects.toMatchObject({ notSubmitted: true });
    expect(mock).toHaveBeenCalledTimes(4);
    mock.mockResolvedValueOnce(Response.json({prompt:"fits"}))
      .mockResolvedValueOnce(Response.json({tokens:Array(50000).fill(1)}))
      .mockResolvedValueOnce(new Response("data: " + JSON.stringify({id:"long",
        choices:[{index:0,delta:{content:"OK"},finish_reason:"stop"}],
        usage:{prompt_tokens:50000,completion_tokens:2}}) + "\n\ndata: [DONE]\n\n"));
    await expect(quote.run()).resolves.toMatchObject({receiptId:"salad:long",inputTokens:50000});
    expect(mock.mock.calls.slice(-3).map(([url]) => url)).toEqual(
      [muse+"/apply-template",muse+"/tokenize",muse+"/v1/chat/completions"]);
  } finally { mock.mockRestore(); }
});

it("serves dedicated Salad Qwen4 with images, its own identity and no Muse route", async () => {
  const qwen = "https://qwen.salad.cloud", model = "mycellios/managed/vast/qwen4-35b-a3b";
  const accepted = vi.fn(async () => true);
  const pool = new SharedMuse({ qwen, key: "fixture" });
  const router = new ManagedTextRouter([vastBackend(undefined, { accepted }, undefined, undefined, pool)]);
  const png = Buffer.alloc(24);
  png.write("89504e470d0a1a0a0000000d49484452", "hex");
  png.writeUInt32BE(640, 16); png.writeUInt32BE(480, 20);
  const request = { model, max_tokens: 100, messages: [{ role: "user" as const, content: [
    { type: "text", text: "What is this?" },
    { type: "image_url", image_url: { url: "data:image/png;base64," + png.toString("base64") } }] }] };
  const catalog = (id: string, n_ctx = 131072) => Response.json({ data: [{ id, meta: { n_ctx } }] });
  const mock = vi.spyOn(globalThis, "fetch");
  try {
    mock.mockResolvedValueOnce(catalog("muse-3090")).mockResolvedValueOnce(catalog("qwen4-3090", 32768))
      .mockResolvedValueOnce(catalog("qwen4-3090"));
    expect(await pool.ready()).toBe(false);
    expect(await pool.ready()).toBe(false);
    await router.ensureFresh(request);
    expect(router.catalog()).toMatchObject([{ id: model, context_length: 130048, input_modalities: ["text", "image"] }]);
    expect(() => router.quoteForAccount({ ...request, model: "mycellios/managed/vast/muse" }, "a")).toThrow("managed_model_unavailable");
    const quote = router.quoteForAccount(request, "a");
    expect(quote.provider).toBe("salad-muse");
    mock.mockResolvedValueOnce(new Response("data: " + JSON.stringify({ id: "q1",
      choices: [{ index: 0, delta: { content: "A square" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 300, completion_tokens: 3 } }) + "\n\ndata: [DONE]\n\n"));
    await expect(router.execute(quote)).resolves.toMatchObject({ receiptId: "salad:q1", inputTokens: 300 });
    const [url, init] = mock.mock.calls.at(-1)!;
    expect(url).toBe(qwen + "/v1/chat/completions");
    expect(JSON.parse(String(init!.body))).toMatchObject({ model: "qwen4-3090", messages: request.messages });
  } finally { mock.mockRestore(); }
});
