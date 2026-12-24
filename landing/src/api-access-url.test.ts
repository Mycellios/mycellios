import { afterEach, describe, expect, it, vi } from "vitest";
import { apiRequest, apiRequestUrl, loadApiAccount } from "./api-access";

afterEach(() => vi.unstubAllGlobals());

describe("apiRequestUrl", () => {
  it("keeps authenticated routes below a /v1 API base", () => {
    expect(apiRequestUrl("/v1/account", "https://www.mycellios.com/v1"))
      .toBe("https://www.mycellios.com/v1/account");
  });

  it("resolves public routes beside a /v1 API base", () => {
    expect(apiRequestUrl("/public/v1/admin/operations", "https://www.mycellios.com/v1"))
      .toBe("/public/v1/admin/operations");
  });
});

describe("authenticated API requests", () => {
  it("allows queue time only for direct model execution and retains client cancellation", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const send = vi.fn(async (_url: string, _init: RequestInit) => Response.json({}));
    vi.stubGlobal("fetch", send);
    try {
      const controller = new AbortController();
      const init = { method: "POST", signal: controller.signal };
      await apiRequest("/v1/managed/execute", "access", init, undefined, { directQueue: true });
      expect(timeout).toHaveBeenLastCalledWith(25 * 60_000);
      expect(send.mock.calls[0]?.[1].headers).toMatchObject({ accept: "application/json; keepalive=1" });
      controller.abort();
      expect(send.mock.calls[0]?.[1].signal?.aborted).toBe(true);
      await apiRequest("/v1/managed/execute", "access", { method: "POST" });
      expect(timeout).toHaveBeenLastCalledWith(180_000);
      await apiRequest("/v1/managed/quote", "access", { method: "POST" }, undefined, { directQueue: true });
      expect(timeout).toHaveBeenLastCalledWith(30_000);
    } finally {
      timeout.mockRestore();
    }
  });
  it("recognizes a queue refusal after a JSON heartbeat", async () => {
    vi.stubGlobal("fetch", async () => new Response('\n{"statusCode":429,"error":{"code":"managed_free_tier_exhausted"}}'));
    await expect(apiRequest("/v1/managed/execute", "access", { method: "POST" }, undefined, { directQueue: true }))
      .rejects.toMatchObject({ status: 429, code: "managed_free_tier_exhausted" });
  });
  it("bounds account loading and reports a readable timeout", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new DOMException("Timed out", "TimeoutError"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(loadApiAccount("access")).rejects.toThrow("The API request timed out. Try again.");
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });
});
