import { describe, expect, it } from "vitest";
import {
  PANEL_ROUTES,
  canInspectOperationalEvidence,
  normalizePanelView,
  panelLocation,
  panelRoute,
  panelViewFromLocation,
  resolveLandingSurface,
  retiredMarketingDestination,
  visiblePanelRoutes,
} from "./routing";

describe("panel information architecture", () => {
  it("requires an authenticated operational role for signed evidence", () => {
    expect(canInspectOperationalEvidence("viewer", "token")).toBe(false);
    expect(canInspectOperationalEvidence("operator", null)).toBe(false);
    expect(canInspectOperationalEvidence("operator", "token")).toBe(true);
    expect(canInspectOperationalEvidence("admin", "token")).toBe(true);
    expect(canInspectOperationalEvidence("owner", "token")).toBe(true);
  });
  it("defines every required product view with one primary action and a stable width", () => {
    const required = ["overview", "nodes", "network", "models", "jobs", "tests", "downloads"];
    expect(PANEL_ROUTES.filter((route) => required.includes(route.id)).map((route) => route.id)).toEqual(required);
    for (const id of required) {
      expect(panelRoute(id as Parameters<typeof panelRoute>[0]).primaryAction).not.toBe("");
      expect(["compact", "standard", "wide"]).toContain(panelRoute(id as Parameters<typeof panelRoute>[0]).width);
    }
  });

  it("keeps privileged surfaces out of unauthorized navigation", () => {
    const publicViews = visiblePanelRoutes("developer", "public").map((route) => route.id);
    const operatorViews = visiblePanelRoutes("developer", "operator").map((route) => route.id);
    const ownerViews = visiblePanelRoutes("developer", "owner").map((route) => route.id);
    expect(publicViews).not.toContain("logs");
    expect(publicViews).not.toContain("admin");
    expect(operatorViews).toContain("logs");
    expect(operatorViews).not.toContain("admin");
    expect(ownerViews).toContain("admin");
  });

  it("resolves canonical and legacy deep links without losing bare Network", () => {
    expect(panelViewFromLocation("/network", "?view=network")).toBe("network");
    expect(panelViewFromLocation("/network", "?view=history")).toBe("network");
    expect(panelViewFromLocation("/network", "?view=tasks")).toBe("jobs");
    expect(panelViewFromLocation("/dashboard", "?view=join")).toBe("contribute");
    expect(panelViewFromLocation("/join", "")).toBe("contribute");
    expect(normalizePanelView("join")).toBe("contribute");
    expect(normalizePanelView("unknown")).toBeNull();
    expect(panelLocation("overview")).toBe("/engine");
    expect(panelLocation("overview", false, true)).toBe("/engine");
    expect(panelLocation("overview", true)).toBe("/browser/?view=overview");
    expect(panelLocation("history")).toBe("/network?view=history");
    expect(panelLocation("nodes", false, true)).toBe("/dashboard?view=nodes");
    expect(normalizePanelView("inference")).toBe("overview");
    expect(normalizePanelView("chat")).toBe("overview");
    expect(visiblePanelRoutes("simple", "public").some((route) => /chat|inference/i.test(route.label))).toBe(false);
    expect(normalizePanelView("settings")).toBeNull();
    expect(resolveLandingSurface("/network", "?view=globe")).toBe("network");
    expect(resolveLandingSurface("/network", "?view=overview")).toBe("panel");
  });

  it("opens public Desktop downloads while preserving panel entries", () => {
    expect(resolveLandingSurface("/downloads", "")).toBe("downloads");
    expect(resolveLandingSurface("/downloads/desktop", "?from=agent")).toBe("downloads");
    for (const search of ["?product=runtime", "?product=desktop", "?platform=linux-x64&availability=unavailable", "?view=downloads"]) {
      expect(resolveLandingSurface("/downloads", search)).toBe("panel");
      expect(panelViewFromLocation("/downloads", search)).toBe("downloads");
    }
    expect(panelLocation("downloads")).toBe("/downloads?product=desktop");
    expect(panelLocation("downloads", false, true)).toBe("/dashboard?view=downloads");
    expect(panelLocation("downloads", true)).toBe("/browser/?view=downloads");
  });

  it("routes Stripe returns to the account surface", () => {
    expect(resolveLandingSurface("/account", "?checkout=success")).toBe("panel");
    expect(panelViewFromLocation("/account", "?checkout=success")).toBe("overview");
  });

  it("opens public Stats by default and preserves explicit technical console views", () => {
    expect(resolveLandingSurface("/dashboard", "")).toBe("stats");
    expect(resolveLandingSurface("/dashboard", "?view=overview")).toBe("panel");
    expect(resolveLandingSurface("/dashboard", "?view=nodes")).toBe("panel");
    expect(resolveLandingSurface("/stats", "")).toBe("stats");
    expect(resolveLandingSurface("/", "", "stats.mycellios.com")).toBe("stats");
    expect(resolveLandingSurface("/", "", "stats.mycellios.com.example.com")).toBe("landing");
    expect(panelViewFromLocation("/dashboard", "")).toBe("overview");
  });

  it("retires marketing screens without leaving broken bookmarks", () => {
    expect(retiredMarketingDestination("/create/")).toBe("/");
    expect(retiredMarketingDestination("/spore/treasury")).toBe("/earn");
    expect(retiredMarketingDestination("/spore/treasure/")).toBe("/earn");
    expect(retiredMarketingDestination("/spore/rewards/")).toBe("/earn");
    expect(retiredMarketingDestination("/spore/data")).toBe("/stats");
    expect(retiredMarketingDestination("/spore")).toBeNull();
    expect(resolveLandingSurface("/pricing", "")).toBe("pricing");
    expect(resolveLandingSurface("/changelog", "?product=desktop")).toBe("changelog");
    expect(resolveLandingSurface("/compare/chatgpt-dots", "")).toBe("compare");
    expect(resolveLandingSurface("/integrations", "")).toBe("integration");
    expect(resolveLandingSurface("/integrations/composio-connect", "")).toBe("integration");
    expect(resolveLandingSurface("/integrations/unknown", "")).toBe("landing");
  });

  it("routes browser worker entries to the contribution panel", () => {
    expect(resolveLandingSurface("/browser", "")).toBe("panel");
    expect(resolveLandingSurface("/mobile", "")).toBe("panel");
    expect(panelViewFromLocation("/browser", "")).toBe("contribute");
    expect(panelViewFromLocation("/mobile", "")).toBe("contribute");
  });

  it("keeps the web contribution route and exposes no retired desktop views", () => {
    expect(visiblePanelRoutes("simple", "owner").map((route) => route.id)).toContain("contribute");
    expect(PANEL_ROUTES.map((route) => route.id)).not.toContain("machine");
    expect(PANEL_ROUTES.map((route) => route.id)).not.toContain("settings");
  });
});
