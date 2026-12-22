import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { z } from "zod";
import { launch, verifyManifest } from "../adapters/standalone-gguf.js";
import { chat, imageCount, contextMargin, command, manifest, modelId, proof, type Model } from "../contracts/standalone-gguf.js";
import { MusePriority } from "./muse-priority.js";
import { GgufAdmission } from "../scheduler/gguf-admission.js";

const templateResponse = z.object({ prompt: z.string() });
const tokenResponse = z.object({ tokens: z.array(z.int()).min(1) });

type Run = Extract<z.infer<typeof command>, { type: "run" }>;
type Backend = Pick<ReturnType<typeof launch>, "json" | "request" | "ready">;

export function serveNode(socket: WebSocket, key: KeyObject, sha: string, backends: Partial<Record<Model, Backend>>, vision = false, priority = new MusePriority()) {
  const jobs = new Map<string, AbortController>();
  const gate = new GgufAdmission(vision);
  // One bounded lane for compact text and one for bulk input. Both still
  // measure the entire templated prompt before admission.
  const preflight = { compact: Promise.resolve(), bulk: Promise.resolve() };
  let ready: Model[] = [];
  let registered = false;
  let checking = false;
  let lastPing = Date.now();
  socket.on("ping", () => { lastPing = Date.now(); });
  const send = (msg: unknown) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
  };
  async function health() {
    if (checking || !registered) return;
    checking = true;
    const states = await Promise.all(modelId.options.map(m => backends[m]?.ready() ?? false));
    ready = modelId.options.filter((_, i) => states[i]);
    send({ type: "health", models: ready, conversationCache: true, ...(vision ? { vision: true } : {}) });
    checking = false;
  }
  const timer = setInterval(() => {
    if (Date.now() - lastPing > 30000) socket.terminate();
    else void health();
  }, 5000);
  socket.once("close", () => {
    clearInterval(timer);
    for (const job of jobs.values()) job.abort();
  });
  socket.on("error", () => socket.terminate());

  async function run({ id, owner, conversation, op, model, body }: Run) {
    const controller = new AbortController();
    jobs.set(id, controller);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4 * 3600000)]);
    const backend = backends[model];
    let deadline = Infinity;
    let admissionTimeout: AbortSignal | undefined;
    let submitted = false;
    try {
      if (!backend || !ready.includes(model)) throw new Error("offline");
      const input = op === "chat" ? chat.parse(body) : undefined;
      let extended = false;
      const seller = input ? priority.consume(input, (signedAt, v2) => {
        extended = v2;
        deadline = Math.min(Date.now(), signedAt) + 45000;
      }) : false;
      if (seller === undefined) return send({ type: "end", id, status: 400 });
      const images = input ? imageCount(input.messages) : 0;
      if (images && !vision) return send({ type: "end", id, status: 400 });
      if (input && input.model !== model) throw new Error("invalid");
      if (seller) {
        // Leave generation time within the adapter's deadline.
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error("busy");
        admissionTimeout = AbortSignal.timeout(remaining);
      }
      const admission = admissionTimeout ? AbortSignal.any([signal, admissionTimeout]) : signal;
      await gate.run(owner, model, admission, async () => {
        if (!input) return 1;
        const lane = model === "muse" && !images && Buffer.byteLength(JSON.stringify(input)) <= 32768
          ? "compact" : "bulk";
        const previous = preflight[lane];
        const next = Promise.withResolvers<void>();
        // A timed-out waiter must not unblock the lane ahead of its predecessor.
        preflight[lane] = previous.then(() => next.promise);
        try {
          if (seller) {
            await new Promise<void>(resolve => {
              admission.addEventListener("abort", resolveWait, { once: true });
              function resolveWait() {
                admission.removeEventListener("abort", resolveWait);
                resolve();
              }
              void previous.then(resolveWait);
            });
          } else await previous;
          admission.throwIfAborted();
          const timeout = AbortSignal.any([admission, AbortSignal.timeout(120000)]);
          const { prompt } = templateResponse.parse(await backend.json("/apply-template", timeout, input));
          const { tokens } = tokenResponse.parse(await backend.json("/tokenize", timeout, {
            content: prompt, parse_special: true, add_special: true,
          }));
          // The text tokenizer sees placeholders, not the image embeddings. Include delimiters.
          const total = tokens.length + images * 1056 + input.max_tokens;
          if (extended && total > 131072) throw new Error("context");
          return total + contextMargin;
        } finally { next.resolve(); }
      }, async (slot, reuse) => {
        if (!ready.includes(model)) throw new Error("offline");
        let payload: unknown = input ?? body;
        if (input && model === "muse") {
          payload = { ...input, id_slot: slot, cache_prompt: reuse };
        }
        admission.throwIfAborted();
        if (seller && Date.now() >= deadline) throw new Error("busy");
        submitted = true;
        const response = await backend.request(input ? "/v1/chat/completions" : "/" + op, signal,
          op === "props" ? undefined : payload);
        if (!response.body) throw new Error("empty");
        for await (const chunk of response.body) {
          while (socket.bufferedAmount > 1024 * 1024) await delay(10, undefined, { signal });
          send({ type: "data", id, data: Buffer.from(chunk).toString("base64") });
        }
      }, input && !images ? conversation : undefined, seller);
      send({ type: "end", id, status: 200 });
    } catch (e) {
      const status = !submitted && admissionTimeout?.aborted ? 429
        : e instanceof z.ZodError ? 400 : e instanceof Error && e.message === "context" ? 413
        : e instanceof Error && e.message === "busy" ? 429 : 503;
      send({ type: "end", id, status });
    } finally { jobs.delete(id); }
  }

  socket.on("message", raw => {
    try {
      const msg = command.parse(JSON.parse(raw.toString()));
      if (!registered && msg.type === "challenge") {
        registered = true;
        send({ type: "register", signature: sign(null, proof(msg.nonce, sha), key).toString("base64") });
        void health();
      } else if (registered && msg.type === "cancel") jobs.get(msg.id)?.abort();
      else if (registered && msg.type === "run" && !jobs.has(msg.id)) void run(msg);
      else socket.terminate();
    } catch { socket.terminate(); }
  });
}

export async function startNode(path: string, identity: string, port: number) {
  const bytes = await readFile(path);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const config = manifest.parse(JSON.parse(bytes.toString()));
  const key = createPrivateKey(await readFile(identity));
  if (key.asymmetricKeyType !== "ed25519" || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("invalid_configuration");
  const priorityFile = process.env.MUSE_PRIORITY_PUBLIC_KEY_FILE;
  const priority = new MusePriority(priorityFile ? createPublicKey(await readFile(priorityFile)) : undefined);
  await verifyManifest(config);
  const backends = { muse: launch(config, "muse"), ...(config["qwen4-35b-a3b"] ? { "qwen4-35b-a3b": launch(config, "qwen4-35b-a3b") } : {}) };
  let socket: WebSocket | undefined;
  let stopped = false;
  const stop = () => { stopped = true; socket?.terminate(); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  for (const backend of Object.values(backends)) void backend.closed.then(() => {
    if (!stopped) process.exitCode = 1;
    stop();
  });
  try {
    while (!stopped) {
      socket = new WebSocket("ws://127.0.0.1:" + port + "/gguf/connect", { handshakeTimeout: 5000, maxPayload: 10 << 20 });
      serveNode(socket, key, sha, backends, !!config.muse.projector, priority);
      await new Promise<void>(resolve => socket!.once("close", () => resolve()));
      if (!stopped) await delay(2000);
    }
  } finally {
    await Promise.all(Object.values(backends).map(b => b.stop()));
  }
}
