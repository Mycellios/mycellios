import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { AdapterError } from "../adapters/base.js";
import { LocalMagnitude } from "../adapters/magnitude-local.js";
import { localBaseline, magnitudeReference, measureLocal } from "./magnitude-benchmark.js";

const usage = `npm run local:magnitude -- models [--port 10100]
npm run local:magnitude -- reference --model ID [--port 10100]
npm run local:magnitude -- chat --model ID [--max-tokens 256] [--port 10100] < prompt.txt
npm run local:magnitude -- benchmark [--model ID] [--native-port 8081] [--max-tokens 64] [--port 10100]`;

async function promptFromStdin() {
  let text = "";
  process.stdin.setEncoding("utf8");
  for await (const part of process.stdin) {
    text += part;
    if (text.length > 65536) throw new Error("prompt_too_long");
  }
  if (!text.trim()) throw new Error("empty_prompt");
  return text.trim();
}

async function main(signal: AbortSignal) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      model: { type: "string" }, port: { type: "string" },
      "native-port": { type: "string" }, "max-tokens": { type: "string" },
    },
  });
  const [command] = positionals;
  if (!command || command === "help") {
    console.log(usage);
    return;
  }
  const native = values["native-port"];
  const maxTokens = Number(values["max-tokens"] ?? (command === "benchmark" ? 64 : 256));
  if (positionals.length !== 1 || !Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 4096
    || (native !== undefined && command !== "benchmark")) throw new Error("usage");
  const magnitude = new LocalMagnitude(Number(values.port ?? 10100));
  if (command === "models") {
    console.log(JSON.stringify(await magnitude.models(signal)));
    return;
  }
  if (command === "reference" && values.model && values["max-tokens"] === undefined) {
    console.log(JSON.stringify(await magnitudeReference(magnitude, values.model, signal)));
    return;
  }
  if (command === "chat" && values.model) {
    if (process.stdin.isTTY) console.error("Enter a prompt and finish with EOF (Ctrl+D on Unix, Ctrl+Z then Enter on Windows).");
    const content = await promptFromStdin();
    const request = { model: values.model, messages: [{ role: "user" as const, content }], max_tokens: maxTokens };
    for await (const chunk of magnitude.generate({ jobId: randomUUID(), request }, signal)) {
      process.stdout.write(chunk.text);
    }
    process.stdout.write("\n");
    return;
  }
  if (command === "benchmark" && (values.model || native)) {
    const results = [];
    if (values.model) {
      results.push({ engine: "magnitude", ...await measureLocal(magnitude, values.model, maxTokens, signal) });
    }
    if (native) {
      const { adapter, model, artifact } = await localBaseline(Number(native), signal);
      results.push({ engine: "mycellios", artifact, ...await measureLocal(adapter, model, maxTokens, signal) });
    }
    console.log(JSON.stringify(results, null, 2));
    return;
  }
  throw new Error("usage");
}

const controller = new AbortController();
process.once("SIGINT", () => {
  controller.abort();
  process.stdin.destroy();
});
try {
  await main(controller.signal);
} catch (error) {
  if (controller.signal.aborted) console.error("Cancelled.");
  else if (error instanceof AdapterError && error.code === "magnitude_unavailable") {
    console.error("Start Magnitude Desktop or magnitude serve locally and check --port.");
  } else if (error instanceof AdapterError && error.code === "magnitude_model_unavailable") {
    console.error("Use the exact ID of a downloaded model from npm run local:magnitude -- models.");
  } else if (error instanceof AdapterError) console.error(error.code);
  else if (error instanceof Error && error.message === "incomplete_measurement") console.error(error.message);
  else console.error("Check the local service, model, arguments and input.\n" + usage);
  process.exitCode = 1;
}
