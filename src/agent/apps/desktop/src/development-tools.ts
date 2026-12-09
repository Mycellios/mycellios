import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ConnectorTool } from "@rakazo/adapter-kit";
import { nativeEnvironment } from "@rakazo/adapters/native-agent-process";
import { spawnOwnedCommand } from "../../../packages/adapters/src/desktop-process-tree.js";
import { nativeShellCommandArgv } from "../../../packages/adapters/src/native-shell.js";
import { inside } from "./project-run-config.js";

const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const string = (value: unknown, limit: number) => {
  if (typeof value !== "string" || value.length > limit || value.includes("\0"))
    throw new Error("Invalid project tool input");
  return value;
};
const schema = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
export const developmentTools: ConnectorTool[] = [
  {
    name: "read_directory",
    description:
      "List a directory in the task worktree. Paths are relative to the application cwd; parent paths must stay in the worktree.",
    inputSchema: schema({ path: { type: "string" } }, ["path"]),
    readOnly: true,
  },
  {
    name: "read_file",
    description:
      "Read UTF-8 source in the task worktree. Returns its SHA256 for safe replacement. Optional line ranges are 1-based.",
    inputSchema: schema(
      { path: { type: "string" }, startLine: { type: "integer" }, endLine: { type: "integer" } },
      ["path"],
    ),
    readOnly: true,
  },
  {
    name: "write_file",
    description:
      "Create or replace a UTF-8 source file in this worktree. For an existing file, expectedSha256 from read_file is required. Parent folders are created automatically.",
    inputSchema: schema(
      { path: { type: "string" }, content: { type: "string" }, expectedSha256: { type: "string" } },
      ["path", "content"],
    ),
    readOnly: false,
  },
  {
    name: "run_command",
    description:
      "Run a foreground development command with cwd fixed to this task. On a workstation with compilar.ps1 it automatically acquires the scheduler: do not nest compilar.ps1. Never start servers here; prepare .mycellios/run.json for Play. Shells retain OS-user permissions. Do not commit, publish or touch the original repository.",
    inputSchema: schema({ command: { type: "string" } }, ["command"]),
    readOnly: false,
  },
];

export function createDevelopmentTools(options: {
  root: string;
  cwd: string;
  validate(): Promise<void>;
  scheduler?: string;
}) {
  const commands = new Set<ReturnType<typeof spawnOwnedCommand>>();
  let stopped = false;
  async function checked(file: unknown, writing = false) {
    if (stopped) throw new Error("Task stopped");
    await options.validate();
    const target = path.resolve(options.cwd, string(file, 4096));
    if (!inside(options.root, target))
      throw new Error("File access must stay in the task worktree");
    let parent = writing ? path.dirname(target) : target;
    for (;;) {
      try {
        if (!inside(options.root, await realpath(parent)))
          throw new Error("File links must stay in the task worktree");
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !writing) throw error;
        const next = path.dirname(parent);
        if (next === parent) throw error;
        parent = next;
      }
    }
    return target;
  }
  async function bytes(file: string) {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 2 * 1024 * 1024)
      throw new Error("Expected a source file under 2 MB");
    return readFile(file);
  }
  return {
    stop() {
      stopped = true;
      for (const command of commands) {
        command.tree.kill();
        command.tree.close();
      }
    },
    async execute(name: string, args: Record<string, unknown>) {
      if (stopped) throw new Error("Task stopped");
      await options.validate();
      if (name === "read_directory") {
        const target = await checked(args.path);
        const entries = await readdir(target, { withFileTypes: true });
        return entries.slice(0, 2000).map((entry) => ({
          name: entry.name,
          directory: entry.isDirectory(),
          link: entry.isSymbolicLink(),
        }));
      }
      if (name === "read_file") {
        const target = await checked(args.path),
          data = await bytes(target);
        const start = args.startLine === undefined ? 1 : Number(args.startLine),
          end = args.endLine === undefined ? start + 599 : Number(args.endLine);
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < 1 ||
          end < start ||
          end - start > 2000
        )
          throw new Error("Invalid source line range");
        const lines = data.toString("utf8").split("\n");
        return {
          path: args.path,
          sha256: hash(data),
          totalLines: lines.length,
          startLine: start,
          content: lines.slice(start - 1, end).join("\n"),
        };
      }
      if (name === "write_file") {
        const target = await checked(args.path, true),
          content = string(args.content, 2 * 1024 * 1024);
        let previous: Buffer | undefined;
        try {
          previous = await bytes(target);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        if (previous && args.expectedSha256 !== hash(previous))
          throw new Error(
            "The file changed or was not read first. Read it again before replacing it.",
          );
        if (!previous && args.expectedSha256)
          throw new Error("The expected original file no longer exists");
        await mkdir(path.dirname(target), { recursive: true });
        await checked(args.path, true);
        const temporary = path.join(path.dirname(target), `.mycellios-${randomUUID()}.tmp`);
        try {
          await writeFile(temporary, content, { flag: "wx" });
          if (previous && hash(await bytes(target)) !== hash(previous))
            throw new Error("The file changed while preparing its replacement");
          await options.validate();
          if (stopped) throw new Error("Task stopped");
          if (!previous) await writeFile(target, content, { flag: "wx" });
          else await rename(temporary, target);
        } finally {
          await rm(temporary, { force: true });
        }
        return { path: args.path, sha256: hash(Buffer.from(content)) };
      }
      if (name !== "run_command") throw new Error("Project tool is not available");
      const command = string(args.command, 16000);
      const scheduler = options.scheduler;
      if (scheduler && /compilar\.ps1/i.test(command))
        throw new Error(
          "This command tool already acquires the workstation scheduler. Pass only the inner command.",
        );
      const argv =
        scheduler && existsSync(scheduler)
          ? [
              "pwsh.exe",
              "-NoProfile",
              "-File",
              scheduler,
              "-WorkingDirectory",
              options.cwd,
              "-Command",
              command,
            ]
          : nativeShellCommandArgv(command, {
              platform: process.platform,
              shell:
                process.platform === "win32" ? "powershell.exe" : process.env.SHELL || "/bin/sh",
            });
      const owned = spawnOwnedCommand(argv, options.cwd, {
        ...nativeEnvironment(),
        BROWSER: "none",
        ELECTRON_RUN_AS_NODE: "1",
      });
      commands.add(owned);
      let output = "";
      const append = (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-48000);
      };
      owned.child.stdout.on("data", append);
      owned.child.stderr.on("data", append);
      try {
        const exitCode = await new Promise<number | null>((resolve, reject) => {
          owned.child.once("error", () => reject(new Error("The project command could not start")));
          owned.child.once("close", resolve);
        });
        return { exitCode, output };
      } finally {
        commands.delete(owned);
        owned.tree.kill();
        owned.tree.close();
      }
    },
  };
}
