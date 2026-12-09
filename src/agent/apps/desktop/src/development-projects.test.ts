import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DevelopmentProjects } from "./development-projects.js";

let root: string, manager: DevelopmentProjects;
const scope = "test-account/test-space";
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "mc-task-manager-"));
});
afterEach(async () => {
  await manager?.dispose();
  if (
    path.dirname(root) !== path.resolve(tmpdir()) ||
    !path.basename(root).startsWith("mc-task-manager-")
  )
    throw new Error("Unsafe cleanup");
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
});
async function tasks(agent: any) {
  manager = new DevelopmentProjects(
    path.join(root, "private"),
    path.join(root, "projects"),
    agent,
    async () => undefined,
  );
  await manager.state(scope);
  const state = await manager.createProject(scope, { name: "Example" });
  await manager.createTask(scope, {
    projectId: state.projects[0].id,
    title: "One",
    agentId: state.agents[0].id,
  });
  return manager.createTask(scope, {
    projectId: state.projects[0].id,
    title: "Two",
    agentId: state.agents[0].id,
  });
}
it("keeps task conversations separate and resumes persisted code without replaying a turn", async () => {
  const agent = vi.fn(() => ({ complete: Promise.resolve(), stop: vi.fn() }));
  const initial = await tasks(agent);
  await manager.send(scope, { taskId: initial.tasks[0].id, text: "Implement one" }, async () => {});
  await vi.waitFor(async () =>
    expect((await manager.state(scope)).tasks[0].run.status).toBe("completed"),
  );
  const state = await manager.state(scope);
  expect(state.tasks[0].messages[0].text).toBe("Implement one");
  expect(state.tasks[1].messages).toEqual([]);
  await manager.dispose();
  manager = new DevelopmentProjects(
    path.join(root, "private"),
    path.join(root, "projects"),
    agent,
    async () => undefined,
  );
  const reopened = await manager.state(scope);
  expect(reopened.tasks[0].workspace?.root).toBe(state.tasks[0].workspace?.root);
  expect(agent).toHaveBeenCalledOnce();
});
it("does not launch a task stopped during workspace preparation", async () => {
  const agent = vi.fn();
  const initial = await tasks(agent);
  let entered!: () => void, resume!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const pending = manager.send(
    scope,
    { taskId: initial.tasks[0].id, text: "Implement" },
    async () => {
      entered();
      await blocked;
    },
  );
  const rejected = expect(pending).rejects.toThrow("stopped");
  await ready;
  await manager.stop(scope, initial.tasks[0].id);
  resume();
  await rejected;
  expect(agent).not.toHaveBeenCalled();
});
it("branches the source task's current files into a separate worktree and reviews back to that source", async () => {
  const initial=await tasks(vi.fn(()=>({complete:Promise.resolve(),stop:vi.fn()})));
  const sourceId=initial.tasks[0]!.id;
  await manager.send(scope,{taskId:sourceId,text:"Prepare"},async()=>{});
  await vi.waitFor(async()=>expect((await manager.state(scope)).tasks[0]!.run.status).toBe("completed"));
  const source=(await manager.state(scope)).tasks[0]!;
  await writeFile(path.join(source.workspace!.cwd,"pending.txt"),"source's unintegrated edit");
  const next=await manager.createTask(scope,{projectId:source.projectId,agentId:source.agentId,title:"Branch",sourceTaskId:sourceId});
  const branch=next.tasks.at(-1)!;
  expect(branch.workspace!.root).not.toBe(source.workspace!.root);
  expect(await readFile(path.join(branch.workspace!.cwd,"pending.txt"),"utf8")).toBe("source's unintegrated edit");
  await writeFile(path.join(branch.workspace!.cwd,"pending.txt"),"branch edit");
  expect(await readFile(path.join(source.workspace!.cwd,"pending.txt"),"utf8")).toBe("source's unintegrated edit");
  const review=await manager.review(scope,branch.id);expect(review.conflicts).toEqual([]);
  await manager.integrate(scope,branch.id,review.fingerprint);
  expect(await readFile(path.join(source.workspace!.cwd,"pending.txt"),"utf8")).toBe("branch edit");
});
it("returns an actionable setup state for Play without posting into another conversation", async () => {
  const initial = await tasks(vi.fn());
  const result = await manager.services(
    scope,
    { taskId: initial.tasks[0].id, action: "play" },
    async () => {},
  );
  expect(result.phase).toBe("idle");
  expect(result.error).toContain("run.json");
  expect((await manager.state(scope)).tasks.every((task) => task.messages.length === 0)).toBe(true);
});
it("stores background preparation as activity, never as a user prompt, and reports missing configuration", async () => {
  const agent = vi.fn((options: any) => {
    options.onEvent({ type: "text", text: "A local prerequisite is missing." });
    return { complete: Promise.resolve(), stop: vi.fn() };
  });
  const initial = await tasks(agent);
  await manager.prepare(scope, initial.tasks[0].id, async () => {});
  await vi.waitFor(async () =>
    expect((await manager.state(scope)).tasks[0].run.status).toBe("failed"),
  );
  const task = (await manager.state(scope)).tasks[0];
  expect(task.messages.every((message) => message.role === "activity")).toBe(true);
  expect(task.messages.some((message) => message.text.includes("Schema:"))).toBe(false);
  expect(task.status).toBe("todo");
  expect(task.run.background).toBe(true);
  expect(task.run.error).toContain("without a valid");
});

it("assigns an existing Mico and retains task-specific conversations without creating a developer",async()=>{
 const mico={id:"existing-mico",name:"Developer",modelProvider:"existing",modelId:"selected-model"};
 const execute=vi.fn(()=>({complete:Promise.resolve(),stop:vi.fn()}));
 manager=new DevelopmentProjects(path.join(root,"private"),path.join(root,"projects"),vi.fn(()=>{throw new Error("Must not launch a separate engine")}),async()=>{throw new Error("Must not choose a local model")},{list:async()=>[mico],get:async()=>mico,execute});
 let state=await manager.createProject(scope,{name:"Project",micoId:mico.id});expect(state.agents).toEqual([]);
 state=await manager.createTask(scope,{projectId:state.projects[0].id,title:"Task",agentId:mico.id});
 await manager.send(scope,{taskId:state.tasks[0].id,text:"Change the UI"},async()=>{});
 expect(execute).toHaveBeenCalledWith(expect.objectContaining({scope,task:expect.objectContaining({micoId:mico.id}),project:expect.objectContaining({micoId:mico.id}),text:"Change the UI"}));
});
