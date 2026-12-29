import type { FastifyInstance } from "fastify";

export function registerAndroidAssetLinks(app: FastifyInstance): void {
  // Android Credential Manager checks this on the relying party and the WebView origin.
  app.get("/.well-known/assetlinks.json", async (request, reply) => {
    const host = request.hostname.toLowerCase();
    if (host !== "mycellios.com" && host !== "www.mycellios.com") return reply.callNotFound();
    return [{
      relation: ["delegate_permission/common.get_login_creds"],
      target: {
        namespace: "android_app",
        package_name: "com.mycellios.android",
        sha256_cert_fingerprints: ["55:12:1C:18:51:94:45:97:56:6E:2C:CD:0F:87:59:0C:F2:FA:7E:36:AC:DE:D7:C8:00:36:27:ED:CB:39:01:6C"],
      },
    }];
  });
}
