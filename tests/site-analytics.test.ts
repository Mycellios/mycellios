import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerSiteAnalyticsRoutes, SiteAnalytics, visitPath } from "../src/coordinator/site-analytics.js";
import { MeshDatabase } from "../src/storage/database.js";

const DAY = Date.parse("2026-12-11T12:00:00.000Z");

async function setup(now = () => DAY) {
  const database = await MeshDatabase.open(":memory:");
  const analytics = new SiteAnalytics(database, now);
  await analytics.initialize();
  const app = Fastify();
  registerSiteAnalyticsRoutes(app, { analytics, adminToken: "operator-token", clientAddress: (request) => String(request.headers["x-test-ip"] ?? "") || null });
  return { database, analytics, app };
}

describe("site analytics", () => {
  it("accepts only clean site paths", () => {
    expect(visitPath("/network?view=globe#x")).toBe("/network");
    expect(visitPath("/guides/")).toBe("/guides");
    expect(visitPath("/")).toBe("/");
    expect(visitPath("https://evil.example/")).toBeNull();
    expect(visitPath("/<script>")).toBeNull();
    expect(visitPath(42)).toBeNull();
  });

  it("counts views and daily unique visitors without storing addresses, and ignores bots", async () => {
    const { app, database } = await setup();
    const visit = (ip: string, path: string, ua = "Mozilla/5.0") => app.inject({ method: "POST", url: "/public/v1/visit", payload: { path }, headers: { "x-test-ip": ip, "user-agent": ua, "cf-ipcountry": "ES" } });
    expect((await visit("203.0.113.1", "/network")).statusCode).toBe(204);
    await visit("203.0.113.1", "/network");
    await visit("203.0.113.2", "/");
    await visit("203.0.113.3", "/", "Googlebot/2.1");
    expect((await visit("203.0.113.1", "nope")).statusCode).toBe(400);

    const report = (await app.inject({ method: "GET", url: "/internal/v1/analytics?days=7", headers: { "x-mycellios-admin-token": "operator-token" } })).json();
    expect(report.visits).toEqual([{ day: "2026-12-11", views: 3, visitors: 2 }]);
    expect(report.pages).toEqual([{ path: "/network", views: 2 }, { path: "/", views: 1 }]);
    expect(report.countries).toEqual([{ country: "ES", views: 3 }]);
    const stored = JSON.stringify(await database.raw.prepare("SELECT * FROM site_visitors_daily").all());
    expect(stored).not.toContain("203.0.113");
  });

  it("keeps the report private to the operator token", async () => {
    const { app } = await setup();
    expect((await app.inject({ method: "GET", url: "/internal/v1/analytics" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/internal/v1/analytics", headers: { "x-mycellios-admin-token": "wrong" } })).statusCode).toBe(404);
  });

  it("records machine presence per day with its coarse country and connected time", async () => {
    let now = DAY;
    const { analytics } = await setup(() => now);
    await analytics.recordPresence([{ id: "wrk_a", country: "ES" }, { id: "wrk_b", country: null }]);
    now += 10 * 60_000;
    await analytics.recordPresence([{ id: "wrk_a", country: "ES" }]);
    const report = await analytics.report(30);
    if (!report.available) throw new Error("analytics unavailable");
    expect(report.machines.distinct).toBe(2);
    expect(report.machines.daily).toEqual([{ day: "2026-12-11", machines: 2, connectedHours: 0.5 }]);
    expect(report.machines.countries).toEqual([{ country: "ES", machines: 1 }, { country: "??", machines: 1 }]);
  });
});
