import assert from "node:assert/strict";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentRunRequest } from "@mycellios/adapter-kit";
import { DeviceModelRuntime } from "../../../packages/adapters/src/device-model-runtime.ts";
import { PiAgentRuntime } from "../../../packages/adapters/src/pi-runtime.ts";
import { LocalModels as Baseline } from "../src/local-models.ts";
import { LocalModels as FourThreads } from "../src/local-models-four-qa.ts";

const directory = process.argv[2]!;
const modelId = "qwen3.5-4b";
const tools = [
  { name: "read_file", description: "Read a text document from the workspace.", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
  { name: "list_files", description: "List files in a folder.", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
];
const cases = [
  { prompt: "Lee notas/plan.md y dime en español la fecha prevista de la beta y en cuántos ordenadores se probará. Responde en una frase.", path: "notas/plan.md", checks: [/15 de diciembre/i, /(?:3|tres)\s+(?:ordenadores|PCs|equipos)/i] },
  { prompt: "Ahora abre notas/seguimiento.md y dime quién coordina las pruebas y cuántos equipos más se añadirán. Responde en una frase.", path: "notas/seguimiento.md", checks: [/Lucía/i, /(?:2|dos)\s+(?:ordenadores|PCs|equipos)/i] },
] as const;

let failed = false;
for (const [index, config] of ["base", "four", "four", "base"].entries()) {
  const profile = join(directory, config, "round-" + index);
  const Runtime = config === "base" ? Baseline : FourThreads;
  const models = new Runtime(profile);
  const runtime = new DeviceModelRuntime(new PiAgentRuntime(), new PiAgentRuntime({ maxEagerToolSchemas: 12, light: true }), (id) => models.endpoint(id));
  const history: AgentRunRequest["history"] = [];
  try {
    const loadStart = performance.now();
    await models.warm(modelId);
    const loadMs = Math.round(performance.now() - loadStart);
    for (const [turn, fixture] of cases.entries()) {
      const calls: string[] = [];
      let text = "";
      let done = false;
      const runId = "mico-radeon-" + index + "-" + turn;
      const start = performance.now();
      let firstMs: number | undefined;
      for await (const event of runtime.run({
        botId: "mico", threadId: "mico-radeon-" + index, runId, prompt: fixture.prompt, history,
        instructions: "You are Mico, a helpful assistant on the person's PC. Use tools when needed, do not guess file contents, and answer in the person's language.",
        tools,
        executeTool: async (name, args) => {
          const path = (args as { path?: string }).path;
          calls.push(name + ":" + path);
          if (name !== "read_file" || path !== fixture.path) return "File unavailable.";
          return readFile(join(directory, "fixture", path), "utf8");
        },
        model: { provider: "device", id: modelId, contextWindow: 16384, maxTokens: 256 },
      }, { userId: "owner", spaceId: "qa", botId: "mico", runId, traceId: runId, operationId: runId, signal: AbortSignal.timeout(180_000) })) {
        if (firstMs === undefined && (event.type === "text" || event.type === "tool_call")) firstMs = Math.round(performance.now() - start);
        if (event.type === "text") text += event.text;
        if (event.type === "done") done = true;
      }
      const pass = done && calls.length === 1 && calls[0] === "read_file:" + fixture.path && fixture.checks.every((pattern) => pattern.test(text));
      const result = { config, index, turn: turn + 1, loadMs, firstMs, totalMs: Math.round(performance.now() - start), pass, calls, text };
      console.log(JSON.stringify(result));
      await appendFile(join(directory, "chat-results.jsonl"), JSON.stringify(result) + "\n");
      failed ||= !pass;
      history.push({ role: "user", content: fixture.prompt }, { role: "assistant", content: text });
    }
  } finally {
    await models.unload();
  }
}
assert.equal(failed, false, "At least one Mico turn did not pass the tool and answer checks.");
