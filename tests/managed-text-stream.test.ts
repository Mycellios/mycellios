import {describe,expect,it} from "vitest";
import {readManagedTextStream} from "../src/coordinator/managed-text-stream.js";

const prelude={id:"gateway-envelope",choices:[{index:0,delta:{role:"assistant",content:"",reasoning_content:null,tool_calls:null},finish_reason:null}]};
const payload={id:"vendor-answer",choices:[{index:0,delta:{content:"Hello"},finish_reason:null}]};
const finished={id:"vendor-answer",choices:[{index:0,delta:{},finish_reason:"stop"}]};
const usage={id:"gateway-envelope",choices:[],usage:{prompt_tokens:3,completion_tokens:2,total_tokens:5}};
const response=(rows:unknown[],terminal=true)=>new Response(rows.map(r=>"data: "+JSON.stringify(r)+"\n\n").join("")+(terminal?"data: [DONE]\n\n":""));
const read=(rows:unknown[],legacy=true,terminal=true)=>readManagedTextStream(response(rows,terminal),AbortSignal.timeout(2000),JSON.parse,"public-model",undefined,legacy);

describe("AntSeed paired SSE envelope compatibility (no upstream calls)",()=>{
 it("retains one vendor identity and complete usage under a distinct paired envelope",async()=>{
  const chunks:Record<string,unknown>[]=[];
  const r=await readManagedTextStream(response([prelude,payload,finished,usage]),AbortSignal.timeout(2000),JSON.parse,"public-model",v=>chunks.push(v),true);
  expect(r.id).toBe("vendor-answer");expect(r.choices[0]?.message.content).toBe("Hello");expect(r.usage).toEqual(usage.usage);
  expect(chunks.every(c=>c.id==="vendor-answer")).toBe(true);
 });
 it("keeps other providers strict",async()=>{await expect(read([prelude,payload,finished,usage],false)).rejects.toThrow("identity_changed");});
 it("rejects a different identity in payload chunks",async()=>{await expect(read([prelude,payload,{...finished,id:"another-answer"},usage])).rejects.toThrow("identity_changed");});
 it("rejects an unpaired usage identity",async()=>{await expect(read([prelude,payload,finished,{...usage,id:"another-envelope"}])).rejects.toThrow("identity_changed");});
 it("never discards nonempty content in a purported prelude",async()=>{await expect(read([{...prelude,choices:[{...prelude.choices[0],delta:{role:"assistant",content:"Other answer"}}]},payload,finished,usage])).rejects.toThrow("identity_changed");});
 it("requires the terminal marker and complete usage",async()=>{
  await expect(read([prelude,payload,finished,usage],true,false)).rejects.toThrow("incomplete");
  await expect(read([prelude,payload,finished])).rejects.toThrow("incomplete");
 });
});

describe("Muse tool fragments", () => {
  const muse = "mycellios/managed/vast/muse";
  const fragment = (...calls: unknown[]) => ({ id: "", choices: [{ delta: { tool_calls: calls } }] });
  const start = { id: "call-1", index: 0, function: { name: "lookup", arguments: "" } };
  const run = (frames: unknown[], model = muse, chunks: unknown[] = []) =>
    readManagedTextStream(response([payload, ...frames, finished, { ...usage, id: "" }]),
      AbortSignal.timeout(2000), JSON.parse, model, c => chunks.push(c));
  it("emits and stores the same single-call arguments without erasing ids", async () => {
    const chunks: unknown[] = [];
    const result = await run([fragment(start), fragment({ id: "", function: { arguments: { q: 1 } } })], muse, chunks);
    expect(chunks[2]).toEqual(expect.objectContaining({ id: payload.id, choices: [
      { index: 0, finish_reason: null, delta: { tool_calls: [{ index: 0, function: { arguments: '{"q":1}' } }] } },
    ] }));
    expect(result.choices[0]?.message.tool_calls).toMatchObject([{ id: "call-1", function: { name: "lookup", arguments: '{"q":1}' } }]);
    await expect(run([fragment(start)], "mycellios/managed/vast/qwen4-35b-a3b")).rejects.toThrow();
  });
  it("ignores null continuation fields without losing the tool identity", async () => {
    const result = await run([fragment(start), fragment({ id: null, function: { arguments: null } }),
      fragment({ function: { arguments: "{}" } })]);
    expect(result.choices[0]?.message.tool_calls).toMatchObject([{ id: "call-1", function: { name: "lookup", arguments: "{}" } }]);
  });
  it("rejects a new anonymous name instead of concatenating tool names", async () => {
    await expect(run([fragment(start), fragment({ function: { name: "search" } })])).rejects.toThrow("tool_invalid");
  });
  it("refuses ambiguous continuation, conflicting ids, mixed arguments and missing receipts", async () => {
    const object = fragment({ function: { arguments: {} } });
    const text = fragment({ function: { arguments: "{" } });
    for (const frames of [
      [fragment(start, { ...start, index: 1, id: "other" }), text],
      [fragment(start), fragment({ index: 0, id: "other" })],
      [fragment(start), text, object], [fragment(start), object, text],
    ]) await expect(run(frames)).rejects.toThrow("tool_invalid");
    await expect(readManagedTextStream(response([payload, finished]), AbortSignal.timeout(2000), JSON.parse, muse))
      .rejects.toThrow("incomplete");
  });
});
