import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DevelopmentSnapshot } from "../../../packages/contracts/src/development-projects.js";

export const developmentId = (value: unknown): string => {
  if (typeof value !== "string" || !/^[a-f0-9-]{36}$/.test(value))
    throw new Error("Invalid development record");
  return value;
};
export const developmentMicoId = (value: unknown): string => {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,256}$/.test(value))
    throw new Error("Invalid Mico identifier");
  return value;
};
export const developmentText = (value: unknown, max: number, fallback = ""): string => {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || value.length > max || value.includes("\0"))
    throw new Error("Invalid development text");
  return value.trim();
};
export const emptyDevelopmentSnapshot = (): DevelopmentSnapshot => ({
  version: 1,
  revision: 0,
  agents: [],
  projects: [],
  tasks: [],
});

/** One bounded, atomic account/Space record; never overwrite an unreadable store. */
export class DevelopmentStore {
  private queues = new Map<string, Promise<unknown>>();
  constructor(readonly root: string) {}
  directory(scope: string) {
    if (!scope || scope.length > 8192) throw new Error("Invalid development account");
    return path.join(this.root, createHash("sha256").update(scope).digest("hex"));
  }
  async read(scope: string): Promise<DevelopmentSnapshot> {
    const file = path.join(this.directory(scope), "workspace.json");
    try {
      if ((await stat(file)).size > 16 * 1024 * 1024)
        throw new Error("Development storage is too large");
      const raw = await readFile(file, "utf8");
      if (Buffer.byteLength(raw) > 16 * 1024 * 1024)
        throw new Error("Development storage is too large");
      const data = JSON.parse(raw) as DevelopmentSnapshot;
      if (
        data.version !== 1 ||
        !Number.isSafeInteger(data.revision) ||
        !Array.isArray(data.projects) ||
        !Array.isArray(data.tasks) ||
        !Array.isArray(data.agents)
      )
        throw new Error("Invalid development storage; keep the file for recovery");
      if (data.projects.length > 200 || data.tasks.length > 1000 || data.agents.length > 100)
        throw new Error("Development storage limit reached");
      for (const project of data.projects) {
        developmentId(project.id);
        if (project.micoId) developmentMicoId(project.micoId);
        developmentText(project.name, 120);
        developmentText(project.instructions, 16000);
        if (
          !Array.isArray(project.agentIds) ||
          project.agentIds.length > 100 ||
          typeof project.archived !== "boolean"
        )
          throw new Error("Invalid stored project");
        project.agentIds.forEach(developmentId);
        if (!path.isAbsolute(project.path)) throw new Error("Invalid stored project directory");
      }
      for (const agent of data.agents) {
        developmentId(agent.id);
        developmentText(agent.name, 120);
        developmentText(agent.instructions, 16000);
        if (!["codex", "claude"].includes(agent.engine))
          throw new Error("Invalid stored development engine");
      }
      for (const task of data.tasks) {
        developmentId(task.id);
        if (task.micoId) developmentMicoId(task.micoId);
        if (task.threadId) developmentMicoId(task.threadId);
          if (task.forkedFromTaskId) developmentId(task.forkedFromTaskId);
        developmentId(task.projectId);
        developmentId(task.agentId);
        developmentText(task.title, 240);
        developmentText(task.notes, 16000);
        if (
          !Array.isArray(task.messages) ||
          task.messages.length > 500 ||
          typeof task.archived !== "boolean" ||
          !["todo", "doing", "review", "done"].includes(task.status) ||
          !["idle", "running", "completed", "failed", "stopped"].includes(task.run?.status)
        )
          throw new Error("Invalid stored task; retain it for recovery");
        for (const message of task.messages) {
          developmentId(message.id);
          developmentText(message.text, 128000);
          if (!["user", "assistant", "activity"].includes(message.role))
            throw new Error("Invalid stored task message");
        }
      }
      return data;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyDevelopmentSnapshot();
      throw error;
    }
  }
  async mutate(scope: string, change: (data: DevelopmentSnapshot) => void | Promise<void>) {
    const previous = this.queues.get(scope) ?? Promise.resolve();
    const pending = previous
      .catch(() => {})
      .then(async () => {
        const directory = this.directory(scope);
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const data = await this.read(scope);
        await change(data);
        data.revision += 1;
        const body = JSON.stringify(data);
        if (Buffer.byteLength(body) > 16 * 1024 * 1024)
          throw new Error(
            "Development storage is full; archive or export old work before continuing",
          );
        const temporary = path.join(directory, `workspace-${randomUUID()}.tmp`);
        await writeFile(temporary, body, { flag: "wx", mode: 0o600 });
        await rename(temporary, path.join(directory, "workspace.json"));
        return data;
      });
    this.queues.set(scope, pending);
    try {
      return await pending;
    } finally {
      if (this.queues.get(scope) === pending) this.queues.delete(scope);
    }
  }
  async settled() {
    await Promise.allSettled(this.queues.values());
  }
}
