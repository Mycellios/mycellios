import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { SupabaseAuthService } from "../src/coordinator/supabase-auth.js";
import { createCoordinator, type CoordinatorRuntime } from "../src/coordinator/server.js";
import * as provider from "../src/coordinator/managed-provider.js";
import { ManagedGateway } from "../src/coordinator/managed-gateway.js";
import { freeRouteModel, FREE_ROUTE_ID } from "../src/coordinator/managed-free-offers.js";
import { ApiAccessManager } from "../src/coordinator/api-access.js";

const issuer = "https://issuer.example.test/auth/v1";
const client = "6704e1e2-4e72-4f30-b148-80bdb823f6d6";
const token = (extra = {}) => "header." + Buffer.from(JSON.stringify({
  sub: "user", iss: issuer, client_id: client, exp: Math.floor(Date.now()/1000) + 300, ...extra,
})).toString("base64url") + ".signature";
const session = token();
const create = { name: "Mycellios Agent" };
const body = { model: FREE_ROUTE_ID, messages: [{ role: "user", content: "Hello" }] };
const free = freeRouteModel([{}], 0)!;
afterEach(() => { vi.restoreAllMocks(); });

async function setup(enabled = true) {
  const lookup = vi.fn(async () => Response.json({ sub: "user", email_verified: true, role: "admin" }));
  const auth = new SupabaseAuthService("https://supabase.example.test", "fixture", lookup, [client], issuer);
  const quote = vi.fn().mockResolvedValue({ maximumMicrounits: 0, token: "quote" });
  const execute = vi.fn().mockResolvedValue({ status: "completed", response: { model: free.id, choices: [] } });
  const catalog = vi.fn(async (refresh = false) => !refresh ? [] : [free, { ...free, id: "native" }, { ...free, pricing: { ...free.pricing, input: "0.01" } }]);
  vi.spyOn(provider, "initializeManagedProvider").mockResolvedValue({
    textGateway: { catalog, quote, execute, replayFor: async () => null },
    mount(app: CoordinatorRuntime["app"]) {
      app.post("/v1/managed/quote", async () => { throw new Error("unexpected general access"); });
    },
  } as never);
  const runtime = await createCoordinator({ host: "127.0.0.1", port: 0, databasePath: ":memory:", requestTimeoutMs: 1000,
    apiAccessEnabled: true, ...(enabled ? { devFreeEnabled: true } : {}) }, { logger: false, supabaseAuthService: auth });
  onTestFinished(() => runtime.close());
  const call = (bearer: string, method: "GET"|"POST"|"DELETE", url: string, payload?: object) =>
    runtime.app.inject({ method, url, ...(payload ? { payload } : {}), headers: {
      authorization: "Bearer " + bearer, "idempotency-key": "dev-request-1",
      "x-mycellios-funding": "contribution-credits", "x-mycellios-max-credit-microunits": "999",
    } });
  return { auth, lookup, call, quote, execute };
}

it("keeps Dev disabled by default even if listed as trusted", async () => {
  const { call, lookup, auth } = await setup(false);
  expect((await call(session, "POST", "/v1/api-keys", create)).statusCode).toBe(401);
  expect(await auth.authenticate(session)).toBeNull();
  expect(lookup).not.toHaveBeenCalled();
});

it("uses only pinned userinfo and rejects other clients, invalid sessions and mismatched subjects", async () => {
  const { auth, lookup } = await setup();
  for (const extra of [{ iss: "https://other.test" }, { client_id: "other" }, { exp: 0 }, { exp: null }])
    expect(await auth.authenticateDev(token(extra))).toBeNull();
  expect(lookup).not.toHaveBeenCalled();
  expect(await auth.authenticateDev(token({ sub: "other" }))).toBeNull();
  lookup.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await auth.authenticateDev(session)).toBeNull();
  expect(lookup).toHaveBeenCalledWith(issuer + "/oauth/userinfo", expect.objectContaining({
    redirect: "error", headers: { authorization: "Bearer " + session, accept: "application/json" },
  }));
});

it("isolates keys and only admits the free catalog, zero quote and bounded completion", async () => {
  const { call, auth, quote, execute } = await setup();
  const general = vi.spyOn(ApiAccessManager.prototype, "createKey");
  const lookup = vi.spyOn(ApiAccessManager.prototype, "authenticateKey");
  const account = vi.spyOn(ApiAccessManager.prototype, "getOrCreateAccount");
  expect((await call(session, "POST", "/v1/api-keys", { ...create, admin: true })).statusCode).toBe(403);
  const issued = await call(session, "POST", "/v1/api-keys", create);
  expect(issued.statusCode).toBe(201);
  const { id, secret } = issued.json();
  expect(secret).toMatch(/^myc_dev_/);
  expect(await auth.authenticate(secret)).toBeNull();
  for (const bearer of [session, secret]) {
    for (const path of ["/v1/auth/me", "/v1/account", "/v1/account/economy", "/v1/api-keys", "/v1/managed/models"])
      expect((await call(bearer, "GET", path)).statusCode).toBe(403);
    for (const path of ["/v1/managed/execute", "/v1/managed/reconcile", "/v1/managed/quote", "/v1/chat/completions"])
      expect((await call(bearer, "POST", path, { ...body, model: "mycellios/managed/paid" })).statusCode).toBe(403);
  }
  expect((await call(secret, "POST", "/v1/api-keys", create)).statusCode).toBe(403);
  expect((await call(session, "GET", "/v1/models")).statusCode).toBe(403);
  expect((await call(secret, "GET", "/v1/models")).json().data).toEqual([
    { ...free, task: "chat", available: true, creditEligible: true },
  ]);
  expect((await call(secret, "POST", "/v1/managed/quote", body)).json().maximumMicrounits).toBe(0);
  expect((await call(secret, "POST", "/v1/chat/completions", body)).json().model).toBe(free.id);
  expect(execute.mock.calls[0]?.[0]).toMatch(/^dev:[a-f0-9]{64}$/);
  expect(execute.mock.calls[0]?.[1]).toBeNull();
  const stream = await call(secret, "POST", "/v1/chat/completions", { ...body, stream: true });
  expect(stream.body).toContain("data: [DONE]");
  quote.mockResolvedValue({ maximumMicrounits: 1 });
  expect((await call(secret, "POST", "/v1/managed/quote", body)).statusCode).toBe(403);
  expect((await call(secret, "POST", "/v1/chat/completions", body)).statusCode).toBe(400);
  expect(execute).toHaveBeenCalledTimes(2);
  expect((await call(session, "DELETE", "/v1/api-keys/" + id)).statusCode).toBe(204);
  expect((await call(secret, "GET", "/v1/models")).statusCode).toBe(401);
  expect(general).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
  expect(account).not.toHaveBeenCalled();
});

it("binds revocation to the verified owner and expires keys with the session", async () => {
  const { call, lookup } = await setup();
  const { secret, id } = (await call(session, "POST", "/v1/api-keys", create)).json();
  lookup.mockResolvedValueOnce(Response.json({ sub: "another" }));
  expect((await call(token({ sub: "another" }), "DELETE", "/v1/api-keys/" + id)).statusCode).toBe(204);
  expect((await call(secret, "GET", "/v1/models")).statusCode).toBe(200);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301000);
  expect((await call(secret, "GET", "/v1/models")).statusCode).toBe(401);
  expect((await call(secret + "x", "GET", "/v1/models")).statusCode).toBe(401);
});

it("rejects a changed upstream price before reservation even when rounded microunits stay zero", async () => {
  const route = { model: free.id, backend: "antseed-gateway" };
  const offer = { provider: route.backend, maximumUsd: "0", maximumMicrounits: 0, expiresAt: Date.now()+50000,
    body: { route, max_tokens: 10 } };
  const quote = vi.fn().mockReturnValue(offer);
  const reserve = vi.fn();
  const gateway = new ManagedGateway({} as never, { find: vi.fn(), assertAdmitting: vi.fn(),
    assertFreeAllowance: vi.fn(), reserve } as never, {} as never,
    { quote, ensureFresh: vi.fn() } as never, 100);
  const accepted = await gateway.quote("dev:test", body);
  quote.mockReturnValue({ ...offer, maximumUsd: "0.000000000001" });
  await expect(gateway.execute("dev:test", null, "request-1", body, accepted.token)).rejects.toThrow("managed_model_unavailable");
  await expect(gateway.quote("dev:test", body)).rejects.toThrow("managed_model_unavailable");
  expect(reserve).not.toHaveBeenCalled();
});

it("waits for the Dev catalog refresh on a cold cache", async () => {
  let ready = false;
  const provider = {
    ensureFresh: async () => { await Promise.resolve(); ready = true; },
    catalog: () => ready ? [free] : [],
  };
  const gateway = new ManagedGateway({} as never, {} as never, {} as never, provider as never, 1);
  expect(await gateway.catalog(true)).toEqual([free]);
});
