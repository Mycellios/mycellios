import { dirname } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { Readable } from "node:stream";
import { createReadStream } from "node:fs";
import { spawn } from "node:child_process";
import { z } from "zod";
import { contextFor, manifest, profiles, type Model } from "../contracts/standalone-gguf.js";

type Config = z.infer<typeof manifest>;

const healthResponse = z.object({ status: z.string() });
const propertiesResponse = z.object({
  total_slots: z.int(),
  default_generation_settings: z.object({ n_ctx: z.int() }),
});
const modelsResponse = z.object({ data: z.array(z.object({ id: z.string() })) });

export async function verifyManifest(config: Config) {
  const cpu = config["qwen4-35b-a3b"];
  if (cpu) {
    if (cpu.port === config.muse.port) throw new Error("duplicate_port");
    const base = cpu.shards[0]!.path.split(/-00001-of-\d{5}\.gguf$/)[0];
    for (const [i, shard] of cpu.shards.entries()) {
      const pad = (n: number) => String(n).padStart(5, "0");
      if (shard.path !== base + "-" + pad(i + 1) + "-of-" + pad(cpu.shards.length) + ".gguf")
        throw new Error("invalid_split");
    }
  }
  const { binary, weights, draft } = config.muse;
  for (const file of [binary, weights, draft, ...(config.muse.projector ? [config.muse.projector] : []), ...(cpu ? [cpu.binary, ...cpu.shards] : [])]) {
    const hash = createHash("sha256");
    const stream = createReadStream(file.path);
    for await (const part of stream) hash.update(part);
    if (hash.digest("hex") !== file.sha256) throw new Error("artifact_mismatch");
  }
}

// Bound the logical prefill step, not the context. Keep smaller operator
// batches and the pinned physical microbatch. Never split a paid request.
function museArgs(gpu: Config["muse"]) {
  const args = gpu.dflash2.map(s => s === "{draft}" ? gpu.draft.path : s);
  const index = args.findIndex(s => s === "-b" || s === "--batch-size");
  if (index < 0) args.push("-b", "1024");
  else if (Number(args[index + 1]) > 1024) args[index + 1] = "1024";
  return [...args, "--cont-batching"];
}

export function launchArgs(config: Config, model: Model) {
  const target = config[model];
  if (!target) throw new Error("model_disabled");
  const context = contextFor(model, !!config.muse.projector);
  const { slots, kv } = profiles[model];
  const gpu = config.muse;
  const args = model === "muse"
    ? ["-m", gpu.weights.path, "-ngl", "all", "--kv-unified", ...museArgs(gpu),
      ...(gpu.projector ? ["--mmproj", gpu.projector.path, "--mmproj-offload", "--image-max-tokens", "1024"] : []),
      ...(gpu.prefix ? ["--api-prefix", gpu.prefix] : [])]
    : ["-m", config["qwen4-35b-a3b"]!.shards[0]!.path, "-ngl", "0", "--device", "none"];
  return [...args, "--alias", model, "--host", "127.0.0.1", "--port", String(target.port),
    "-c", String(context), "-np", String(slots), "-ctk", kv, "-ctv", kv, "-fa", "on",
    "--cache-ram", "0", "--no-context-shift", "--jinja", "--no-webui"];
}

export function launch(config: Config, model: Model) {
  const key = randomBytes(32).toString("hex");
  const target = config[model];
  if (!target) throw new Error("model_disabled");
  const { binary, port } = target;
  const base = "http://127.0.0.1:" + port + (model === "muse" ? config.muse.prefix : "");
  const args = launchArgs(config, model);
  const cpu = model !== "muse";
  const child = spawn(cpu ? "/usr/bin/nice" : binary.path, cpu ? ["-n", "8", binary.path, ...args] : args,
    { stdio: "ignore", env: { PATH: process.env.PATH, LD_LIBRARY_PATH: [dirname(binary.path), process.env.LD_LIBRARY_PATH].filter(Boolean).join(":"),
      LLAMA_API_KEY: key, ...(cpu ? { CUDA_VISIBLE_DEVICES: "" } : {}) } });
  let alive = true;
  child.once("error", () => { alive = false; });
  child.once("exit", () => { alive = false; });
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  async function request(path: string, signal: AbortSignal, body?: unknown) {
    if (!alive) throw new Error("offline");
    // A long prefill can exceed fetch's five-minute response header timeout.
    // The job signal covers both waiting for headers and reading the stream.
    return new Promise<Response>((resolve, reject) => {
      const req = httpRequest(base + path, {
        signal, method: body === undefined ? "GET" : "POST",
        headers: { authorization: "Bearer " + key, "content-type": "application/json" },
      }, response => {
        if (response.statusCode !== 200) {
          response.destroy();
          reject(new Error("backend"));
          return;
        }
        resolve(new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>));
      });
      req.on("error", reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  async function json(path: string, signal: AbortSignal, body?: unknown) {
    return (await request(path, signal, body)).json();
  }
  return {
    closed, request, json,
    async ready() {
      const signal = AbortSignal.timeout(4000);
      try {
        const context = contextFor(model, !!config.muse.projector);
        const { slots } = profiles[model];
        const health = healthResponse.parse(await json("/health", signal));
        const props = propertiesResponse.parse(await json("/props", signal));
        const models = modelsResponse.parse(await json("/v1/models", signal));
        const unauthorized = await fetch(base + "/v1/models", { signal, redirect: "error" });
        await unauthorized.body?.cancel();
        return alive && unauthorized.status === 401 && health.status === "ok" && props.total_slots === slots
          && props.default_generation_settings.n_ctx === context && models.data.some(m => m.id === model);
      } catch { return false; }
    },
    async stop() {
      if (alive) child.kill();
      const timer = setTimeout(() => { if (alive) child.kill("SIGKILL"); }, 5000);
      await closed;
      clearTimeout(timer);
    },
  };
}
