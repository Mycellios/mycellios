import { describe, expect, it, vi } from "vitest";
import { readManagedProviderConfig } from "../src/core/managed-provider-config.js";
import { ManagedAntseedText } from "../src/coordinator/managed-antseed-text.js";
import { FREE_ROUTE_ID, freeRouteModel } from "../src/coordinator/managed-free-offers.js";
import { ManagedTextRouter, type ManagedTextBackend } from "../src/coordinator/managed-text-router.js";
import { antseedFixture, operatorSecret } from "./fixtures/managed-antseed.js";

const request = { model: FREE_ROUTE_ID, messages: [{ role: "user", content: "hello" }] };
function source(id: string) {
  const quote = vi.fn((body: typeof request & { max_tokens?: number }, _account?: string) => ({
    body, maximumUsd: "0", maximumMicrounits: 0, expiresAt: Date.now() + 60_000,
    run: async () => ({ response: {}, receiptId: id, usd: "0", inputTokens: 1, outputTokens: 1 }),
  }));
  const backend: ManagedTextBackend = { id, ensureFresh: async () => {}, catalog: () => [freeRouteModel([id], 0)!], quote };
  return { backend, quote };
}

describe("Mycellios Free belongs to the distributed network for registered accounts", () => {
  it.each(["antseed", "antseed-gateway", "openrouter"])("never serves the Free alias from %s to a registered account", (id) => {
    const external = source(id);
    const alone = new ManagedTextRouter([external.backend]);
    expect(alone.catalog()).toEqual([]);
    expect(() => alone.quote(request)).toThrow("managed_model_unavailable");
    expect(() => alone.quoteForAccount(request, "user-1")).toThrow("managed_model_unavailable");
    const mapped = new ManagedTextRouter([external.backend], [{ id: FREE_ROUTE_ID, backend: id, model: FREE_ROUTE_ID }]);
    expect(mapped.catalog()).toEqual([]);
    expect(() => mapped.quoteForAccount(request, "user-1")).toThrow("managed_model_unavailable");
    const renamed = new ManagedTextRouter([external.backend], [{ id: "mycellios/managed/other", backend: id, model: FREE_ROUTE_ID }]);
    expect(renamed.catalog()).toEqual([]);
    expect(external.quote).not.toHaveBeenCalled();
  });
  it("serves registered accounts from native capacity beside external sources and hands over the account", () => {
    const external = source("antseed"), native = source("free-native");
    const router = new ManagedTextRouter([external.backend, native.backend]);
    expect(router.catalog().map((m) => m.id)).toEqual([FREE_ROUTE_ID]);
    expect(router.quoteForAccount(request, "user-1").provider).toBe("free-native");
    expect(native.quote).toHaveBeenCalledWith(request, "user-1");
    expect(external.quote).not.toHaveBeenCalled();
  });
  it("serves web guests from the AntSeed pool alone, never from native capacity", () => {
    const external = source("antseed"), native = source("free-native");
    const router = new ManagedTextRouter([external.backend, native.backend]);
    expect(router.catalog().map((m) => m.id)).toEqual([FREE_ROUTE_ID]);
    expect(router.quoteForAccount(request, "guest:one").provider).toBe("antseed");
    expect(external.quote).toHaveBeenCalledWith(request, "guest:one");
    expect(native.quote).not.toHaveBeenCalled();
    // An operator mapping cannot redirect guests either: the automatic pool entry is used.
    const mapped = new ManagedTextRouter([external.backend, native.backend],
      [{ id: FREE_ROUTE_ID, backend: "antseed", model: FREE_ROUTE_ID }]);
    expect(mapped.quoteForAccount(request, "guest:one").provider).toBe("antseed");
    expect(() => mapped.quoteForAccount(request, "user-1")).toThrow("managed_model_unavailable");
  });
  it("leaves guests without a route when only native capacity exists", () => {
    const native = source("free-native");
    const router = new ManagedTextRouter([native.backend]);
    expect(() => router.quoteForAccount(request, "guest:one")).toThrow("managed_model_unavailable");
    expect(native.quote).not.toHaveBeenCalled();
  });
  it("keeps the guest-only AntSeed Free alias at exact zero and refuses registered accounts", async () => {
    const f = antseedFixture({ free: true });
    const adapter = new ManagedAntseedText(operatorSecret, ["*"], f.transport, 0);
    await adapter.ensureFresh();
    expect(adapter.quote(request, "guest:one")).toMatchObject({ maximumUsd: "0", maximumMicrounits: 0 });
    expect(() => adapter.quote(request, "user-1")).toThrow("managed_model_unavailable");
  });
  it("sends no free probe and publishes no Free alias from AntSeed when GuestChat is not configured", async () => {
    const f = antseedFixture({ free: true });
    const adapter = new ManagedAntseedText(operatorSecret, ["*"], f.transport, 0);
    adapter.guestFreeAlias = false;
    await adapter.ensureFresh();
    await new Promise<void>((r) => setImmediate(r));
    expect(adapter.catalog().map((m) => m.id)).not.toContain(FREE_ROUTE_ID);
    expect(() => adapter.quote(request)).toThrow("managed_model_unavailable");
    expect(f.posts()).toHaveLength(0);
  });
  it("needs no third-party key for a native-only deployment", () => {
    const config = readManagedProviderConfig({
      MYCELLIOS_MANAGED_PROVIDER_ENABLED: "true",
      MYCELLIOS_MANAGED_UPSTREAM: "native",
      MYCELLIOS_MANAGED_REQUEST_LIMIT_MICROUNITS: "1",
      MYCELLIOS_MANAGED_DAILY_LIMIT_MICROUNITS: "1",
    });
    expect(config).toMatchObject({ upstream: "native" });
    expect(config).not.toHaveProperty("antseedControlSecret");
  });
});
