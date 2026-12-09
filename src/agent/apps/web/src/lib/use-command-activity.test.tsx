// @vitest-environment jsdom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {afterEach, expect, it, vi} from "vitest";
import type {ToolObservation} from "@rakazo/core";
const mocks = vi.hoisted(() => ({commands:vi.fn(), space:"space"}));
vi.mock("./rpc", () => ({selectedSpaceId: () => mocks.space, createSpaceRpc: () => ({computer:{commands:mocks.commands}})}));
import {useCommandActivity} from "./use-command-activity";
let root: ReturnType<typeof createRoot>, node: HTMLDivElement;
let observed: ToolObservation[];
const tool:ToolObservation={id:"current",name:"shell",outcome:"succeeded",durationMs:2000};
const command=(executionId="current")=>({executionId,kind:"shell",command:"git status",cwd:"C:/project",status:"done",exitCode:0,output:"working tree clean",createdAt:"2026-11-03T09:00:00Z"});
function Probe({runId="run"}:{runId?:string}) { observed=useCommandActivity(runId,"bot",[tool]);return null; }
function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);vi.useFakeTimers();mocks.space="space";
  Object.defineProperty(document,"hidden",{configurable:true,value:false});
  node=document.createElement("div");document.body.append(node);root=createRoot(node);
}
afterEach(()=>{act(()=>root?.unmount());node?.remove();vi.useRealTimers();mocks.commands.mockReset();});
it("hydrates real output only for exact current-run tool IDs without fabricating duration",async()=>{
  setup();mocks.commands.mockResolvedValue([command("another-chat"),command()]);
  await act(async()=>root.render(<Probe/>));
  expect(observed).toHaveLength(1);expect(observed[0]).toMatchObject({output:"working tree clean",commandStatus:"done"});
  expect(observed[0]!.commandStartedAt).toBeUndefined();
});
it("does not overlap requests and drops responses after a Space change",async()=>{
  setup();let resolve!:(rows:unknown[])=>void;
  mocks.commands.mockImplementation(()=>new Promise(r=>{resolve=r;}));
  await act(async()=>root.render(<Probe/>));
  await act(async()=>vi.advanceTimersByTimeAsync(15000));expect(mocks.commands).toHaveBeenCalledTimes(1);
  mocks.space="other";await act(async()=>resolve([command()]));
  expect(observed[0]!.output).toBeUndefined();
});
it("drops a late history response after switching runs",async()=>{
  setup();let resolve!:(rows:unknown[])=>void;
  mocks.commands.mockImplementationOnce(()=>new Promise(r=>{resolve=r;})).mockResolvedValue([]);
  await act(async()=>root.render(<Probe/>));
  await act(async()=>root.render(<Probe runId="next"/>));
  await act(async()=>resolve([command()]));expect(observed[0]!.output).toBeUndefined();
});
