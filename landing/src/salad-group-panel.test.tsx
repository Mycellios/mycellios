import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SaladGroupPreview } from "../../src/contracts/salad-group";
import { PanelI18nProvider } from "./i18n/panel-i18n";
import { SaladGroupFacts, SaladGroupPanel, canApprove, changeGroup, saladLinkCode } from "./SaladGroupPanel";

const code = "A".repeat(160);
const preview: SaladGroupPreview = {
  grantId: "grant-private-id", groupId: "group-private-id", organization: "growers", project: "personal", name: "batch-3",
  version: 2, imageDigest: "sha256:" + "0".repeat(64), operatorFingerprint: "sha256:" + "1".repeat(56) + "aa0bcdef",
  maxNodes: 3, expiresAt: 1000,
};

afterEach(() => vi.unstubAllGlobals());

describe("personal Salad group review", () => {
  it.each(["approve", "revoke"] as const)("reads status once after an ambiguous %s without replay", async (operation) => {
    const current = { status: operation === "approve" ? "approved" : "revoked", members: [] };
    const fetch = vi.fn()
      .mockRejectedValueOnce(new Error("Response lost"))
      .mockResolvedValueOnce(Response.json(current));
    vi.stubGlobal("fetch", fetch);
    const reconcile = vi.fn();
    const signal = new AbortController().signal;
    expect(await changeGroup(operation, "test-session", { method: "POST", signal }, reconcile)).toEqual(current);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls.map(([url, init]) => [url, init.method ?? "GET"])).toEqual([
      ["/v1/nodes/salad-group/" + operation, "POST"], ["/v1/nodes/salad-group", "GET"],
    ]);
  });

  it("drops the old account request without reading back with its session after cancellation", async () => {
    const controller = new AbortController();
    const fetch = vi.fn(async () => {
      controller.abort();
      throw new Error("Cancelled");
    });
    vi.stubGlobal("fetch", fetch);
    const reconcile = vi.fn();
    await expect(changeGroup("approve", "old-session", { method: "POST", signal: controller.signal }, reconcile))
      .rejects.toThrow("Cancelled");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(reconcile).not.toHaveBeenCalled();
  });

  it("recognizes only a bounded invitation in a dedicated fragment", () => {
    expect(saladLinkCode("#salad=" + code)).toBe(code);
    for (const hash of ["", "#access_token=value", "#salad=bad", "#salad=" + "a".repeat(2401),
      "#salad=" + code + "&access_token=value", "#error=denied&salad=" + code]) {
      expect(saladLinkCode(hash)).toBeNull();
    }
  });

  it("requires an exact lowercase suffix and rejects confirmation at expiry", () => {
    expect(canApprove(preview, "aa0bcdef", 999)).toBe(true);
    for (const input of ["", "AA0BCDEF", "ba0bcdef", "aa0bcde", "0aa0bcdef"]) {
      expect(canApprove(preview, input, 999)).toBe(false);
    }
    expect(canApprove(preview, "aa0bcdef", 1000)).toBe(false);
  });

  it.each(["es", "en"] as const)("reveals only the public group description in %s", (locale) => {
    const html = renderToStaticMarkup(<PanelI18nProvider locale={locale} persist={false}>
      <SaladGroupFacts group={preview} />
    </PanelI18nProvider>);
    for (const value of [preview.organization, preview.project, preview.name, preview.operatorFingerprint]) {
      expect(html).toContain(value);
    }
    expect(html).toContain(locale === "es" ? "Huella de la clave" : "Operator key fingerprint");
    expect(html).not.toContain(preview.grantId);
    expect(html).not.toContain(preview.groupId);
  });

  it("offers only sign-in when signed out", () => {
    const html = renderToStaticMarkup(<SaladGroupPanel session={null} onSignIn={() => undefined} />);
    expect(html).toContain("Sign in to manage your group");
    expect(html).not.toContain("<form");
    expect(html).not.toContain('type="submit"');
  });
});
