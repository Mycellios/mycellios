import { randomBytes, createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";
import { createServer } from "node:net";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { z } from "zod";
import { launch, verifyManifest } from "../adapters/standalone-gguf.js";
import { chat, imageCount, contextMargin, command, manifest, modelId, proof, reconnectGraceMs, type Model } from "../contracts/standalone-gguf.js";
import { MusePriority } from "./muse-priority.js";
import { GgufAdmission } from "../scheduler/gguf-admission.js";

const templateResponse = z.object({ prompt: z.string() });
const tokenResponse = z.object({ tokens: z.array(z.int()).min(1) });

type Run = Extract<z.infer<typeof command>, { type: "run" }>;
type Backend = Pick<ReturnType<typeof launch>, "json" | "request" | "ready">;

// Shared across private transport reconnects. Only the enrolled host can
// expose these observations in its authenticated control snapshots.
export class ResidentModels {
  private models: Model[] = [];
  private checked = 0;
  active = 0;
  constructor(readonly allowed: (model: Model) => boolean, readonly concurrency: number) {}
  observe(models: Model[]) {
    this.models = models;
    this.checked = Date.now();
  }
  snapshot() {
    return Date.now() - this.checked < 15000 ? this.models.filter(this.allowed) : [];
  }
}

// A process-local replay window. Retain encoded response fragments only, never
// prompts. A gap outside the window fails closed instead of restarting a job.
export function createNodeSession(vision: boolean, resident?: ResidentModels) {
  const jobs = new Map<string, AbortController>();
  const windows = new Map<string, { frames: string[]; bytes: number; first: number; ended: boolean }>();
  let expiry: NodeJS.Timeout | undefined;
  let current: WebSocket | undefined;
  function forget(id: string) {
    windows.delete(id);
    jobs.get(id)?.abort();
  }
  function stop() {
    clearTimeout(expiry);
    current = undefined;
    windows.clear();
    for (const job of jobs.values()) job.abort();
  }
  return {
    id: randomBytes(32).toString("hex"), jobs, stop, forget,
    gate: new GgufAdmission(vision, resident?.concurrency),
    preflight: { compact: Promise.resolve(), bulk: Promise.resolve() },
    backpressured: () => current?.readyState !== WebSocket.OPEN || current.bufferedAmount > 1024 * 1024,
    detach(socket: WebSocket) {
      if (current !== socket) return;
      current = undefined;
      expiry = setTimeout(stop, reconnectGraceMs).unref();
    },
    attach(socket: WebSocket, wanted: { id: string; received: number }[]) {
      clearTimeout(expiry);
      current = socket;
      const ids = new Set(wanted.map(item => item.id));
      for (const id of windows.keys()) if (!ids.has(id)) forget(id);
      for (const { id, received } of wanted) {
        const w = windows.get(id);
        const offset = received - (w?.first ?? 0);
        if (!w || offset < 0 || offset > w.frames.length - Number(w.ended)) {
          forget(id);
          socket.send(JSON.stringify({ type: "end", id, status: 503 }));
          continue;
        }
        for (const frame of w.frames.slice(offset)) socket.send(frame);
      }
    },
    begin(id: string) {
      if (windows.has(id) || windows.size >= 96) throw new Error("gguf_window_full");
      windows.set(id, { frames: [], bytes: 0, first: 0, ended: false });
    },
    publish(id: string, msg: { type: string }) {
      const w = windows.get(id);
      if (!w) return;
      const frame = JSON.stringify(msg);
      w.ended = msg.type === "end";
      w.frames.push(frame);
      w.bytes += frame.length;
      while (w.bytes > 512 * 1024 || w.frames.length > 2048) {
        w.bytes -= w.frames.shift()!.length;
        w.first++;
      }
      if (current?.readyState === WebSocket.OPEN) current.send(frame);
    },
  };
}

export function serveNode(socket: WebSocket, key: KeyObject, sha: string, backends: Partial<Record<Model, Backend>>, vision = false, priority = new MusePriority(), resident?: ResidentModels, session?: ReturnType<typeof createNodeSession>) {
  const { jobs, gate, preflight } = session ?? createNodeSession(vision, resident);
  let resumable = false;
  let attached = false;
  let ready: Model[] = [];
  let registered = false;
  let checking = false;
  let lastPing = Date.now();
  socket.on("ping", () => { lastPing = Date.now(); });
  const send = (msg: unknown) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
  };
  async function health() {
    if (checking || !attached) return;
    checking = true;
    const states = await Promise.all(modelId.options.map(m => backends[m]?.ready() ?? false));
    if (socket.readyState !== WebSocket.OPEN) return;
    ready = modelId.options.filter((model, i) => states[i] && (!resident || resident.allowed(model)));
    resident?.observe(ready);
    send({ type: "health", models: ready, conversationCache: true, ...(vision ? { vision: true } : {}) });
    checking = false;
  }
  const timer = setInterval(() => {
    if (Date.now() - lastPing > 30000) socket.terminate();
    else void health();
  }, 5000);
  socket.once("close", () => {
    clearInterval(timer);
    resident?.observe([]);
    if (resumable) session!.detach(socket);
    else if (attached) for (const job of jobs.values()) job.abort();
  });
  socket.on("error", () => socket.terminate());

  async function run({ id, owner, conversation, op, model, body }: Run) {
    const emit = (msg: { type: string; id: string; status?: number; data?: string }) =>
      resumable ? session!.publish(id, msg) : send(msg);
    if (resident) {
      if (!resident.snapshot().includes(model)) return emit({ type: "end", id, status: 503 });
      resident.active++;
    }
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
      if (seller === undefined) return emit({ type: "end", id, status: 400 });
      const images = input ? imageCount(input.messages) : 0;
      if (images && !vision) return emit({ type: "end", id, status: 400 });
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
        if (!ready.includes(model) || (resident && !resident.snapshot().includes(model))) throw new Error("offline");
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
          // Stop consuming the backend during a disconnect so new frames cannot evict the missing suffix.
          while (resumable ? session!.backpressured() : socket.bufferedAmount > 1024 * 1024)
            await delay(10, undefined, { signal });
          emit({ type: "data", id, data: Buffer.from(chunk).toString("base64") });
        }
      }, input && !images ? conversation : undefined, seller);
      emit({ type: "end", id, status: 200 });
    } catch (e) {
      const status = !submitted && admissionTimeout?.aborted ? 429
        : e instanceof z.ZodError ? 400 : e instanceof Error && e.message === "context" ? 413
        : e instanceof Error && e.message === "busy" ? 429 : 503;
      emit({ type: "end", id, status });
    } finally { jobs.delete(id); if (resident) resident.active--; }
  }

  socket.on("message", raw => {
    try {
      const msg = command.parse(JSON.parse(raw.toString()));
      if (!registered && msg.type === "challenge") {
        registered = true;
        resumable = !!session && !!msg.resume;
        const instance = resumable ? session!.id : undefined;
        send({ type: "register", session: instance, signature: sign(null, proof(msg.nonce, sha, instance), key).toString("base64") });
        if (!resumable) {
          session?.stop();
          attached = true;
          void health();
        }
      } else if (resumable && !attached && msg.type === "resume") {
        session!.attach(socket, msg.jobs);
        attached = true;
        void health();
      } else if (attached && msg.type === "cancel") {
        if (resumable) session!.forget(msg.id);
        else jobs.get(msg.id)?.abort();
      } else if (attached && resumable && msg.type === "ack") session!.forget(msg.id);
      else if (attached && msg.type === "run" && !jobs.has(msg.id)) {
        if (resumable) session!.begin(msg.id);
        void run(msg);
      } else socket.terminate();
    } catch { socket.terminate(); }
  });
}

export async function startNode(path: string, identity: string, port: number, host?: { resident: ResidentModels; signal: AbortSignal }) {
  const bytes = await readFile(path);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const config = manifest.parse(JSON.parse(bytes.toString()));
  const key = createPrivateKey(await readFile(identity));
  if (key.asymmetricKeyType !== "ed25519" || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("invalid_configuration");
  const priorityFile = process.env.MUSE_PRIORITY_PUBLIC_KEY_FILE;
  const priority = new MusePriority(priorityFile ? createPublicKey(await readFile(priorityFile)) : undefined);
  await verifyManifest(config);
  if (host) {
    // Refuse a cutover while the previous standalone service still owns the port.
    await new Promise<void>((resolve, reject) => {
      const probe = createServer();
      probe.once("error", reject);
      probe.listen(config.muse.port, "127.0.0.1", () => probe.close(error => error ? reject(error) : resolve()));
    });
    host.signal.throwIfAborted();
    if (config["qwen4-35b-a3b"] || !host.resident.allowed("muse")) throw new Error("resident_profile_unavailable");
  }
  const backends = { muse: launch(config, "muse"), ...(config["qwen4-35b-a3b"] ? { "qwen4-35b-a3b": launch(config, "qwen4-35b-a3b") } : {}) };
  let socket: WebSocket | undefined;
  const session = createNodeSession(!!config.muse.projector, host?.resident);
  let stopped = false;
  const stop = () => { stopped = true; session.stop(); socket?.terminate(); };
  if (host) host.signal.addEventListener("abort", stop, { once: true });
  else {
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  }
  for (const backend of Object.values(backends)) void backend.closed.then(() => {
    if (!stopped && !host) process.exitCode = 1;
    stop();
  });
  try {
    while (!stopped) {
      socket = new WebSocket("ws://127.0.0.1:" + port + "/gguf/connect", { handshakeTimeout: 5000, maxPayload: 10 << 20 });
      serveNode(socket, key, sha, backends, !!config.muse.projector, priority, host?.resident, session);
      await new Promise<void>(resolve => socket!.once("close", () => resolve()));
      if (!stopped) await delay(2000);
    }
  } finally {
    host?.signal.removeEventListener("abort", stop);
    await Promise.all(Object.values(backends).map(b => b.stop()));
  }
  if (host && !host.signal.aborted) throw new Error("resident_backend_exited");
}
