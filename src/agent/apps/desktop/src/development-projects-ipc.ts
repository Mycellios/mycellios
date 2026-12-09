import path from "node:path";
import { app, dialog, type IpcMainInvokeEvent, ipcMain, shell } from "electron";
import type { runDevelopmentAgent } from "./development-executor.js";
import type { DevelopmentMicos } from "./development-micos.js";
import type { defaultDevelopmentModel } from "./development-model.js";
import { DevelopmentProjects } from "./development-projects.js";
import { developmentId } from "./development-store.js";

type Context = { scope: string; canExecute: boolean };
/** Native-only project files. A preview iframe never receives this bridge. */
export function installDevelopmentProjects(options: {
  storage: string;
  context(event: IpcMainInvokeEvent): Promise<Context>;
  agent?: typeof runDevelopmentAgent;
  discoverModel?: typeof defaultDevelopmentModel;
  micos?: DevelopmentMicos;
}) {
  const projects = new DevelopmentProjects(
    options.storage,
    path.join(app.getPath("documents"), "Mycellios", "Projects"),
    options.agent,
    options.discoverModel,
    options.micos,
  );
  const leases = new Map<string, () => Promise<void>>();
  async function context(event: IpcMainInvokeEvent, execute: boolean) {
    const current = await options.context(event);
    if (execute && !current.canExecute)
      throw new Error("Enable local computer access in Mycellios before working on project files.");
    const validate = async () => {
      const next = await options.context(event);
      if (next.scope !== current.scope || !next.canExecute)
        throw new Error(
          "The local account, Space or computer permission changed. Reconnect before continuing.",
        );
    };
    if (execute) leases.set(current.scope, validate);
    return { ...current, validate };
  }
  const object = (value: unknown): Record<string, unknown> => {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      JSON.stringify(value).length > 40000
    )
      throw new Error("Invalid development request");
    return value as Record<string, unknown>;
  };
  ipcMain.handle("desktop.projects.state", async (event) =>
    projects.state((await context(event, false)).scope),
  );
  ipcMain.handle("desktop.projects.micos", async (event) =>
    projects.micos((await context(event, false)).scope),
  );
  ipcMain.handle("desktop.projects.engines", async (event) => {
    await context(event, false);
    return projects.engines();
  });
  ipcMain.handle("desktop.projects.chooseDirectory", async (event) => {
    await context(event, true);
    const result = await dialog.showOpenDialog({
      title: "Open a development project",
      properties: ["openDirectory"],
    });
    await context(event, true);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  for (const method of [
    "createProject",
    "updateProject",
    "saveAgent",
    "createTask",
    "updateTask",
  ] as const) {
    ipcMain.handle(`desktop.projects.${method}`, async (event, value: unknown) => {
      const owner = await context(event, method === "createProject");
      return projects[method](owner.scope, object(value) as never);
    });
  }
  ipcMain.handle("desktop.projects.send", async (event, value: unknown) => {
    const owner = await context(event, true);
    const input = object(value);
    for (const field of ["clientNonce", "replyToMessageId", "replyQuote"] as const) {
      if (
        input[field] !== undefined &&
        (typeof input[field] !== "string" ||
          (input[field] as string).length > (field === "replyQuote" ? 16000 : 256))
      )
        throw new Error("Invalid task message metadata");
    }
    if (
      input.artifactIds !== undefined &&
      (!Array.isArray(input.artifactIds) ||
        input.artifactIds.length > 10 ||
        input.artifactIds.some((id) => typeof id !== "string" || !id || id.length > 256))
    )
      throw new Error("Invalid task attachments");
    return projects.send(
      owner.scope,
      {
        taskId: developmentId(input.taskId),
        text: input.text as string,
          ...(input.queueOnlyWhenIdle === true ? { queueOnlyWhenIdle: true } : {}),
        ...(typeof input.clientNonce === "string" ? { clientNonce: input.clientNonce } : {}),
        ...(typeof input.replyToMessageId === "string"
          ? { replyToMessageId: input.replyToMessageId }
          : {}),
        ...(typeof input.replyQuote === "string" ? { replyQuote: input.replyQuote } : {}),
        ...(Array.isArray(input.artifactIds) ? { artifactIds: input.artifactIds as string[] } : {}),
      },
      owner.validate,
    );
  });
  ipcMain.handle("desktop.projects.prepare", async (event, value: unknown) => {
    const owner = await context(event, true);
    return projects.prepare(owner.scope, developmentId(value), owner.validate);
  });
  ipcMain.handle("desktop.projects.stop", async (event, value: unknown) =>
    projects.stop((await context(event, false)).scope, developmentId(value)),
  );
  ipcMain.handle("desktop.projects.review", async (event, value: unknown) =>
    projects.review((await context(event, true)).scope, developmentId(value)),
  );
  ipcMain.handle("desktop.projects.integrate", async (event, value: unknown) => {
    const owner = await context(event, true),
      input = object(value);
    return projects.integrate(owner.scope, developmentId(input.taskId), String(input.fingerprint));
  });
  ipcMain.handle("desktop.projects.services", async (event, value: unknown) => {
    const input = object(value);
    if (!["state", "play", "stop"].includes(String(input.action)))
      throw new Error("Invalid project service action");
    if (
      input.profile !== undefined &&
      (typeof input.profile !== "string" || !/^[\w-]{1,64}$/.test(input.profile))
    )
      throw new Error("Invalid project service profile");
    const owner = await context(event, input.action !== "stop");
    return projects.services(
      owner.scope,
      {
        taskId: developmentId(input.taskId),
        action: input.action as "state" | "play" | "stop",
        ...(typeof input.profile === "string" ? { profile: input.profile } : {}),
      },
      owner.validate,
    );
  });
  ipcMain.handle("desktop.projects.reveal", async (event, value: unknown) => {
    const owner = await context(event, true);
    const directory = await projects.taskDirectory(owner.scope, developmentId(value));
    await owner.validate();
    const error = await shell.openPath(directory);
    if (error) throw new Error("The project folder could not be opened");
  });
  let checking = false;
  const timer = setInterval(() => {
    if (checking) return;
    checking = true;
    void Promise.all(
      [...leases].map(async ([scope, validate]) => {
        try {
          await validate();
        } catch {
          projects.stopScope(scope);
          leases.delete(scope);
        }
      }),
    ).finally(() => {
      checking = false;
    });
  }, 2000);
  timer.unref();
  return {
    reset() {
      for (const scope of leases.keys()) projects.stopScope(scope);
      leases.clear();
    },
    async dispose() {
      clearInterval(timer);
      await projects.dispose();
    },
  };
}
