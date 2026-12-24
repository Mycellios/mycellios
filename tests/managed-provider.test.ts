import Fastify from "fastify";
import { handleManagedChat, mountManagedProviderRoutes, type TextGateway } from "../src/coordinator/managed-provider-routes.js";
import { DIRECT_WHISPER } from "../src/contracts/managed-provider.js";
import { describe, expect, it, vi, afterEach } from "vitest";
import { effectiveFundingCostBasisPoints,managedCharge, markedUpUnitPrice, tokenCost, usdAtoms } from "../src/economy/managed-pricing.js";
import { ManagedOpenRouter, MANAGED_MODEL_PREFIX, parseManagedProviderJson } from "../src/coordinator/managed-openrouter.js";
import { readManagedProviderConfig } from "../src/core/managed-provider-config.js";
import { readManagedTextStream } from "../src/coordinator/managed-text-stream.js";
import { nativeCreditMetadata } from "../src/coordinator/model-credit-pricing.js";
import type { EconomicLedger } from "../src/economy/economic-ledger.js";

const model = { id: "vendor/text", name: "Text model", context_length: 131072,
  architecture: { output_modalities: ["text"] }, pricing: { prompt: "0.000001", completion: "0.000002", request: "0" } };
const request = { model: MANAGED_MODEL_PREFIX + model.id, messages: [{ role: "user", content: "Hello" }], max_tokens: 10 };
afterEach(() => vi.useRealTimers());
describe("managed exact prices", () => {
  it("isolates the Omni call budget from the general request limit", () => {
    const env = { MYCELLIOS_MANAGED_UPSTREAM: "openrouter", MYCELLIOS_MANAGED_PROVIDER_ENABLED: "true",
      MYCELLIOS_MANAGED_OPENROUTER_KEY: "fixture", MYCELLIOS_MANAGED_REQUEST_LIMIT_MICROUNITS: "100000",
      MYCELLIOS_MANAGED_DAILY_LIMIT_MICROUNITS: "10000000", MYCELLIOS_OMNI_CALL_LIMIT_MICROUNITS: "200000" };
    expect(readManagedProviderConfig(env)).toMatchObject({requestLimitMicrounits:100000, omniCallLimitMicrounits:200000});
    for (const value of ["0", "NaN", "200001", "0.5"])
      expect(() => readManagedProviderConfig({...env, MYCELLIOS_OMNI_CALL_LIMIT_MICROUNITS:value})).toThrow("managed_omni_limit_invalid");
  });
  it("covers effective supplier fees before adding the Mycellios 4 percent, with no free positive-cost requests",()=>{
    expect(managedCharge("1",550)).toMatchObject({upstreamMicrounits:1000000,fundingCostMicrounits:55000,serviceFeeMicrounits:42200,totalMicrounits:1097200});
    expect(markedUpUnitPrice("0.000001",550)).toBe("0.0000010972");
    expect(managedCharge("0",550).totalMicrounits).toBe(0);
    expect(managedCharge("0.000000000001",550).totalMicrounits).toBe(1);
    expect(()=>managedCharge("1",-1)).toThrow("funding_cost_invalid");
    expect(effectiveFundingCostBasisPoints("105.5","100")).toBe(550);
    expect(effectiveFundingCostBasisPoints("5.8","5")).toBe(1600);
    expect(effectiveFundingCostBasisPoints("1.000001","1")).toBe(1);
    expect(()=>effectiveFundingCostBasisPoints("1","0")).toThrow("funding_receipt_invalid");
  });
  it("publishes native route price bounds without the external 4 percent markup", async () => {
    const resolve = vi.fn().mockResolvedValueOnce({ inputMicrounitsPerToken: 2, outputMicrounitsPerToken: 3 })
      .mockResolvedValueOnce({ inputMicrounitsPerToken: 4, outputMicrounitsPerToken: 1 });
    const ledger = { resolvePricingPolicy: resolve } as unknown as EconomicLedger;
    expect(await nativeCreditMetadata(ledger, { id: "native", replicas: 1, pipelines: 1 })).toEqual({
      processing: "network", creditEligible: true, pricing: { currency: "credits", unit: "token", serviceFeeBasisPoints: 0,
        estimate: "maximum", input: "0.000004", output: "0.000003" } });
  });
  it("does not describe an unpriced native route as free", async () => {
    const ledger = { resolvePricingPolicy: vi.fn().mockResolvedValue(null) } as unknown as EconomicLedger;
    expect(await nativeCreditMetadata(ledger, { id: "native", replicas: 1, pipelines: 0 })).toEqual({ processing: "network", creditEligible: false });
  });
  it.each([["1", 1000000, 40000, 1040000], ["0.25", 250000, 10000, 260000],
    ["0.000001", 1, 1, 2], ["0.0000001", 1, 0, 1], ["1e-6", 1, 1, 2], ["0", 0, 0, 0]])(
    "adds 4 percent once with safe wallet rounding to %s", (usd, cost, fee, total) => {
      expect(managedCharge(usd)).toMatchObject({ upstreamMicrounits: cost, serviceFeeMicrounits: fee, totalMicrounits: total });
    });
  it("preserves tiny unit prices and sums token costs before rounding", () => {
    expect(markedUpUnitPrice("0.000000125")).toBe("0.00000013");
    expect(tokenCost("0.000000125", "0.0000005", 1000000, 1000000)).toBe("0.625");
    expect(managedCharge("0.625").totalMicrounits).toBe(650000);
    expect(usdAtoms("1.25e-7")).toBe(125000000000n);
  });
  it.each(["-1", "NaN", "Infinity", "1,2", "01", "", "1e99", "0.0000000000000000001"])("rejects invalid money %s", v => {
    expect(() => managedCharge(v)).toThrow();
  });
  it("retains source money rather than parsing it through a float", () => {
    expect(parseManagedProviderJson('{"usage":{"cost":0.000000123456789123}}')).toEqual({ usage: { cost: "0.000000123456789123" } });
  });
});
describe("managed private upstream adapter", () => {
  it("discovers every modality, keeps unknown costs unavailable and never sends inference during discovery",async()=>{
    const transport=vi.fn<typeof fetch>().mockResolvedValue(Response.json({data:[model,
      {...model,id:"vendor/image",architecture:{input_modalities:["text"],output_modalities:["image"]}},
      {...model,id:"vendor/embedding",architecture:{output_modalities:["embeddings"]}},
      {...model,id:"vendor/special",pricing:{...model.pricing,unknown_fee:"0.01"}}]}));
    const provider=new ManagedOpenRouter("fixture",["*"],transport,550);await provider.refresh();
    expect(String(transport.mock.calls[0]?.[0]).endsWith("/models?output_modalities=all")).toBe(true);
    expect(provider.inventory()).toHaveLength(4);expect(provider.catalog()).toHaveLength(1);
    expect(provider.inventory().filter(m=>!m.available)).toHaveLength(3);
    expect(transport.mock.calls.every(([,init])=>init?.method==="GET")).toBe(true);
  });
  it("never offers an OpenRouter free tier: free models come only through AntSeed",async()=>{
    const transport=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({data:[model,{...model,id:"vendor/free",pricing:{prompt:"0",completion:"0"}}]}));
    const provider=new ManagedOpenRouter("fixture",["*"],transport,550);await provider.refresh();
    expect(provider.catalog().map(m=>m.id)).toEqual(["mycellios/managed/vendor/text"]);
    expect(provider.inventory().find(m=>m.id.endsWith("/free"))?.reason).toBe("free_requires_antseed");
    expect(()=>provider.quote({...request,model:"mycellios/managed/vendor/free"})).toThrow();
    expect(transport.mock.calls.filter(([,i])=>i?.method==="POST")).toHaveLength(0);
  });
  it("reserves fixed per-request charges and tiered token prices with supplier fees and upstream rate caps",async()=>{
    const transport=vi.fn<typeof fetch>().mockResolvedValue(Response.json({data:[{...model,pricing:{...model.pricing,request:"0.1",overrides:[{min_prompt_tokens:100,prompt:"0.000005",request:"0.2"}]}}]}));
    const provider=new ManagedOpenRouter("fixture",["*"],transport,550);await provider.refresh();
    const q=provider.quote(request);expect(Number(q.maximumUsd)).toBeGreaterThan(0.2);
    expect(q.maximumMicrounits).toBe(managedCharge(q.maximumUsd,550).totalMicrounits);
    expect(q.body.provider.max_price).toEqual({prompt:5,completion:2,request:0.2,image:0});
    expect(provider.catalog()[0]?.pricing.request).toBe("0.21944");
  });
  it("automatically discovers more than a hundred compatible models and refreshes new arrivals without a named list",async()=>{
    const rows=Array.from({length:160},(_,i)=>({...model,id:`vendor/model-${i}`}));
    const transport=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({data:rows})).mockResolvedValueOnce(Response.json({data:[...rows.slice(1),{...model,id:"new-vendor/new-model"}]}));
    const provider=new ManagedOpenRouter("fixture",["*"],transport,0);await provider.refresh();
    expect(provider.catalog()).toHaveLength(160);expect(provider.catalog().every(m=>m.owned_by==="mycellios"&&m.pricing.serviceFeeBasisPoints===400)).toBe(true);
    await provider.refresh();expect(provider.catalog()).toHaveLength(160);
    expect(provider.catalog().some(m=>m.id==="mycellios/managed/new-vendor/new-model")).toBe(true);
    expect(provider.catalog().some(m=>m.id==="mycellios/managed/vendor/model-0")).toBe(false);
    expect(transport.mock.calls.every(([,init])=>init?.method==="GET")).toBe(true);
  });
  it("merges native network and automatically discovered external models into one first-party catalog",async()=>{
    const provider=new ManagedOpenRouter("fixture",["*"],vi.fn<typeof fetch>().mockResolvedValue(Response.json({data:[model]})),0);await provider.refresh();
    const {mycelliosModelCatalog}=await import("../src/coordinator/model-credit-pricing.js");
    const ledger={resolvePricingPolicy:vi.fn().mockResolvedValue({inputMicrounitsPerToken:1,outputMicrounitsPerToken:2})} as unknown as EconomicLedger;
    const catalog=await mycelliosModelCatalog([{id:"network-text",replicas:1,pipelines:0}],ledger,{catalog:async()=>provider.catalog()});
    expect(catalog.data).toHaveLength(2);expect(catalog.data.every(row=>row.owned_by==="mycellios")).toBe(true);
    expect(catalog.data.map(row=>row.processing)).toEqual(["network","external"]);
  });
  it("marks the decision replica as a tool-less decision service, not chat capacity",async()=>{
    const {mycelliosModelCatalog}=await import("../src/coordinator/model-credit-pricing.js");
    const ledger={resolvePricingPolicy:vi.fn().mockResolvedValue({inputMicrounitsPerToken:1,outputMicrounitsPerToken:2})} as unknown as EconomicLedger;
    const catalog=await mycelliosModelCatalog([{id:"jev",replicas:0,pipelines:1,contextLimit:256},{id:"network-text",replicas:0,pipelines:1,contextLimit:6144,maxOutputTokens:96},{id:"unknown-window",replicas:1,pipelines:0}],ledger,null);
    expect(catalog.data[0]).toMatchObject({id:"jev",task:"decision",supports_tools:false,context_length:256});
    expect(catalog.data[1]).toMatchObject({id:"network-text",context_length:6144,max_output_tokens:96});
    expect(catalog.data[1]).not.toHaveProperty("task");
    expect(catalog.data[2]).not.toHaveProperty("context_length");
  });
  async function fixture(rows: unknown[] = [model]) {
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ data: rows }));
    const provider = new ManagedOpenRouter("private-shared-key", [model.id], transport,0);
    await provider.refresh();
    return { provider, transport };
  }
  it("publishes Mycellios and final credits, with honest external processing", async () => {
    const { provider, transport } = await fixture([model, { ...model, id: "not-approved" }]);
    const catalog = provider.catalog();
    expect(catalog).toHaveLength(1);
    expect(catalog[0]).toMatchObject({ owned_by: "mycellios", processing: "external", modality: "text",
      pricing: { input: "0.00000104", output: "0.00000208", serviceFeeBasisPoints: 400 } });
    expect(JSON.stringify(catalog)).not.toContain("openrouter");
    expect(JSON.stringify(catalog)).not.toContain("private-shared-key");
    expect(transport.mock.calls[0]![1]).toMatchObject({ method: "GET", redirect: "error" });
  });
  it.each([{ ...model, pricing: {} }, { ...model, pricing: { ...model.pricing, request: "-1" } },
    { ...model, pricing: { ...model.pricing, web_search: "0.01" },supported_parameters:["web_search_options"] },
    { ...model, architecture: { output_modalities: ["video"] } }, { ...model, architecture: { output_modalities: ["text","image"] } }, { ...model, context_length: 0 }])(
    "does not offer unknown costs or unsupported capabilities", async row => {
      expect((await fixture([row])).provider.catalog()).toEqual([]);
    });
  it("pins the selected upstream model, budgets and sanitized receipt without rerouting", async () => {
    const { provider, transport } = await fixture();
    transport.mockResolvedValueOnce(new Response('{"id":"gen-one","choices":[{"index":0,"message":{"role":"assistant","content":"Hi"},"finish_reason":"stop"}],"usage":{"cost":0.000012,"prompt_tokens":2,"completion_tokens":3}}'));
    const quote = provider.quote({ ...request, store: false });
    const result = await provider.execute(quote);
    expect(quote.maximumMicrounits).toBeGreaterThan(12);
    expect(result.usd).toBe("0.000012");
    expect(result.response).toMatchObject({ model: request.model, usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } });
    const sent = JSON.parse(String(transport.mock.calls[1]![1]!.body));
    expect(sent).toMatchObject({ model: model.id, provider: { allow_fallbacks: false }, max_tokens: 10, stream: false, store: false });
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it("admits optional search pricing without enabling search, and quotes upper bounds for tiered cache/reasoning prices",async()=>{
    const {provider}=await fixture([{...model,pricing:{...model.pricing,web_search:"0.01",internal_reasoning:"0.000003",input_cache_write:"0.000004",overrides:[{min_prompt_tokens:200000,prompt:"0.000005",completion:"0.000006"}]}}]);
    expect(provider.catalog()[0]?.pricing).toMatchObject({input:"0.0000052",output:"0.00000624",estimate:"maximum"});
    const quote=provider.quote(request);expect(quote.body.plugins).toEqual([{id:"web",enabled:false}]);
    expect(()=>provider.quote({...request,plugins:[{id:"web"}]})).toThrow("unsupported");
    expect(()=>provider.quote({...request,tools:[{type:"openrouter:web_search"}]})).toThrow();
  });
  it.each([{ ...request, plugins: [{ id: "web" }] }, { ...request, provider: { order: ["other"] } },
    { ...request, stream: "invalid" }, { ...request, max_tokens: -1 },
    { ...request, store: true },
    { ...request, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "http://internal/" } }] }] }])(
    "rejects unqualified paid options before a POST", async body => {
      const { provider, transport } = await fixture();
      expect(() => provider.quote(body)).toThrow();
      expect(transport).toHaveBeenCalledTimes(1);
    });
  it("never retries after an uncertain submission or missing cost", async () => {
    const { provider, transport } = await fixture();
    transport.mockRejectedValueOnce(new Error("timeout"));
    await expect(provider.execute(provider.quote(request))).rejects.toThrow("timeout");
    expect(transport).toHaveBeenCalledTimes(2);
    transport.mockResolvedValueOnce(Response.json({ id: "gen-x", choices: [{}], usage: { prompt_tokens: 1, completion_tokens: 2 } }));
    await expect(provider.execute(provider.quote(request))).rejects.toThrow("receipt_missing");
    expect(transport).toHaveBeenCalledTimes(3);
  });
  it("withdraws stale offers instead of advertising old prices", async () => {
    const { provider } = await fixture(); vi.useFakeTimers(); vi.advanceTimersByTime(300001);
    expect(provider.catalog()).toEqual([]);
    expect(() => provider.quote(request)).toThrow("model_unavailable");
  });
});
describe("operator managed configuration", () => {
  it("requires an explicit valid effective funding cost for paid admission, never guesses fees",()=>{
    const env={MYCELLIOS_MANAGED_UPSTREAM:"openrouter",MYCELLIOS_MANAGED_PROVIDER_ENABLED:"true",MYCELLIOS_MANAGED_OPENROUTER_KEY:"fixture",MYCELLIOS_MANAGED_REQUEST_LIMIT_MICROUNITS:"1000000",MYCELLIOS_MANAGED_DAILY_LIMIT_MICROUNITS:"10000000"};
    expect(readManagedProviderConfig(env)?.fundingCostBasisPoints).toBeUndefined();
    expect(readManagedProviderConfig({...env,MYCELLIOS_MANAGED_FUNDING_COST_BASIS_POINTS:"550"})?.fundingCostBasisPoints).toBe(550);
    for(const value of ["","-1","NaN","0.5","100001"])expect(()=>readManagedProviderConfig({...env,MYCELLIOS_MANAGED_FUNDING_COST_BASIS_POINTS:value})).toThrow("funding_cost_invalid");
    expect(()=>readManagedProviderConfig({...env,MYCELLIOS_MANAGED_MEDIA_OFFERS:'[{"maximumUsd":"1"}]'})).toThrow("media_cost_contract_not_qualified");
  });
  it("defaults an explicitly enabled service to automatic catalog discovery, while retaining budget and key requirements",()=>{
    const env={MYCELLIOS_MANAGED_UPSTREAM:"openrouter",MYCELLIOS_MANAGED_PROVIDER_ENABLED:"true",MYCELLIOS_MANAGED_OPENROUTER_KEY:"fixture",MYCELLIOS_MANAGED_REQUEST_LIMIT_MICROUNITS:"1000000",MYCELLIOS_MANAGED_DAILY_LIMIT_MICROUNITS:"10000000"};
    expect(readManagedProviderConfig(env)?.modelAllowlist).toEqual(["*"]);
    expect(readManagedProviderConfig(env)?.mediaEnabled).toBe(false);
    expect(readManagedProviderConfig({...env,MYCELLIOS_MANAGED_MEDIA_ENABLED:"true"})?.mediaEnabled).toBe(true);
    expect(()=>readManagedProviderConfig({...env,MYCELLIOS_MANAGED_MODEL_ALLOWLIST:'["*","vendor/text"]'})).toThrow("invalid");
    expect(readManagedProviderConfig({...env,MYCELLIOS_MANAGED_MODEL_ALLOWLIST:'["vendor/text"]'})?.modelAllowlist).toEqual(["vendor/text"]);
  });
  it("is off by default, even if another provider's key exists", () => {
    expect(readManagedProviderConfig({ OPENROUTER_API_KEY: "personal" })).toBeUndefined();
  });
  it("requires explicit model and spending limits without echoing secrets", () => {
    expect(() => readManagedProviderConfig({ MYCELLIOS_MANAGED_UPSTREAM: "openrouter", MYCELLIOS_MANAGED_PROVIDER_ENABLED: "true", MYCELLIOS_MANAGED_OPENROUTER_KEY: "secret" })).toThrow("managed_configuration_invalid");
    expect(readManagedProviderConfig({ MYCELLIOS_MANAGED_UPSTREAM: "openrouter", MYCELLIOS_MANAGED_PROVIDER_ENABLED: "true", MYCELLIOS_MANAGED_OPENROUTER_KEY: "secret",
      MYCELLIOS_MANAGED_MODEL_ALLOWLIST: '["vendor/text"]', MYCELLIOS_MANAGED_REQUEST_LIMIT_MICROUNITS: "1000000",
      MYCELLIOS_MANAGED_DAILY_LIMIT_MICROUNITS: "10000000" }))
      .toMatchObject({ modelAllowlist: ["vendor/text"], requestLimitMicrounits: 1000000 });
  });
});
describe("managed real SSE parsing", () => {
  const event = (value: unknown) => `data: ${JSON.stringify(value)}\r\n\r\n`;
  const delta = (value: unknown, finish: string | null = null) => ({ id: "gen-stream", created: 1, model: "vendor/text",
    choices: [{ index: 0, delta: value, finish_reason: finish }] });
  const usage = event({ id: "gen-stream", created: 1, choices: [], usage: { cost: 0.00001, prompt_tokens: 2, completion_tokens: 3 } });
  function response(text: string) {
    const bytes = new TextEncoder().encode(text);
    return new Response(new ReadableStream({ start(controller) {
      for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
      controller.close();
    } }));
  }
  it("streams fragmented deltas immediately, preserves exact usage and withholds completion until billing", async () => {
    const chunks: Record<string, unknown>[] = [];
    const result = await readManagedTextStream(response(event(delta({ role: "assistant", content: "Ho" })) + event(delta({ content: "la" }))
      + event(delta({}, "stop")) + usage + "data: [DONE]\r\n\r\n"), AbortSignal.timeout(1000), parseManagedProviderJson, request.model, c => chunks.push(c));
    expect(result).toMatchObject({ usage: { cost: "0.00001" }, choices: [{ message: { content: "Hola" }, finish_reason: "stop" }] });
    expect(chunks[0]).toMatchObject({ model: request.model, choices: [{ delta: { content: "Ho" } }] });
    expect(chunks.flatMap(c => c.choices as Array<{ finish_reason: unknown }>).every(c => c.finish_reason === null)).toBe(true);
    expect(JSON.stringify(chunks)).not.toContain("cost");
  });
  it("assembles incremental ordinary tool calls without the Qwen XML envelope", async () => {
    const text = event(delta({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read", arguments: '{"p":' } }] }))
      + event(delta({ tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] }, "tool_calls")) + usage + "data: [DONE]\n\n";
    const result = await readManagedTextStream(response(text), AbortSignal.timeout(1000), parseManagedProviderJson, request.model);
    expect(result.choices[0]?.message).toMatchObject({ tool_calls: [{ id: "call_1", function: { name: "read", arguments: '{"p":"x"}' } }] });
  });
  it.each([
    event(delta({ content: "partial" })),
    event(delta({ content: "partial" }, "stop")) + "data: [DONE]\n\n",
    event(delta({ content: "partial" })) + usage + "data: [DONE]\n\n",
    event(delta({ content: "partial" })) + event({ error: { message: "private upstream failure" } }),
  ])("rejects incomplete or failed streams rather than claiming a free completed request", async text => {
    await expect(readManagedTextStream(response(text), AbortSignal.timeout(1000), parseManagedProviderJson, request.model)).rejects.toThrow();
  });
});

import { vastPrice, vastBackend, visibleModels } from "../src/coordinator/managed-vast.js";
it("includes the service fee in both Vast tariffs, rounding only the final request", () => {
  for (const [input, output, micros] of [[1000000,0,50000],[0,1000000,200000],[20,5,2],[1,1,1],[1000,250,100]] as const)
    expect(managedCharge(vastPrice(input, output)).totalMicrounits).toBe(micros);
  expect(() => vastPrice(-1,0)).toThrow();
});
it("does not advertise either model when the private node is unavailable", async () => {
  const backend = vastBackend({port:19130,secret:"a".repeat(64)}, {accepted:async()=>true},
    async () => Response.json({data:[]}));
  await backend.ensureFresh();
  expect(backend.catalog()).toEqual([]);
});

it("only lists Vast models to consenting accounts and preserves demo restrictions", async () => {
  const list = ["local","other","mycellios/managed/vast/muse","mycellios/managed/vast/qwen4-35b-a3b"].map(id => ({id}));
  const consent = { accepted: async (id:string) => id === "alice" };
  expect(await visibleModels(list, "alice", consent)).toEqual(list);
  expect(await visibleModels(list, "bob", consent)).toEqual(list.slice(0,2));
  expect(await visibleModels(list, null, consent)).toEqual(list.slice(0,2));
  expect(await visibleModels(list, "demo:1", consent, "local")).toEqual(list.slice(0,1));
});

import { vastBodyLimits } from "../src/coordinator/managed-vast.js";
it("publishes Vast context after the worker margin and reserves room for output", async () => {
  const backend = vastBackend({port:19130,secret:"a".repeat(64)}, {accepted:async()=>true},
    async () => Response.json({data:[{id:"muse",context_length:573440},{id:"qwen4-35b-a3b",context_length:262144}]}));
  await backend.ensureFresh();
  expect(backend.catalog()).toMatchObject([
    {name:"Muse Glimmer 1.5 30B · Mycellios",processing:"external",context_length:572416,max_input_tokens:539648,max_output_tokens:32768},
    {name:"Qwen4 35B A3B · Mycellios",processing:"external",context_length:261120,max_input_tokens:228352,max_output_tokens:32768},
  ]);
  for (const {id} of backend.catalog()) {
    const big = (n:number) => backend.quote({model:id,messages:[{role:"user",content:"x".repeat(n)}]}, "alice");
    expect(big(600000).maximumMicrounits).toBeGreaterThan(0);
    expect(() => big(4 << 20)).toThrow("managed_request_invalid");
  }
});
it("accepts the Agent SDK store opt-out on Vast without forwarding storage options", async () => {
  const backend = vastBackend({port:19130,secret:"a".repeat(64)}, {accepted:async()=>true},
    async () => Response.json({data:[{id:"muse",context_length:573440},{id:"qwen4-35b-a3b",context_length:262144}]}));
  await backend.ensureFresh();
  expect(backend.catalog()).toHaveLength(2);
  for (const {id} of backend.catalog()) {
    const request = {model:id,messages:[{role:"user",content:"test"}],max_tokens:256,stream:true};
    const normal = backend.quote(request, "alice");
    const sdk = backend.quote({...request,store:false}, "alice");
    expect(sdk.body).toEqual(normal.body);
    expect(sdk.body).not.toHaveProperty("store");
    expect(sdk.maximumMicrounits).toBe(normal.maximumMicrounits);
    for (const store of [true, "false", null, 0]) {
      expect(() => backend.quote({...request,store}, "alice")).toThrow("managed_request_invalid");
    }
    expect(() => backend.quote({...request,store:false,unknown:true}, "alice")).toThrow("managed_request_invalid");
  }
});
it("retains a validated Muse receipt when delivery fails and the upstream socket stays open", async () => {
  const controller = new AbortController();
  const chunk = vi.fn(() => { controller.abort(); throw new Error("closed"); });
  const backend = vastBackend({port:19130,secret:"a".repeat(64)}, {accepted:async()=>true}, async (_, init) => {
    if (!init.method) return Response.json({data:[{id:"muse",context_length:573440}]});
    const rows = [{id:"proof", choices:[{index:0,delta:{content:"hello"},finish_reason:"stop"}]},
      {id:"proof",choices:[],usage:{prompt_tokens:5,completion_tokens:1}}];
    return new Response(new ReadableStream({start(stream) {
      for (const row of rows) stream.enqueue(Buffer.from("data: "+JSON.stringify(row)+"\n\n"));
      stream.enqueue(Buffer.from("data: [DONE]\n\n"));
    }}));
  });
  await backend.ensureFresh();
  const quote = backend.quote({...request, model:"mycellios/managed/vast/muse"}, "alice");
  await expect(quote.run(chunk,undefined,undefined,controller.signal)).resolves.toMatchObject({
    receiptId:"vast:proof",inputTokens:5,outputTokens:1,
  });
  expect(chunk).toHaveBeenCalledTimes(1);
});
it("extends Vast bodies and admits bounded direct Whisper audio on quote and nested execute", async () => {
  const app = Fastify();
  try {
    for (const path of ["chat","quote","execute"]) {
      const wrapped = path === "execute";
      app.post("/"+path, vastBodyLimits(path === "chat" ? 2 << 20 : 262144, wrapped), async () => "ok");
    }
    for (const path of ["chat","quote","execute"]) {
      const post = (model:string, n:number) => {
        const body = {model,messages:[{role:"user",content:" word".repeat(n)}]};
        return app.inject({method:"POST",url:"/"+path,payload:path === "execute" ? {request:body,quoteToken:"token"} : body});
      };
      const id = "mycellios/managed/vast/muse";
      expect((await post(id,524288)).statusCode).toBe(200);
      expect((await post(id+"-other",path === "chat" ? 524288 : 60000)).statusCode).toBe(413);
      expect((await post(id,850000)).statusCode).toBe(413);
      const whisper = "mycellios/managed/direct/whisper-base-free";
      expect((await post(whisper,380000)).statusCode).toBe(200);
      expect((await post(whisper,430000)).statusCode).toBe(413);
    }
  } finally { await app.close(); }
});

it("forwards a long Vast prompt over loopback and propagates a definitive refusal", async () => {
  const bridge = Fastify({ bodyLimit: 8 << 20 });
  bridge.get("/gguf/v1/models", async () => ({data:[{id:"muse",context_length:573440}]}));
  let count = 0;
  bridge.post("/gguf/v1/chat/completions", async (req, reply) => {
    const body = req.body as {messages:{content:string}[]};
    expect(body.messages[0]?.content.length).toBe(2621440);
    if (count++) return reply.code(413).send();
    const packet = {id:"long",choices:[{index:0,delta:{content:"ok"},finish_reason:"stop"}],
      usage:{prompt_tokens:524288,completion_tokens:1}};
    return reply.type("text/event-stream").send("data: "+JSON.stringify(packet)+"\n\ndata: [DONE]\n\n");
  });
  try {
    const port = Number(new URL(await bridge.listen({host:"127.0.0.1",port:0})).port);
    const backend = vastBackend({port,secret:"b".repeat(64)}, {accepted:async()=>true});
    await backend.ensureFresh();
    const quote = () => backend.quote({model:"mycellios/managed/vast/muse",
      messages:[{role:"user",content:" word".repeat(524288)}]}, "alice");
    await expect(quote().run()).resolves.toMatchObject({inputTokens:524288,outputTokens:1});
    await expect(quote().run()).rejects.toMatchObject({notSubmitted:true});
  } finally { await bridge.close(); }
});

it("allows bounded inline images only on vision-ready Muse and reserves visual tokens", async () => {
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL3WQAAAABJRU5ErkJggg==";
  const request = (url: string, model = "muse", role = "user", count = 1) => ({
    model: "mycellios/managed/vast/" + model,
    messages: [{role, content: Array(count).fill({type:"image_url",image_url:{url}})}],
  });
  for (const vision of [false, true]) {
    const backend = vastBackend({port:19130,secret:"a".repeat(64)}, {accepted:async()=>true},
      async () => Response.json({data:[{id:"muse",context_length:vision ? 524288 : 573440,vision,conversation_cache:true},
        {id:"qwen4-35b-a3b",context_length:262144}]}));
    await backend.ensureFresh();
    if (!vision) {
      expect(() => backend.quote(request(png),"alice")).toThrow("managed_request_invalid");
      continue;
    }
    expect(backend.catalog()[0]).toMatchObject({context_length:523264,input_modalities:["text","image"]});
    expect(backend.museAdmission?.(request(png), "a".repeat(64))).toBeUndefined();
    const quote = backend.quote(request(png),"alice");
    expect(quote.body).toMatchObject({messages:request(png).messages});
    expect(backend.quote(request(png,"muse","user",2),"alice").maximumMicrounits).toBeGreaterThan(quote.maximumMicrounits);
    for (const bad of [request("https://example.org/a.png"),request("file:///a.png"),request(png+"!"),
      request(png,"qwen4-35b-a3b"),request(png,"muse","system"),request(png,"muse","user",5)]) {
      expect(() => backend.quote(bad,"alice")).toThrow("managed_request_invalid");
    }
  }
});

import { ManagedGateway } from "../src/coordinator/managed-gateway.js";
import { ManagedTextRouter } from "../src/coordinator/managed-text-router.js";
import { VastQueue } from "../src/coordinator/managed-vast-queue.js";

describe("Vast owner admission", () => {
  it("waits before usage and holds for bulk, duplicate and mixed Muse requests", async () => {
    const hold = Promise.withResolvers<void>();
    const sent: string[] = [];
    const backend = vastBackend({ port: 19130, secret: "a".repeat(64) }, { accepted: async () => true },
      async (_url, init) => {
        if (!init.method) return Response.json({ data: [{ id: "muse", context_length: 573440, conversation_cache: true },
          { id: "qwen4-35b-a3b", context_length: 262144 }] });
        sent.push(JSON.parse(init.body!).prompt_cache_key);
        await hold.promise;
        throw new Error("connection lost");
      });
    const reserve = vi.fn(), beginUsage = vi.fn(async () => ({ id: "usage" }));
    const purchases = { assertAdmitting: vi.fn(), find: async () => null, reserve, claim: async () => true, uncertain: vi.fn() };
    const gateway = new ManagedGateway({ transaction: (run: () => unknown) => run() } as never, purchases as never,
      { beginUsage, completeUsage: vi.fn(), failUsage: vi.fn() }, new ManagedTextRouter([backend]), 1000000);
    const controller = new AbortController();
    const run = async (i: number, hint: string, bulk = false, model = "muse") => {
      const body = { ...request, model: "mycellios/managed/vast/" + model, max_tokens: bulk ? 20000 : 10 };
      const { token } = await gateway.quote("alice", body);
      return gateway.execute("alice", null, "request-" + i, body, token, undefined, hint, controller.signal);
    };
    const active = Array.from({ length: 4 }, (_, i) => run(i, String(i).repeat(64), true));
    try {
      await vi.waitFor(() => expect(sent).toHaveLength(4));
      const blocked = [run(4, "4".repeat(64), true), run(5, "0".repeat(64)), run(6, "bad"),
        run(7, "7".repeat(64), false, "qwen4-35b-a3b")];
      active.push(...Array.from({ length: 2 }, (_, i) => run(i + 8, (i + 8).toString(16).repeat(64))));
      await vi.waitFor(() => expect(sent).toHaveLength(6));
      expect(new Set(sent).size).toBe(6);
      const waiting = Promise.all([...blocked, run(12, "c".repeat(64))].map(p => expect(p).rejects.toThrow()));
      await new Promise(resolve => setImmediate(resolve));
      expect(beginUsage).toHaveBeenCalledTimes(6);
      expect(reserve).toHaveBeenCalledTimes(6);
      controller.abort();
      await waiting;
    } finally { controller.abort(); hold.resolve(); }
    await Promise.all(active);
    expect(reserve).toHaveBeenCalledTimes(6);
  });

  it("keeps mixed owner limits in either order and drains all eligible waiters", async () => {
    const queue = new VastQueue();
    const enter = (conversation: string) => queue.enter("a", undefined, undefined, { conversation, short: true });
    const first = await queue.enter("a"), second = await enter("a");
    const started: string[] = [];
    const waiting = ["b", "c", "d"].map(async id => {
      const release = await enter(id);
      started.push(id);
      return release;
    });
    await Promise.resolve();
    expect(started).toEqual([]);
    first();
    const releases = await Promise.all(waiting);
    expect(started).toEqual(["b", "c", "d"]);
    second();
    releases.forEach(release => release());
  });

  it("admits five in FIFO order before reservation and never retries uncertain POSTs", async () => {
    const posts: string[] = [];
    const gates = Array.from({ length: 5 }, () => Promise.withResolvers<void>());
    let consent = true;
    const backend = vastBackend({ port: 19130, secret: "a".repeat(64) }, { accepted: async () => consent },
      async (_url, init) => {
        if (!init.method) return Response.json({ data: [{ id: "muse", context_length: 573440 },
          { id: "qwen4-35b-a3b", context_length: 262144 }] });
        const index = posts.push(JSON.parse(init.body!).messages[0].content) - 1;
        await gates[index]!.promise;
        throw new Error("connection lost");
      });
    const reserved: string[] = [];
    const rows = new Map<string, unknown>();
    const purchases = {
      assertAdmitting: async () => {}, find: async (_: string, key: string) => rows.get(key),
      reserve: async ({ key, digest }: { key: string; digest: string }) => {
        reserved.push(key);
        rows.set(key, { request_digest: digest, state: "submitted", usage_id: key });
      },
      claim: async () => true, uncertain: vi.fn(),
    };
    const db = { transaction: (run: () => unknown) => run() };
    const usage = { beginUsage: async () => ({ id: String(reserved.length) }), completeUsage: vi.fn(), failUsage: vi.fn() };
    const gateway = new ManagedGateway(db as never, purchases as never, usage, new ManagedTextRouter([backend]), 1000000);
    const inputs = await Promise.all(gates.map(async (_, i) => {
      const body = { model: "mycellios/managed/vast/" + (i % 2 ? "qwen4-35b-a3b" : "muse"),
        messages: [{ role: "user", content: String(i) }] };
      const { token } = await gateway.quote("alice", body);
      return (key = "request-" + i, signal?: AbortSignal) => gateway.execute("alice", null, key, body, token, undefined, undefined, signal);
    }));
    const batch = inputs.map(run => run());
    await vi.waitFor(() => expect(posts).toEqual(["0", "1"]));
    expect(reserved).toEqual(["request-0", "request-1"]);
    rows.set("replayed", { ...rows.get("request-0")!, state: "settled", response_json: "{}" });
    await expect(inputs[0]!("replayed")).resolves.toMatchObject({ status: "completed" });
    const controller = new AbortController();
    const cancelled = inputs[0]!("cancelled", controller.signal);
    const revoked = inputs[0]!("revoked-key");
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
    await expect(cancelled).rejects.toThrow();
    for (let i = 0; i < 3; i++) {
      gates[i]!.resolve();
      await vi.waitFor(() => expect(posts[i + 2]).toBe(String(i + 2)));
    }
    consent = false;
    gates[3]!.resolve();
    gates[4]!.resolve();
    await expect(revoked).rejects.toThrow("consent_required");
    expect((await Promise.all(batch)).every(r => r.status === "pending_reconciliation")).toBe(true);
    await expect(inputs[0]!()).resolves.toMatchObject({ status: "pending_reconciliation" });
    expect(posts).toEqual(["0", "1", "2", "3", "4"]);
    expect(reserved).toHaveLength(5);
    expect(purchases.uncertain).toHaveBeenCalledTimes(5);
  });
  it("bounds waiters and cleans up expired tickets independently of other owners", async () => {
    vi.useFakeTimers();
    const queue = new VastQueue();
    const first = await queue.enter("a"), second = await queue.enter("a");
    const waiting = Array.from({ length: 12 }, () => expect(queue.enter("a")).rejects.toThrow("queue_busy"));
    await expect(queue.enter("a")).rejects.toThrow("queue_busy");
    (await queue.enter("b"))();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    await Promise.all(waiting);
    first(); second();
    (await queue.enter("a"))();
    expect(vi.getTimerCount()).toBe(0);
  });
});

import { ApiAccessError } from "../src/coordinator/api-access.js";

describe("Vast shared usage slots", () => {
  const busy = new ApiAccessError("concurrency_limit_exceeded", "occupied", 429, 1);
  const body = { ...request, model: "mycellios/managed/vast/muse", stream: true };
  async function setup() {
    vi.useFakeTimers();
    const authorize = vi.fn(async () => {});
    const quote = { authorize, maximumUsd: "0.01", maximumMicrounits: 10000, expiresAt: Date.now()+60000, body };
    const execute = vi.fn(async (): Promise<never> => { throw busy; });
    const beginUsage = vi.fn(async (_account: string) => ({ id: "usage" })).mockRejectedValueOnce(busy);
    const reserve = vi.fn();
    const find = vi.fn(async (): Promise<unknown> => null);
    let open = false;
    const db = { transaction: async (run: () => Promise<unknown>) => {
      open = true;
      try { return await run(); } finally { open = false; }
    } };
    const gateway = new ManagedGateway(db as never, { find, reserve, assertAdmitting: vi.fn(), claim: async () => true,
      uncertain: vi.fn() } as never, { beginUsage, completeUsage: vi.fn(), failUsage: vi.fn() },
      { provider: "vast", ensureFresh: async () => {}, catalog: () => [], quote: () => quote, execute,
        museAdmission: (_, hint) => typeof hint === "string" ? { conversation: hint, short: true } : undefined }, 100000);
    const { token } = await gateway.quote("alice", body);
    const controller = new AbortController();
    const run = () => gateway.execute("alice", null, "test-key", body, token, undefined, undefined, controller.signal);
    return { gateway, run, beginUsage, reserve, execute, authorize, quote, find, controller, open: () => open };
  }
  it("lets another owner reserve while four identified chats wait for API usage", async () => {
    const f = await setup();
    const hold = Promise.withResolvers<void>();
    let attempts = 0;
    f.beginUsage.mockReset().mockImplementation(async account => {
      if (account === "alice" && ++attempts > 2) throw busy;
      return { id: account + attempts };
    });
    f.execute.mockImplementation(async () => { await hold.promise; throw busy; });
    const run = async (owner: string, i: number) => {
      const { token } = await f.gateway.quote(owner, body);
      return f.gateway.execute(owner, null, "request-" + i, body, token, undefined,
        String(i).repeat(64), f.controller.signal);
    };
    const jobs = Array.from({ length: 6 }, (_, i) => run("alice", i));
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(attempts).toBe(6);
      expect(f.reserve).toHaveBeenCalledTimes(2);
      jobs.push(run("bob", 0));
      await vi.advanceTimersByTimeAsync(0);
      expect(f.reserve).toHaveBeenLastCalledWith(expect.objectContaining({ accountId: "bob" }));
      expect(f.execute).toHaveBeenCalledTimes(3);
    } finally {
      f.controller.abort();
      hold.resolve();
      await Promise.allSettled(jobs);
    }
  });
  it("waits outside the transaction and never retries a POST even with the same error", async () => {
    const f = await setup();
    const result = f.run().catch(error => error);
    await vi.advanceTimersByTimeAsync(100);
    expect(f.open()).toBe(false);
    expect(f.reserve).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toMatchObject({ status: "pending_reconciliation" });
    expect(f.beginUsage).toHaveBeenCalledTimes(2);
    expect(f.reserve).toHaveBeenCalledTimes(1);
    expect(f.execute).toHaveBeenCalledTimes(1);
  });
  it.each(["consent", "price", "cancel", "duplicate"])("rechecks %s before reservation", async kind => {
    const f = await setup();
    const result = f.run().catch(error => error);
    await vi.advanceTimersByTimeAsync(100);
    if (kind === "consent") f.authorize.mockRejectedValueOnce(new Error("revoked"));
    if (kind === "price") f.quote.maximumMicrounits++;
    if (kind === "cancel") f.controller.abort();
    if (kind === "duplicate") f.find.mockResolvedValue({ request_digest: "different" });
    await vi.advanceTimersByTimeAsync(1000);
    expect((await result).message).toMatch({ consent: /revoked/, price: /price_changed/, cancel: /abort/i, duplicate: /idempotency/ }[kind]!);
    expect(f.beginUsage).toHaveBeenCalledTimes(1);
    expect(f.reserve).not.toHaveBeenCalled();
  });
  it("keeps one deadline even when concurrency stays occupied", async () => {
    const f = await setup();
    f.beginUsage.mockRejectedValue(busy);
    const result = f.run().catch(error => error);
    await vi.advanceTimersByTimeAsync(100);
    vi.setSystemTime(Date.now() + 20 * 60_000 - 1100);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await result).message).toBe("managed_vast_queue_busy");
    expect(f.beginUsage).toHaveBeenCalledTimes(2);
    expect(f.reserve).not.toHaveBeenCalled();
  });
  it("does not retry another admission error or an error from reservation", async () => {
    const f = await setup();
    const rate = new ApiAccessError("rate_limit_exceeded", "rate", 429);
    f.beginUsage.mockReset().mockRejectedValueOnce(rate).mockResolvedValue({ id: "usage" });
    await expect(f.run()).rejects.toBe(rate);
    f.reserve.mockRejectedValueOnce(busy);
    await expect(f.run()).rejects.toBe(busy);
    expect(f.beginUsage).toHaveBeenCalledTimes(2);
    expect(f.reserve).toHaveBeenCalledTimes(1);
    expect(f.execute).not.toHaveBeenCalled();
  });
  it("replays indexed calls and distinguishes released from pending", async () => {
    const app = Fastify();
    const replayFor = vi.fn().mockResolvedValueOnce({ status: "completed", response: {
      choices: [{ index: 0, message: { tool_calls: [{ id: "first" }, { id: "second" }] } }] } })
      .mockResolvedValueOnce({ status: "released" }).mockResolvedValueOnce({ status: "pending_reconciliation" });
    app.post("/", (req, reply) => handleManagedChat(req, reply, { replayFor } as never, { userId: "alice", apiKeyId: null }));
    const replay = async () => (await app.inject({ method: "POST", url: "/", payload: body,
      headers: { "idempotency-key": "test-key", "x-mycellios-funding": "contribution-credits" } })).body;
    try {
      expect(await replay()).toContain('"id":"second","index":1');
      expect(await replay()).toContain("managed_released");
      expect(await replay()).toContain("managed_pending_reconciliation");
    } finally { await app.close(); }
  });
});

describe("Vast catalogue discovery", () => {
  const body = { ...request, model: "mycellios/managed/vast/muse" };
  const ready = () => Response.json({ data: [{ id: "muse", context_length: 573440 }] });
  function setup(read: () => Promise<Response>) {
    const post = vi.fn(async () => { throw new TypeError("connection lost"); });
    const backend = vastBackend({ port: 19130, secret: "a".repeat(64) }, { accepted: async () => true },
      async (_, init) => init.method ? post() : read());
    const router = new ManagedTextRouter([backend]);
    const reserve = vi.fn();
    const gateway = new ManagedGateway({} as never, { find: vi.fn(), assertAdmitting: vi.fn(), reserve } as never,
      {} as never, router, 100000);
    return { gateway, router, post, reserve };
  }

  it("shares increasing retries across quotes, then never retries an uncertain POST", async () => {
    vi.useFakeTimers();
    const read = vi.fn(async () => ready()).mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(new Response(null, { status: 429 }));
    const { router, gateway, post } = setup(read);
    const quotes = Promise.all(Array.from({ length: 6 }, () => gateway.quote("alice", body)));
    await vi.advanceTimersByTimeAsync(249);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(750);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await quotes).toHaveLength(6);
    expect(read).toHaveBeenCalledTimes(3);
    await expect(router.execute(router.quoteForAccount(body, "alice"))).rejects.toThrow("connection lost");
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("rechecks a cached empty list only for configured Vast models", async () => {
    vi.useFakeTimers();
    const read = vi.fn(async () => Response.json({ data: [] }));
    const { gateway, router } = setup(read);
    await router.ensureFresh();
    await expect(gateway.quote("alice", request)).rejects.toThrow("managed_model_unavailable");
    await expect(gateway.quote("alice", { ...body, model: body.model+"x" })).rejects.toThrow("managed_model_unavailable");
    expect(read).toHaveBeenCalledTimes(1);
    const absent = expect(gateway.quote("alice", body)).rejects.toThrow("managed_model_unavailable");
    await vi.advanceTimersByTimeAsync(1000);
    await absent;
    expect(read).toHaveBeenCalledTimes(4);
    read.mockResolvedValueOnce(Response.json({ data: [] })).mockResolvedValueOnce(ready());
    const quote = gateway.quote("alice", body);
    await vi.advanceTimersByTimeAsync(250);
    await expect(quote).resolves.toHaveProperty("token");
  });

  it("returns HTTP 400 only at initial quote after bounded transient failures", async () => {
    const read = vi.fn(async () => new Response(null, { status: 503 }))
      .mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"))
      .mockResolvedValueOnce(new Response(null, { status: 408 }));
    const { gateway, reserve, post } = setup(read);
    const app = Fastify();
    app.post("/", (req, reply) => handleManagedChat(req, reply, gateway, { userId: "alice", apiKeyId: null }));
    try {
      const response = await app.inject({ method: "POST", url: "/", payload: { ...body, stream: true },
        headers: { "idempotency-key": "test-key", "x-mycellios-funding": "contribution-credits" } });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe("managed_vast_catalog_unavailable");
      expect(read).toHaveBeenCalledTimes(3);
      expect(reserve).not.toHaveBeenCalled();
      expect(post).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it("keeps the last list visible during background refresh without allowing a stale quote", async () => {
    vi.useFakeTimers();
    const refresh = Promise.withResolvers<Response>();
    const read = vi.fn(() => refresh.promise).mockResolvedValueOnce(ready());
    const { gateway, router } = setup(read);
    await gateway.quote("alice", body);
    await vi.advanceTimersByTimeAsync(5001);
    expect(await gateway.catalog()).toMatchObject([{ id: body.model }]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(() => router.quoteForAccount(body, "alice")).toThrow("managed_model_unavailable");
    refresh.resolve(ready());
    await vi.advanceTimersByTimeAsync(0);
    expect(router.quoteForAccount(body, "alice").publicModel).toBe(body.model);
  });

  it("expires stale offers and keeps dispatch and invalid requests outside the retry signal", async () => {
    vi.useFakeTimers();
    const read = vi.fn(async () => new Response(null, { status: 502 })).mockResolvedValueOnce(ready());
    const { gateway, router, post } = setup(read);
    const { token } = await gateway.quote("alice", body);
    await vi.advanceTimersByTimeAsync(5001);
    const dispatch = expect(gateway.execute("alice", null, "test-key", body, token)).rejects.toThrow("managed_model_unavailable");
    await vi.advanceTimersByTimeAsync(1000);
    await dispatch;
    expect(router.catalog()).toEqual([]);
    const invalid = expect(gateway.quote("alice", { ...body, store: true })).rejects.toThrow("managed_model_unavailable");
    await vi.advanceTimersByTimeAsync(1000);
    await invalid;
    expect(post).not.toHaveBeenCalled();
  });

  it("does not retry rejected credentials or invalid catalogue data", async () => {
    const read = vi.fn(async () => Response.json({ data: [{}] }))
      .mockResolvedValueOnce(new Response(null, { status: 403 })).mockResolvedValueOnce(new Response("{"));
    const { gateway } = setup(read);
    for (let i = 0; i < 3; i++) await expect(gateway.quote("alice", body)).rejects.toThrow("managed_model_unavailable");
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe("queued direct responses", () => {
  it.each([true, false])("keeps a 130-second wait alive and sends one result (success=%s)", async success => {
    const app = Fastify();
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const execute = vi.fn(async () => {
      entered.resolve();
      await finish.promise;
      if (!success) throw new Error("managed_free_tier_exhausted");
      return { status: "completed", response: { ok: true } };
    });
    mountManagedProviderRoutes(app, { account: () => ({ userId: "alice", apiKeyId: null }),
      gateway: { execute } as unknown as TextGateway });
    await app.ready();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const response = app.inject({ method: "POST", url: "/v1/managed/execute",
        headers: { accept: "application/json; keepalive=1", "idempotency-key": "queued-one" },
        payload: { request: { model: DIRECT_WHISPER, messages: [] }, quoteToken: "quote" } }).then(r => r);
      await entered.promise;
      await vi.advanceTimersByTimeAsync(130000);
      finish.resolve();
      const result = await response;
      expect(result.body.startsWith("\n".repeat(13))).toBe(true);
      expect(result.json()).toMatchObject(success ? { status: "completed", response: { ok: true } }
        : { statusCode: 429, error: { code: "managed_free_tier_exhausted" } });
      expect(execute).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      finish.resolve();
      vi.useRealTimers();
      await app.close();
    }
  });
});
