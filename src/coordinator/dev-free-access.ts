import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { FREE_ROUTE_ID } from "./managed-free-offers.js";
import { failure, handleManagedChat, parseManagedText, type TextGateway } from "./managed-provider-routes.js";
import { DEV_KEY_PREFIX, type SupabaseAuthService } from "./supabase-auth.js";

const issue = z.object({ name: z.literal("Mycellios Agent") }).strict();
const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");
const invalid = (reply: FastifyReply) => reply.code(401).send({ error: { code: "invalid_dev_credential" } });
const denied = (reply: FastifyReply) => reply.code(403).send({ error: { code: "dev_free_only" } });

/** Terminal pre-handler. Neither credential ever creates a general API principal. */
export class DevFreeAccess {
  private readonly keys = new Map<string, { account: string; expiresAt: number; id: string }>();

  constructor(private readonly auth: SupabaseAuthService, private readonly gateway: TextGateway) {}

  async handle(token: string, request: FastifyRequest, reply: FastifyReply) {
    reply.header("cache-control", "no-store");
    const route = request.method + " " + request.url;
    if (!token.startsWith(DEV_KEY_PREFIX)) {
      const revoke = /^DELETE \/v1\/api-keys\/([a-f0-9-]{36})$/.exec(route);
      if (!revoke && (route !== "POST /v1/api-keys" || !issue.safeParse(request.body).success)) return denied(reply);
      const identity = await this.auth.authenticateDev(token).catch(() => null);
      if (!identity) return invalid(reply);
      let count = 0;
      for (const [digest, key] of this.keys) {
        if (key.expiresAt <= Date.now()) this.keys.delete(digest);
        else if (key.account === identity.account) {
          if (revoke && key.id === revoke[1]) this.keys.delete(digest);
          count++;
        }
      }
      if (revoke) return reply.code(204).send();
      if (count >= 10 || this.keys.size >= 2000) return reply.code(429).send({ error: { code: "dev_key_limit" } });
      const id = randomUUID(), secret = DEV_KEY_PREFIX + randomBytes(32).toString("base64url");
      this.keys.set(hash(secret), { ...identity, id });
      return reply.code(201).send({ id, secret });
    }

    const key = this.keys.get(hash(token));
    if (!key || key.expiresAt <= Date.now()) return invalid(reply);
    try {
      if (route === "GET /v1/models") {
        const data = (await this.gateway.catalog(true)).filter(m => m.id === FREE_ROUTE_ID && m.modality === "text"
          && m.processing === "external" && m.pricing.input === "0" && m.pricing.output === "0"
          && (m.pricing.request === undefined || m.pricing.request === "0"))
          .map(({ aliases: _, ...model }) => ({ ...model, task: "chat", available: true, creditEligible: true }));
        return reply.send({ object: "list", data });
      }
      if (route !== "POST /v1/managed/quote" && route !== "POST /v1/chat/completions") return denied(reply);
      const body = parseManagedText(request.body);
      if (body.model !== FREE_ROUTE_ID) return denied(reply);
      if (route === "POST /v1/managed/quote") {
        const quote = await this.gateway.quote(key.account, body);
        if (quote.maximumMicrounits !== 0) return denied(reply);
        return reply.send(quote);
      }
      request.headers["x-mycellios-max-credit-microunits"] = "0";
      return await handleManagedChat(request, reply, this.gateway, { userId: key.account, apiKeyId: null });
    } catch (error) { return failure(reply, error); }
  }
}
