import { createHash, createHmac, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type WebSocket from "ws";
import { z } from "zod";
import { chat, imageCount, digest, event, modelId, contextFor, proof, reconnectGraceMs, type Model } from "../contracts/standalone-gguf.js";

const trust = z.strictObject({
  publicKey: z.string(), manifestSha256: digest, clientDigests: z.array(digest).min(1),
  accountSecret: digest.optional(),
  museAlias: z.string().min(1).optional(),
});
const local = (request: FastifyRequest) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.raw.socket.remoteAddress ?? "");

// A reverse SSH forward can buffer megabytes locally. A single large WS frame
// then blocks every ping behind it, tripping the worker's 30 s watchdog.
// Keep one small fragment in flight and confirm remote progress with a control
// frame. The worker still receives one complete UTF-8 JSON message per command.
function commandWriter(socket: WebSocket) {
  const size = 32 * 1024;
  const queue: { id: string; data: Buffer; offset: number }[] = [];
  let pending = 0;
  let ack: Buffer | undefined;
  let timer: NodeJS.Timeout | undefined;
  function pump() {
    if (ack || socket.readyState !== socket.OPEN) return;
    const item = queue[0];
    if (!item) return;
    const chunk = item.data.subarray(item.offset, item.offset + size);
    item.offset += chunk.length;
    const fin = item.offset === item.data.length;
    socket.send(chunk, { binary: false, fin });
    if (fin) {
      pending -= item.data.length;
      queue.shift();
    }
    ack = randomBytes(12);
    socket.ping(ack);
    timer = setTimeout(() => socket.terminate(), 25000);
    timer.unref();
  }
  socket.on("pong", data => {
    if (!ack?.equals(data)) return;
    clearTimeout(timer);
    ack = undefined;
    pump();
  });
  socket.once("close", () => {
    clearTimeout(timer);
  });
  function enqueue(id: string, data: Buffer) {
    pending += data.length;
    queue.push({ id, data, offset: 0 });
    pump();
  }
  return {
    unfinished() {
      // A run is removed synchronously when its final fragment is sent.
      // Without FIN the peer cannot dispatch the command, even if it saw bytes.
      const uploads = new Map<string, Buffer>();
      for (const item of queue) if (item.id) uploads.set(item.id, item.data);
      queue.length = 0;
      return uploads;
    },
    run(id: string, command: string | Buffer) {
      const data = typeof command === "string" ? Buffer.from(command) : command;
      if (pending + data.length > 10 << 20) return false;
      enqueue(id, data);
      return true;
    },
    cancel(id: string) {
      const index = queue.findIndex(item => item.id === id && item.offset === 0);
      if (index >= 0) {
        pending -= queue[index]!.data.length;
        queue.splice(index, 1);
        return;
      }
      // A partially written message must finish before another can start.
      enqueue("", Buffer.from(JSON.stringify({ type: "cancel", id })));
    },
  };
}

export function registerGguf(app: FastifyInstance, path: string | z.input<typeof trust> | undefined = process.env.MYCELLIOS_GGUF_TRUST) {
  if (!path) return;
  const config = trust.parse(typeof path === "string" ? JSON.parse(readFileSync(path, "utf8")) : path);
  const key = createPublicKey(config.publicKey);
  if (key.asymmetricKeyType !== "ed25519" || config.museAlias === "qwen4-35b-a3b") throw new Error("invalid_gguf_trust");
  const salt = randomBytes(32);
  let node: WebSocket | undefined;
  let writer: ReturnType<typeof commandWriter> | undefined;
  let available: Model[] = [];
  let conversationCache = false;
  let vision = false;
  let session: string | undefined;
  let expiry: NodeJS.Timeout | undefined;
  let uploads = new Map<string, Buffer>();
  const jobs = new Map<string, { received: number; write(data: Buffer): void; end(status: number): void }>();

  function expire() {
    clearTimeout(expiry);
    expiry = undefined;
    session = undefined;
    uploads.clear();
    for (const job of jobs.values()) job.end(503);
    jobs.clear();
  }
  app.addHook("preClose", async () => { expire(); node?.terminate(); });
  app.get("/gguf/connect", { websocket: true }, (socket, req) => {
    if (!local(req) || req.headers.origin) return socket.terminate();
    const nonce = randomBytes(32).toString("hex");
    let seen = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - seen > (socket === node ? 16000 : 5000)) socket.terminate();
      else socket.ping();
    }, 3000);
    socket.once("close", () => {
      clearInterval(timer);
      if (socket !== node) return;
      node = undefined;
      for (const [id, data] of writer!.unfinished()) uploads.set(id, data);
      writer = undefined;
      available = [];
      // Keep the original HTTP responses open only for a resumable worker.
      if (session && jobs.size) expiry = setTimeout(expire, reconnectGraceMs).unref();
      else expire();
    });
    socket.on("error", () => socket.terminate());
    socket.on("message", raw => {
      try {
        const msg = event.parse(JSON.parse(raw.toString()));
        if (msg.type === "register") {
          if (node || !verify(null, proof(nonce, config.manifestSha256, msg.session), key, Buffer.from(msg.signature, "base64")))
            return socket.terminate();
          if (session !== msg.session) expire();
          clearTimeout(expiry);
          expiry = undefined;
          session = msg.session;
          node = socket;
          writer = commandWriter(socket);
          // Only the same signed process may continue an old stream. No run is resent.
          if (session) writer.run("", JSON.stringify({ type: "resume",
            jobs: Array.from(jobs, ([id, job]) => ({ id, received: job.received }))
              .filter(job => !uploads.has(job.id)) }));
        } else if (node !== socket) socket.terminate();
        else if (msg.type === "health") {
          seen = Date.now();
          available = msg.models;
          vision = msg.vision === true;
          conversationCache = msg.conversationCache === true;
          // The backend probe is asynchronous. Do not upload before it completes.
          for (const [id, command] of uploads) {
            if (jobs.has(id) && !writer!.run(id, command)) {
              const job = jobs.get(id);
              jobs.delete(id);
              job?.end(429);
            }
          }
          uploads.clear();
        } else if (msg.type === "data") jobs.get(msg.id)?.write(Buffer.from(msg.data, "base64"));
        else {
          const job = jobs.get(msg.id);
          jobs.delete(msg.id);
          job?.end(msg.status);
          if (session) writer?.run("", JSON.stringify({ type: "ack", id: msg.id }));
        }
      } catch { socket.terminate(); }
    });
    socket.send(JSON.stringify({ type: "challenge", nonce, resume: true }));
  });

  function owner(req: FastifyRequest) {
    const token = /^Bearer (\S{32,})$/.exec(req.headers.authorization ?? "")?.[1];
    if (!token || !local(req) || req.headers.origin) return;
    const account = /^([0-9a-f]{64})[.]([0-9a-f]{64})$/.exec(token);
    if (config.accountSecret && account) {
      const expected = createHmac("sha256", config.accountSecret).update("bearer:" + account[1]).digest();
      if (!timingSafeEqual(expected, Buffer.from(account[2]!, "hex"))) return;
      return createHmac("sha256", salt).update("account:" + account[1]).digest("hex");
    }
    const hash = createHash("sha256").update(token).digest("hex");
    return config.clientDigests.includes(hash) ? createHmac("sha256", salt).update(hash).digest("hex") : undefined;
  }
  function forward(op: "chat" | "apply-template" | "tokenize" | "props") {
    return (req: FastifyRequest, reply: FastifyReply) => {
      const client = owner(req);
      if (!client) return reply.code(401).send();
      const socket = node;
      const outbound = writer;
      const raw = req.body as Record<string, unknown> | undefined;
      const alias = raw?.model;
      const parsed = modelId.safeParse(op === "props" || op === "tokenize" || (alias && alias === config.museAlias) ? "muse" : alias);
      if (!parsed.success) return reply.code(400).send();
      const model = parsed.data;
      if (!socket || !outbound || !available.includes(model)) return reply.code(503).send();
      if (jobs.size >= 48 || socket.bufferedAmount > 10 << 20) return reply.code(429).send();
      let body = req.body;
      let conversation: string | undefined;
      if (op === "chat" || op === "apply-template") {
        const { prompt_cache_key, ...options } = raw ?? {};
        if (prompt_cache_key !== undefined) {
          const hint = digest.safeParse(prompt_cache_key);
          if (!conversationCache || op !== "chat" || model !== "muse" || !hint.success) return reply.code(400).send();
          conversation = createHmac("sha256", salt).update(client + ":" + hint.data).digest("hex");
        }
        const result = chat.safeParse({ ...options, model });
        if (!result.success || (!vision && imageCount(result.data.messages))) return reply.code(400).send();
        body = result.data;
      }
      const id = randomUUID();
      const output = new PassThrough();
      let started = false;
      const cancel = () => {
        uploads.delete(id);
        if (jobs.delete(id)) writer?.cancel(id);
      };
      reply.raw.once("close", cancel);
      reply.header("Cache-Control", "no-store");
      jobs.set(id, {
        received: 0,
        write(data) {
          this.received++;
          if (!started) {
            started = true;
            reply.type(op === "chat" && raw?.stream ? "text/event-stream" : "application/json").send(output);
          }
          if (output.writableLength > 2 << 20) {
            cancel();
            output.destroy(new Error("slow_client"));
          } else output.write(data);
        },
        end(status) {
          if (!started) reply.code(status === 200 ? 502 : status).send();
          else if (status !== 200) output.destroy(new Error("incomplete_response"));
          else output.end();
        },
      });
      if (!outbound.run(id, JSON.stringify({ type: "run", id, owner: client, conversation, model, op, body }))) {
        jobs.delete(id);
        return reply.code(429).send();
      }
    };
  }
  for (const prefix of ["/gguf", "/gguf/inference"]) {
    app.get(prefix + "/v1/models", (req, reply) => {
      if (!owner(req)) return reply.code(401).send();
      return { object: "list", data: available.map(id => ({ id, object: "model", context_length: contextFor(id, vision),
        ...(id === "muse" && vision ? { vision: true } : {}),
        ...(id === "muse" && conversationCache ? { conversation_cache: true } : {}) })) };
    });
    app.get(prefix + "/health", (req, reply) => {
      if (!owner(req)) return reply.code(401).send();
      return reply.code(available.length ? 200 : 503).send({ models: available });
    });
    app.get(prefix + "/props", forward("props"));
    const options = { bodyLimit: 8 << 20 };
    app.post(prefix + "/apply-template", options, forward("apply-template"));
    app.post(prefix + "/tokenize", options, forward("tokenize"));
    app.post(prefix + "/v1/chat/completions", options, forward("chat"));
  }
}
