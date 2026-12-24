import { describe, expect, it } from "vitest";
import { ENGINE_PATHS } from "../../../src/contracts/engine-pages";
import { resolveLandingSurface } from "../routing";
import { INDEXABLE_SEO_PATHS, LANDING_SEO_PATHS, seoPageForPath } from "../seo";
import { ApiResponseError } from "../api-access";
import { definitiveExecutionFailure, missingReceipt, testRoute } from "./Playground";

describe("Engine console", () => {
  it.each(ENGINE_PATHS)("keeps %s out of public discovery", path => {
    expect(resolveLandingSurface(path, "")).toBe("engine");
    expect(LANDING_SEO_PATHS).toContain(path);
    expect(INDEXABLE_SEO_PATHS).not.toContain(path);
    expect(seoPageForPath(path).robots).toContain("noindex");
    expect(seoPageForPath(path).canonicalPath).toBe(path);
  });
  it("unlocks missing receipts only on status checks and keeps transport failures pending", () => {
    const missing = new ApiResponseError("Missing receipt", 400, "managed_receipt_missing");
    expect(missingReceipt(true, missing)).toBe(true);
    expect(missingReceipt(false, missing)).toBe(false);
    expect(missingReceipt(true, new Error("Connection lost"))).toBe(false);
  });
  it("clears a definitive direct failure only on execution and preserves uncertain responses", () => {
    const unavailable = new ApiResponseError("Unavailable", 503, "managed_direct_unavailable");
    expect(definitiveExecutionFailure(false, unavailable)).toBe(true);
    expect(definitiveExecutionFailure(true, unavailable)).toBe(false);
    expect(definitiveExecutionFailure(false, new Error("Connection lost"))).toBe(false);
    expect(definitiveExecutionFailure(false, new ApiResponseError("Unavailable", 503, "managed_upstream_unavailable"))).toBe(false);
  });
  it("keeps public and operator routes separate", () => {
    expect(resolveLandingSurface("/network", "")).toBe("network");
    expect(resolveLandingSurface("/network", "?view=globe")).toBe("network");
    expect(resolveLandingSurface("/dashboard", "?view=nodes")).toBe("panel");
  });
  it("requires a quote for managed chat and excludes unavailable or incompatible models", () => {
    const managed = { id: "mycellios/managed/test", task: "chat" };
    expect(testRoute(managed)).toBe("managed");
    expect(testRoute({ ...managed, available: false })).toBeNull();
    const network = { id: "test", processing: "network" };
    expect(testRoute(network)).toBe("native");
    expect(testRoute({ ...network, experimental: true })).toBeNull();
    expect(testRoute({ ...network, id: "embedding" })).toBeNull();
    expect(testRoute({ ...network, task: "speech" })).toBeNull();
    expect(testRoute({ id: "unknown" })).toBeNull();
  });
});
