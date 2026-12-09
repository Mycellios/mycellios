import { boundedSandboxCommandTimeoutMs } from "@rakazo/core";
import { z } from "zod";

export const HOST_COMPUTER_MAX_BYTES = 12 * 1024 * 1024;
export const HOST_COMPUTER_MAX_FILE_BYTES = 8 * 1024 * 1024;
const file = z.object({
  path: z.string().max(4096),
  content: z.string().max(HOST_COMPUTER_MAX_BYTES),
  executable: z.boolean().optional(),
});
const command = z.object({
  argv: z
    .array(z.string().max(1024 * 1024))
    .min(1)
    .max(1024),
  cwd: z.string().max(4096).optional(),
  env: z.record(z.string(), z.string()).optional(),
  unsetEnv: z.array(z.string()).optional(),
  timeoutMs: z.number().int().positive().optional(),
});
const directories = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ensure"), paths: z.array(z.string().max(4096)).max(256) }),
  z.object({ action: z.literal("list") }),
  z.object({
    action: z.literal("remove"),
    parent: z.enum(["bots", ".browser-profiles"]),
    names: z.array(z.string().max(256)).max(256),
  }),
]);
const base = { projectSessionId: z.string().min(1).max(256).optional(), botId: z.string().min(1).max(256), runId: z.string().min(1).max(256).optional() };
export const hostComputerRequest = z.discriminatedUnion("method", [
  z.object({ ...base, method: z.literal("pageBrowser"), userId: z.string().min(1).max(256), spaceId: z.string().min(1).max(256), request: z.discriminatedUnion("command", [
    z.object({command:z.literal("navigate"),url:z.string().max(8192)}),
    z.object({command:z.literal("snapshot")}),
    z.object({command:z.literal("act"),actions:z.array(z.discriminatedUnion("kind",[
      z.object({kind:z.literal("click"),ref:z.string().max(256)}),
      z.object({kind:z.enum(["fill","type"]),ref:z.string().max(256),text:z.string().max(32000),origin:z.string().max(8192).optional(),field:z.enum(["username","password"]).optional()}),
      z.object({kind:z.literal("upload"),ref:z.string().max(256),paths:z.array(z.string().max(4096)).max(10),roots:z.array(z.string().max(4096)).max(10).optional()}),
    ])).min(1).max(20)}),
  ]) }),
  z.object({
    ...base,
    method: z.enum([
      "provision",
      "prepare",
      "isRunning",
      "exportWorkspace",
      "snapshot",
      "stop",
      "destroy",
      "environment",
    ]),
  }),
  z.object({ ...base, method: z.literal("execute"), command }),
  z.object({ ...base, method: z.literal("workspaceDirectories"), directories }),
  z.object({
    ...base,
    method: z.literal("cancelRunWork"),
    targetRunId: z.string().min(1).max(256),
  }),
  z.object({ ...base, method: z.literal("listFiles"), path: z.string().max(4096) }),
  z.object({
    ...base,
    method: z.literal("readFile"),
    path: z.string().max(4096),
    maxBytes: z.number().int().positive().max(HOST_COMPUTER_MAX_FILE_BYTES).optional(),
  }),
  z.object({ ...base, method: z.literal("writeFile"), file }),
]);
export type HostComputerRequest = z.infer<typeof hostComputerRequest>;
export interface HostComputerEnvironment {
  platform: string;
  home: string;
  shell: string;
  runtimeExecutable?: string;
  projectPath?: string;
  projectRoot?:boolean;
  projectSessionId?:string;
}
export type HostComputerFrame<T> =
  | { value: T }
  | { done: true }
  | { error: string }
  | { heartbeat: true };

/** Leave time for the command timeout event and final response to cross the bridge. */
export function hostComputerDeadlineMs(request: HostComputerRequest) {
  if (request.method === "pageBrowser") return 45000;
  return request.method === "execute"
    ? boundedSandboxCommandTimeoutMs(request.command.timeoutMs) + 30_000
    : 10 * 60_000;
}
