import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { ManagedGateway } from "../src/coordinator/managed-gateway.js";
import { handleManagedChat, type TextGateway } from "../src/coordinator/managed-provider-routes.js";
import { ManagedTextRouter } from "../src/coordinator/managed-text-router.js";
import { vastBackend } from "../src/coordinator/managed-vast.js";

// Installed Agent clients match these exact sentences before they try the owner's backup model.
const spending = "Mycellios reached its spending limit. No request was submitted.";
const unavailable = "The model provider is temporarily unavailable. No request was submitted.";
const request = { model: "mycellios/managed/vast/muse", messages: [{ role: "user", content: "Hello" }], max_tokens: 10 };

async function ask(gateway: TextGateway, stream: boolean) {
  const app = Fastify();
  app.post("/", (req, reply) => handleManagedChat(req, reply, gateway, { userId: "alice", apiKeyId: null }));
  try {
    const response = await app.inject({ method: "POST", url: "/", payload: { ...request, stream },
      headers: { "idempotency-key": "refusal-key", "x-mycellios-funding": "contribution-credits" } });
    const events = response.body.split("\n\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
    const sse = String(response.headers["content-type"]).startsWith("text/event-stream");
    return { status: response.statusCode, error: sse ? events.at(-1).error : response.json().error };
  } finally { await app.close(); }
}

function setup(options: {
  quote?: Error; reserve?: Error; execute?: Error; release?: Error; post?: () => Response;
  maximum?: number; storedByAnother?: boolean;
} = {}) {
  let reserved = false, failingReserve = false;
  const purchases = {
    assertAdmitting: async () => {},
    assertFreeAllowance: async () => {},
    find: async () => reserved || (options.storedByAnother && failingReserve)
      ? { usage_id: "usage", request_digest: "other", state: "submitted" } : null,
    reserve: async () => { if (options.reserve) { failingReserve = true; throw options.reserve; } reserved = true; },
    claim: async () => true,
    release: vi.fn(async () => { if (options.release) throw options.release; }),
    uncertain: vi.fn(async () => {}),
  };
  const usage = { beginUsage: async () => ({ id: "usage" }), completeUsage: vi.fn(), failUsage: vi.fn() };
  const vast = options.post && vastBackend({ port: 19130, secret: "a".repeat(64) }, { accepted: async () => true },
    async (_url, init) => init.method ? options.post!()
      : Response.json({ data: [{ id: "muse", context_length: 573440 }] }));
  const provider = vast ? new ManagedTextRouter([vast]) : {
    provider: "fixture", ensureFresh: async () => {}, catalog: () => [],
    quote: () => {
      if (options.quote) throw options.quote;
      return { maximumUsd: options.maximum === 0 ? "0" : "0.001", maximumMicrounits: options.maximum ?? 10, expiresAt: Date.now() + 60_000, body: {} };
    },
    execute: async (_quote: unknown, chunk?: (value: Record<string, unknown>) => void) => {
      if (options.execute && "partial" in options.execute) chunk?.({ choices: [{ delta: { content: "Hel" } }] });
      throw options.execute;
    },
  };
  const gateway = new ManagedGateway({ transaction: (run: () => unknown) => run() } as never,
    purchases as never, usage, provider as never, 1000) as unknown as TextGateway;
  return { gateway, purchases, usage };
}

describe("safe managed refusals", () => {
  it.each([false, true])("names the operator spending limit hit at admission (stream=%s)", async stream => {
    const { gateway, purchases } = setup({ reserve: new Error("managed_operator_budget_exceeded") });
    expect((await ask(gateway, stream)).error).toEqual({ code: "managed_operator_budget_exceeded", message: spending });
    expect(purchases.release).not.toHaveBeenCalled();
  });

  it("names the operator request ceiling refused at quote time", async () => {
    expect(await ask(setup({ maximum: 1001 }).gateway, true))
      .toEqual({ status: 400, error: { code: "managed_operator_budget_exceeded", message: spending } });
  });

  it.each(["managed_vast_queue_busy", "managed_model_unavailable", "managed_vast_catalog_unavailable",
    "managed_upstream_unavailable", "managed_provider_safety_stop"])("reports %s before submission as unavailable", async code => {
    expect((await ask(setup({ quote: new Error(code) }).gateway, false)).error).toEqual({ code, message: unavailable });
    for (const stream of [false, true])
      expect((await ask(setup({ reserve: new Error(code) }).gateway, stream)).error).toEqual({ code, message: unavailable });
  });

  it.each(["managed_vast_consent_required", "managed_user_budget_exceeded", "managed_free_daily_limit_reached",
    "insufficient_contribution_credits", "managed_price_changed", "managed_idempotency_conflict",
    "managed_request_too_large", "connection lost"])("never offers a backup for %s", async message => {
    for (const stream of [false, true]) {
      const { error } = await ask(setup({ reserve: new Error(message) }).gateway, stream);
      expect([spending, unavailable]).not.toContain(error.message);
    }
  });

  it.each(["stored", "unreadable"])("suppresses a quote refusal if a concurrent purchase is %s", async state => {
    const { gateway, purchases } = setup({ quote: new Error("managed_operator_budget_exceeded") });
    const find = vi.spyOn(purchases, "find").mockResolvedValueOnce(null);
    if (state === "stored") find.mockResolvedValueOnce({ usage_id: "other", request_digest: "other", state: "submitted" });
    else find.mockRejectedValueOnce(new Error("database lost"));
    expect((await ask(gateway, true)).error.message).not.toBe(spending);
    expect(find).toHaveBeenCalledTimes(2);
  });

  it("claims nothing about a key that a concurrent attempt already stored", async () => {
    const { gateway } = setup({ reserve: new Error("managed_operator_budget_exceeded"), storedByAnother: true });
    expect((await ask(gateway, true)).error.message).not.toBe(spending);
  });

  it.each([401, 403, 429])("offers a backup once an HTTP %s refusal is released", async status => {
    for (const stream of [false, true]) {
      const { gateway, purchases, usage } = setup({ post: () => new Response(null, { status }) });
      expect((await ask(gateway, stream)).error).toEqual({ code: "managed_request_refused", message: unavailable });
      expect(purchases.release).toHaveBeenCalledOnce();
      expect(usage.failUsage).toHaveBeenCalledOnce();
    }
  });

  it.each([400, 413])("keeps the request's own error after an HTTP %s refusal", async status => {
    for (const stream of [false, true])
      expect((await ask(setup({ post: () => new Response(null, { status }) }).gateway, stream)).error.message)
        .not.toBe(unavailable);
  });

  it("offers no backup when the refused hold cannot be released", async () => {
    const { gateway } = setup({ post: () => new Response(null, { status: 429 }), release: new Error("database lost") });
    expect((await ask(gateway, true)).error).toEqual({ code: "managed_request_failed",
      message: "Mycellios could not complete this request." });
  });

  it("keeps a submitted request with an unknown outcome pending", async () => {
    for (const post of [() => { throw new TypeError("connection lost"); }, () => new Response(null, { status: 500 })]) {
      const { gateway, purchases } = setup({ post });
      expect((await ask(gateway, true)).error.code).toBe("managed_pending_reconciliation");
      expect(purchases.release).not.toHaveBeenCalled();
    }
  });

  it("keeps the free tier refusal when an unpaid request is throttled", async () => {
    const execute = Object.assign(new Error("managed_free_tier_exhausted"), { notSubmitted: true, status: 429 });
    const { error } = await ask(setup({ execute, maximum: 0 }).gateway, true);
    expect(error.code).toBe("managed_free_tier_exhausted");
    expect(error.message).not.toBe(unavailable);
  });

  it("ignores a provider-supplied marker on an unrelated failure", async () => {
    const quote = Object.assign(new Error("vendor diagnostic"), { safeRefusal: "unavailable" });
    expect((await ask(setup({ quote }).gateway, false)).error.message).not.toBe(unavailable);
  });

  it("never invites a restart after partial output", async () => {
    const refusal = Object.assign(new Error("managed_model_unavailable"), { notSubmitted: true, partial: true });
    expect((await ask(setup({ execute: refusal }).gateway, true)).error.message).not.toBe(unavailable);
  });
});
