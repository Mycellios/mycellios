import { expect, it } from "vitest";
import { observedTools, observeToolEvent } from "./tool-observations.js";
import { projectMessages } from "./events.js";
const at = "2026-11-03T09:00:00Z";
const called = {type:"agent.tool.called",createdAt:at,payload:{executionId:"one",name:"shell"}};
it("retains bounded execution observations, command details and explicit completion errors", () => {
  let blocks=observeToolEvent([],called);
  blocks=observeToolEvent(blocks,{type:"thread.progress",createdAt:at,payload:{activity:true,text:"Running: npm test"}});
  blocks=observeToolEvent(blocks,{type:"agent.tool.completed",createdAt:at,payload:{executionId:"one",name:"shell",outcome:"error",durationMs:1200,error:"Tests failed"}});
  expect(observedTools(blocks)).toEqual([{id:"one",name:"shell",outcome:"error",durationMs:1200,error:"Tests failed",detail:"Running: npm test",updatedAt:at}]);
  expect(observedTools(observeToolEvent(blocks,called))[0].outcome).toBe("error");
  for(let index=0;index<30;index++)blocks=observeToolEvent(blocks,{...called,payload:{executionId:String(index),name:"shell"}});
  expect(observedTools(blocks)).toHaveLength(16);
});
it("does not interpret arbitrary result bodies, absent identities or unknown outcomes", () => {
  expect(observeToolEvent([],{...called,payload:{name:"shell"}})).toEqual([]);
  expect(observeToolEvent([],{...called,type:"agent.tool.completed",payload:{executionId:"one",name:"shell",outcome:"unknown",result:{token:"private"}}})).toEqual([]);
});
it("projects called/completed audits into the matching live run and keeps legacy steps", () => {
  const events=[called,{...called,type:"agent.tool.completed",payload:{...called.payload,outcome:"succeeded",durationMs:0}}].map((event,index)=>({...event,id:`e${index}`,seq:index+1,runId:"run",botId:"bot",threadId:"thread"}));
  const projected=projectMessages(events);
  expect(projected[0].runId).toBe("run");
  expect(observedTools(projected[0].blocks)[0]).toMatchObject({outcome:"succeeded",durationMs:0});
});
