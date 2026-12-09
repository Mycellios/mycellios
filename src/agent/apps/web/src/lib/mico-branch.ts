import type { DevelopmentProjectsBridge } from "../../../../packages/contracts/src/development-projects";
import { createSpaceRpc, selectedSpaceId } from "./rpc";
import { micoProjects, taskTabsKey } from "./mico-task-tabs";

/** Remember the destination before the RPC, so an uncertain response never forks twice. */
export async function createMicoBranch(input: {
  bridge: DevelopmentProjectsBridge;
  owner: string;
  botId: string;
  botName: string;
  messageId: string;
  taskThreadId?: string;
  sourceTaskId?: string;
  title: string;
}) {
  const space = selectedSpaceId();
  const rpc = createSpaceRpc(space);
  await rpc.development.capabilities();
  const key = `${taskTabsKey(input.owner, space, input.botId)}:branch:${input.messageId}`;
  let state = await input.bridge.state();
  const saved = localStorage.getItem(key);
  let task = saved
    ? state.tasks.find((task) => task.id === saved && task.micoId === input.botId)
    : undefined;
  if (!task) {
    let project = state.projects.find(
      (p) =>
        p.id === state.tasks.find((t) => t.id === input.sourceTaskId)?.projectId &&
        p.micoId === input.botId,
    );
    project ??= micoProjects(state, input.botId)[0];
    if (!project) {
      state = await input.bridge.createProject({ name: input.botName, micoId: input.botId });
      project = micoProjects(state, input.botId).at(-1);
    }
    if (!project) throw new Error("Could not prepare the local project.");
    const previous = new Set(state.tasks.map((task) => task.id));
    state = await input.bridge.createTask({
      projectId: project.id,
      agentId: "",
      title: input.title,
      ...(input.sourceTaskId ? { sourceTaskId: input.sourceTaskId } : {}),
    });
    const candidate = state.tasks.at(-1);
    task =
      candidate && !previous.has(candidate.id) && candidate.micoId === input.botId
        ? candidate
        : undefined;
    if (!task) throw new Error("Could not create the branch.");
    // Storage failure refuses the RPC, retaining a recoverable empty local task.
    localStorage.setItem(key, task.id);
  }
  await rpc.development.branch({
    botId: input.botId,
    ...(input.taskThreadId ? { taskThreadId: input.taskThreadId } : {}),
    messageId: input.messageId,
    projectKey: task.projectId,
    taskKey: task.id,
    title: task.title,
  });
  if (task.archived) await input.bridge.updateTask({ id: task.id, archived: false });
  return { state: await input.bridge.state(), taskId: task.id };
}
