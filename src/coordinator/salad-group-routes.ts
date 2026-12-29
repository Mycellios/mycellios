import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodType } from "zod";
import {
  saladApproveInput, saladReviewInput, saladRevokeInput, saladStatusEnvelope, saladSyncEnvelope,
} from "../contracts/salad-group.js";
import { SaladGroupError } from "./salad-group-signatures.js";
import type { SaladGroupStore } from "./salad-group-store.js";

const accountPath = "/v1/nodes/salad-group";
const operatorPath = "/internal/v1/nodes/salad-group";
export const signedGroupPaths = [operatorPath + "/status", operatorPath + "/sync"];

function input<T>(schema: ZodType<T>, request: FastifyRequest): T {
  const parsed = schema.safeParse(request.body);
  if (!parsed.success) throw new SaladGroupError("salad_group_invalid_request");
  return parsed.data;
}

async function respond(reply: FastifyReply, action: () => Promise<unknown>) {
  reply.header("Cache-Control", "no-store");
  try {
    const result = await action();
    return reply.type("application/json").send(result);
  } catch (error) {
    if (!(error instanceof SaladGroupError)) throw error;
    return reply.code(error.status).send({ error: { code: error.code } });
  }
}

export function registerSaladGroupRoutes(app: FastifyInstance, store: SaladGroupStore,
  accountId: (request: FastifyRequest) => string | null) {
  function owner(request: FastifyRequest) {
    const account = accountId(request);
    if (!account) throw new SaladGroupError("account_session_required", 403);
    return account;
  }
  const options = { bodyLimit: 4096, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } };
  app.get(accountPath, options, (request, reply) =>
    respond(reply, () => store.get(owner(request))));
  app.post(accountPath + "/review", options, (request, reply) =>
    respond(reply, () => store.review(owner(request), input(saladReviewInput, request).code)));
  app.post(accountPath + "/approve", options, (request, reply) => respond(reply, () => {
    const account = owner(request);
    const { code, confirmation } = input(saladApproveInput, request);
    return store.approve(account, code, confirmation);
  }));
  app.post(accountPath + "/revoke", options, (request, reply) =>
    respond(reply, () => store.revoke(owner(request), input(saladRevokeInput, request).grantId)));

  // The operator supplies only the approved key's signature. Never forward user credentials.
  app.post(operatorPath + "/status", options, (request, reply) =>
    respond(reply, () => store.status(input(saladStatusEnvelope, request))));
  app.post(operatorPath + "/sync", { ...options, bodyLimit: 8192 }, (request, reply) =>
    respond(reply, () => store.sync(input(saladSyncEnvelope, request))));
}
