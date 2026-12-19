import { createHash, createHmac, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type WebSocket from "ws";
import { z } from "zod";
import { chat, digest, event, modelId, profiles, proof, type Model } from "../contracts/standalone-gguf.js";

const trust = z.strictObject({
  publicKey: z.string(), manifestSha256: digest, clientDigests: z.array(digest).min(1),
  accountSecret: digest.optional(),
  museAlias: z.string().min(1).optional(),
});
const local = (request: FastifyRequest) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.raw.socket.remoteAddress ?? "");

export function registerGguf(app: FastifyInstance, path: string | z.input<typeof trust> | undefined = process.env.MYCELLIOS_GGUF_TRUST) {
  if (!path) return;
  const config = trust.parse(typeof path === "string" ? JSON.parse(readFileSync(path, "utf8")) : path);
  const key = createPublicKey(config.publicKey);
  if (key.asymmetricKeyType !== "ed25519" || config.museAlias === "qwen4-35b-a3b") throw new Error("invalid_gguf_trust");
  const salt = randomBytes(32);
  let node: WebSocket | undefined;
  let available: Model[] = [];
  const jobs = new Map<string, { write(data: Buffer): void; end(status: number): void }>();

  app.addHook("preClose", async () => { node?.terminate(); });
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
      available = [];
      for (const job of jobs.values()) job.end(503);
      jobs.clear();
    });
    socket.on("error", () => socket.terminate());
    socket.on("message", raw => {
      try {
        const msg = event.parse(JSON.parse(raw.toString()));
        if (msg.type === "register") {
          if (node || !verify(null, proof(nonce, config.manifestSha256), key, Buffer.from(msg.signature, "base64")))
            return socket.terminate();
          node = socket;
        } else if (node !== socket) socket.terminate();
        else if (msg.type === "health") {
          seen = Date.now();
          available = msg.models;
        } else if (msg.type === "data") jobs.get(msg.id)?.write(Buffer.from(msg.data, "base64"));
        else {
          const job = jobs.get(msg.id);
          jobs.delete(msg.id);
          job?.end(msg.status);
        }
      } catch { socket.terminate(); }
    });
    socket.send(JSON.stringify({ type: "challenge", nonce }));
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
      const raw = req.body as Record<string, unknown> | undefined;
      const alias = raw?.model;
      const parsed = modelId.safeParse(op === "props" || op === "tokenize" || (alias && alias === config.museAlias) ? "muse" : alias);
      if (!parsed.success) return reply.code(400).send();
      const model = parsed.data;
      if (!socket || !available.includes(model)) return reply.code(503).send();
      if (jobs.size >= 48 || socket.bufferedAmount > 10 << 20) return reply.code(429).send();
      let body = req.body;
      if (op === "chat" || op === "apply-template") {
        const result = chat.safeParse({ ...raw, model });
        if (!result.success) return reply.code(400).send();
        body = result.data;
      }
      const id = randomUUID();
      const output = new PassThrough();
      let started = false;
      const cancel = () => {
        if (jobs.delete(id) && socket.readyState === socket.OPEN) socket.send(JSON.stringify({ type: "cancel", id }));
      };
      reply.raw.once("close", cancel);
      reply.header("Cache-Control", "no-store");
      jobs.set(id, {
        write(data) {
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
      socket.send(JSON.stringify({ type: "run", id, owner: client, model, op, body }));
    };
  }
  for (const prefix of ["/gguf", "/gguf/inference"]) {
    app.get(prefix + "/v1/models", (req, reply) => {
      if (!owner(req)) return reply.code(401).send();
      return { object: "list", data: available.map(id => ({ id, object: "model", context_length: profiles[id].context })) };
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
