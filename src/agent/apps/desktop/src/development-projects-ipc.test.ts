import { afterEach, expect, it, vi } from "vitest";

type IpcHandler = (event: unknown, input?: unknown) => unknown;

const native = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  choose: vi.fn(),
  stopped: vi.fn(),
  disposed: vi.fn(),
  state: vi.fn(async () => ({ version: 1, revision: 0, agents: [], projects: [], tasks: [] })),
  sent: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => "/documents" },
  dialog: { showOpenDialog: native.choose },
  shell: { openPath: vi.fn() },
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => native.handlers.set(channel, handler),
  },
}));
vi.mock("./development-projects.js", () => ({
  DevelopmentProjects: class {
    state = native.state;
    stopScope = native.stopped;
    dispose = native.disposed;
    engines = () => [];
    createProject = vi.fn();
    send = native.sent;
    services = vi.fn();
  },
}));

import { installDevelopmentProjects } from "./development-projects-ipc.js";

let api: ReturnType<typeof installDevelopmentProjects>;
afterEach(async () => {
  await api?.dispose();
  vi.clearAllMocks();
  native.handlers.clear();
  vi.useRealTimers();
});
const request = (method: string, value?: unknown) =>
  native.handlers.get(`desktop.projects.${method}`)!({}, value);
it("denies every untrusted window before reading records or running commands", async () => {
  api = installDevelopmentProjects({
    storage: "/private",
    context: async () => {
      throw new Error("untrusted frame");
    },
  });
  await expect(request("state")).rejects.toThrow("untrusted frame");
  await expect(request("send", { taskId: "x", text: "run" })).rejects.toThrow("untrusted frame");
  expect(native.state).not.toHaveBeenCalled();
});
it("requires computer consent for filesystem work while allowing authenticated metadata reads", async () => {
  api = installDevelopmentProjects({
    storage: "/private",
    context: async () => ({ scope: "account/space", canExecute: false }),
  });
  await request("state");
  expect(native.state).toHaveBeenCalledWith("account/space");
  await expect(request("createProject", { name: "Project" })).rejects.toThrow("computer access");
  await expect(request("send", { taskId: "x", text: "run" })).rejects.toThrow("computer access");
});
it("forwards owned task message references but refuses malformed attachment metadata", async () => {
  api = installDevelopmentProjects({
    storage: "/private",
    context: async () => ({ scope: "account/space", canExecute: true }),
  });
  const message = {
    taskId: "00000000-0000-4000-8000-000000000001",
    text: "Inspect this",
    artifactIds: ["artifact"],
    clientNonce: "send-once",
    replyToMessageId: "question",
    replyQuote: "quote",
  };
  await request("send", message);
  expect(native.sent).toHaveBeenCalledWith("account/space", message, expect.any(Function));
  native.sent.mockClear();
  await expect(
    request("send", { ...message, artifactIds: [{ path: "/private" }] }),
  ).rejects.toThrow("attachments");
  await expect(request("send", { ...message, clientNonce: "x".repeat(257) })).rejects.toThrow(
    "metadata",
  );
  expect(native.sent).not.toHaveBeenCalled();
});
it("revalidates folder selection and stops leased execution after consent revocation", async () => {
  vi.useFakeTimers();
  let allowed = true;
  native.choose.mockImplementation(async () => {
    allowed = false;
    return { canceled: false, filePaths: ["/project"] };
  });
  api = installDevelopmentProjects({
    storage: "/private",
    context: async () => ({ scope: "account/space", canExecute: allowed }),
  });
  await expect(request("chooseDirectory")).rejects.toThrow("computer access");
  await vi.advanceTimersByTimeAsync(2000);
  expect(native.stopped).toHaveBeenCalledWith("account/space");
});
