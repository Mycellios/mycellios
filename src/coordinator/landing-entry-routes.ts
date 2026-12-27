import { ENGINE_PATHS, isEnginePath } from "../contracts/engine-pages.js";
import { legacyAccountRedirect } from "../contracts/agent-account-links.js";
import { MARKETING_GUIDE_PATHS } from "../contracts/marketing-guides.js";
import { MARKETING_INTEGRATION_PATHS } from "../contracts/marketing-integrations.js";
import type { FastifyInstance } from "fastify";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { MARKETING_COMPARISONS, MARKETING_INDEXABLE_PATHS, RETIRED_MARKETING_PAGES, STATS_HOST } from "../contracts/marketing-pages.js";
import { sendNotFound } from "./landing-not-found.js";

const REPOSITORY_DOCS = "https://github.com/Mycellios/mycellios/blob/main/docs";
const CANONICAL_LANDING_HOST = "www.mycellios.com";
const CANONICAL_LANDING_PATHS = new Set([
  "/",
  "/network",
  "/create",
  "/earn",
  "/spore",
  "/spore/treasury",
  "/spore/data",
  "/spore/rewards",
  "/pricing",
  "/changelog",
  "/compare",
  "/stats",
  "/downloads",
  "/llms.txt",
  "/llms-full.txt",
  ...MARKETING_GUIDE_PATHS,
  ...MARKETING_INTEGRATION_PATHS,
  "/admin",
  ...ENGINE_PATHS,
  "/dashboard",
  "/account",
  "/browser/",
]);

export function canonicalLandingRedirectLocation(
  method: string,
  hostname: string,
  requestUrl: string,
): string | null {
  if (!(["GET", "HEAD"].includes(method.toUpperCase())) || hostname.toLowerCase() !== "mycellios.com") return null;

  const queryIndex = requestUrl.indexOf("?");
  const pathname = queryIndex === -1 ? requestUrl : requestUrl.slice(0, queryIndex);
  const query = queryIndex === -1 ? "" : requestUrl.slice(queryIndex);
  const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, "") : "/";
  const canonicalPath = normalizedPath === "/browser" || normalizedPath === "/mobile"
    ? "/browser/"
    : normalizedPath;
  const isLandingPath = CANONICAL_LANDING_PATHS.has(canonicalPath)
    || canonicalPath === "/blog"
    || canonicalPath.startsWith("/blog/")
    || canonicalPath.startsWith("/compare/");

  return isLandingPath ? `https://${CANONICAL_LANDING_HOST}${canonicalPath}${query}` : null;
}

export function registerCanonicalLandingHostRedirect(app: FastifyInstance): void {
  app.addHook("onRequest", async (request, reply) => {
    const location = canonicalLandingRedirectLocation(request.method, request.hostname, request.url);
    if (location) return reply.redirect(location, 308);
  });
}

export function registerLandingEntryRoutes(app: FastifyInstance, assetsRoot: string): void {
  // Browsers get a navigable page for unknown URLs; API clients keep the JSON error.
  app.setNotFoundHandler((request, reply) => sendNotFound(request, reply));
  app.addHook("onRequest", async (request, reply) => {
    if (["GET", "HEAD"].includes(request.method) && request.hostname === STATS_HOST && request.url.split("?")[0] === "/") {
      return reply.sendFile(existsSync(resolve(assetsRoot, "stats/index.html")) ? "stats/index.html" : "index.html");
    }
  });
  const routeDocuments = {
    ...Object.fromEntries(ENGINE_PATHS.map(path => [path, `${path.slice(1)}/index.html`])),
    "/network": "network/index.html",
    "/dashboard": "dashboard/index.html",
    "/earn": "earn/index.html",
    "/account": "account/index.html",
    "/spore": "spore/index.html",
    "/pricing": "pricing/index.html",
    "/changelog": "changelog/index.html",
    "/compare": "compare/index.html",
    "/stats": "stats/index.html",
    "/admin": "admin/index.html",
    "/terms": "terms/index.html",
    "/privacy": "privacy/index.html",
    // The same downloads screen the isolated /downloads/desktop build renders.
    "/downloads/desktop": "downloads/index.html",
    "/downloads": "downloads/index.html",
  } as const;
  for (const [path, documentName] of Object.entries(routeDocuments)) {
    const document = existsSync(resolve(assetsRoot, documentName)) ? documentName : "index.html";
    app.get(path, async (request, reply) => {
      const queryIndex = request.url.indexOf("?");
      const moved = legacyAccountRedirect(path, queryIndex === -1 ? "" : request.url.slice(queryIndex));
      if (moved) return reply.redirect(moved, 302);
      if (isEnginePath(path) || ["/account", "/admin", "/dashboard", "/spore"].includes(path) || request.url.includes("view=")) reply.header("X-Robots-Tag", "noindex, nofollow, noarchive");
      return reply.sendFile(document);
    });
  }
  for (const path of [...MARKETING_GUIDE_PATHS, ...MARKETING_INTEGRATION_PATHS]) {
    const documentName = `${path.slice(1)}/index.html`;
    app.get(path, async (request, reply) => existsSync(resolve(assetsRoot, documentName)) ? reply.sendFile(documentName) : sendNotFound(request, reply, "Page not published"));
    app.get(`${path}/`, async (request, reply) => reply.redirect(`${path}${request.url.includes("?") ? request.url.slice(request.url.indexOf("?")) : ""}`, 308));
  }
  for (const path of MARKETING_INDEXABLE_PATHS) {
    const markdownPath = path === "/" ? "/index.md" : `${path.replace(/\/+$/, "")}.md`;
    app.get(markdownPath, async (_request, reply) => {
      const file = markdownPath.slice(1);
      if (!existsSync(resolve(assetsRoot, file))) return reply.code(404).send({ error: "Document not published" });
      return reply.type("text/markdown; charset=utf-8").header("X-Robots-Tag", "noindex, follow").header("Link", `<https://www.mycellios.com${path}>; rel="canonical"`).sendFile(file);
    });
  }
  for (const [slug] of MARKETING_COMPARISONS) {
    const documentName = `compare/${slug}/index.html`;
    app.get(`/compare/${slug}`, async (request, reply) => existsSync(resolve(assetsRoot, documentName)) ? reply.sendFile(documentName) : sendNotFound(request, reply, "Page not published"));
    app.get(`/compare/${slug}/`, async (_request, reply) => reply.redirect(`/compare/${slug}`, 308));
  }
  for (const [path, destination] of Object.entries(RETIRED_MARKETING_PAGES)) {
    for (const alias of [path, `${path}/`]) app.get(alias, async (request, reply) => {
      const queryIndex = request.url.indexOf("?");
      return reply.redirect(`${destination}${queryIndex === -1 ? "" : request.url.slice(queryIndex)}`, 308);
    });
  }

  const redirects = [
    ["/join", "/earn"], ["/join/", "/earn"],
    ["/docs", `${REPOSITORY_DOCS}/README.md`], ["/docs/", `${REPOSITORY_DOCS}/README.md`],
    ["/docs/protocol", `${REPOSITORY_DOCS}/ARCHITECTURE.md`], ["/docs/protocol/", `${REPOSITORY_DOCS}/ARCHITECTURE.md`],
    ["/docs/downloads", "/downloads"], ["/docs/network", "/network"], ["/docs/blog", "/blog"],
    ["/docs/downloads/", "/downloads"], ["/docs/network/", "/network"], ["/docs/blog/", "/blog"],
    // Common sign-in addresses lead to Agent, which owns sign-in and registration.
    ...["/login", "/signin", "/sign-in", "/signup", "/sign-up", "/register"].flatMap(path => [[path, "/agent"], [`${path}/`, "/agent"]] as const),
  ] as const;
  for (const [path, destination] of redirects) {
    app.get(path, async (_request, reply) => reply.redirect(destination));
  }
  for (const path of [...ENGINE_PATHS, "/dashboard", "/account", "/spore", "/stats", "/pricing", "/compare", "/changelog", "/terms", "/privacy", "/downloads"]) {
    app.get(`${path}/`, async (request, reply) => {
      const queryIndex = request.url.indexOf("?");
      return reply.redirect(`${path}${queryIndex === -1 ? "" : request.url.slice(queryIndex)}`);
    });
  }
}
