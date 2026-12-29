import { describe, expect, it } from "vitest";
import { createCoordinator } from "../src/coordinator/server.js";

describe("public auth configuration", () => {
  it("links only the official Android signer for credentials on Mycellios hosts", async () => {
    const runtime = await createCoordinator({
      host: "127.0.0.1", port: 0, databasePath: ":memory:", requestTimeoutMs: 10_000,
    }, { logger: false });
    try {
      const getLinks = (host: string) => runtime.app.inject({
        method: "GET", url: "/.well-known/assetlinks.json", headers: { host },
      });
      for (const host of ["mycellios.com", "www.mycellios.com"]) {
        const response = await getLinks(host);
        expect(response.statusCode).toBe(200);
        expect(response.headers["content-type"]).toContain("application/json");
        expect(response.json()).toEqual([{
          relation: ["delegate_permission/common.get_login_creds"],
          target: {
            namespace: "android_app",
            package_name: "com.mycellios.android",
            sha256_cert_fingerprints: [
              "55121c1851944597566e2ccd0f87590cf2fa7e36acded7c8003627edcb39016c".toUpperCase().match(/../g)!.join(":"),
            ],
          },
        }]);
      }
      expect((await getLinks("selfhost.example")).statusCode).toBe(404);
    } finally {
      await runtime.close();
    }
  });

  it("serves the browser origin while retaining the internal Supabase origin", async () => {
    const runtime = await createCoordinator({
      host: "127.0.0.1",
      port: 0,
      databasePath: ":memory:",
      requestTimeoutMs: 10_000,
      supabaseUrl: "http://supabase-internal:8443",
      publicSupabaseUrl: "https://auth.example",
      supabaseAnonKey: "public-anon",
    }, { logger: false });
    try {
      const response = await runtime.app.inject({ method: "GET", url: "/public/v1/auth-config" });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ enabled: true, url: "https://auth.example", anonKey: "public-anon" });
      expect(response.body).not.toContain("supabase-internal");
    } finally {
      await runtime.close();
    }
  });
});
