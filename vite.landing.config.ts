import { readMuseGpu } from "./src/coordinator/muse-gpu.js";
import { landingSeoAssets } from "./scripts/landing-seo-assets.js";
import react from "@vitejs/plugin-react";
import { createRequire } from "node:module";
import { resolve, sep } from "node:path";
import { defineConfig, loadEnv } from "vite";
import { buildNativeSourceProvenance } from "./scripts/native-build-provenance.mjs";
import { marketingNavigationAssets } from "./scripts/marketing-navigation-assets.mjs";
import { agentChangelogRecent } from "./scripts/agent-changelog-recent.mjs";

/*
 * Where `node_modules` actually lives.
 *
 * A git worktree shares one install with the repo it was cut from, so it may
 * not have a local `node_modules` and every import can resolve to an ancestor
 * directory — outside Vite's root. Vite serves those
 * through `/@fs/`, and its default allow list only covers the project root, so
 * anything reached as a plain asset rather than as a module gets a 403. That is
 * how `@fontsource-variable/manrope` fails: its `index.css` is in the module
 * graph and loads fine, but the `.woff2` it points at is a raw file request and
 * is denied — the page renders in fallback fonts with no error of its own.
 *
 * Resolving a known package and cutting the path at its `node_modules` segment
 * finds the real directory wherever it is, so this stays correct both in the
 * repo proper and in any worktree cut from it.
 *
 * Cut at the *first* segment, not the last. pnpm resolves through a nested
 * store — `<root>/node_modules/.pnpm/vite@8.2.1_.../node_modules/vite` — so
 * the last segment is vite's own private directory, which contains none of
 * the other packages. Allowing that instead of the store root let the font
 * 403 come straight back, silently, in exactly the way this comment exists to
 * describe.
 */
const installedModulesDir = (() => {
  try {
    const entry = createRequire(import.meta.url).resolve("vite/package.json");
    const marker = `${sep}node_modules${sep}`;
    const at = entry.indexOf(marker);
    return at === -1 ? null : entry.slice(0, at + marker.length - 1);
  } catch {
    return null;
  }
})();
const servableRoots = [
  resolve(import.meta.dirname),
  ...(installedModulesDir ? [installedModulesDir] : []),
];
const landingBuildProvenance = buildNativeSourceProvenance(import.meta.dirname);
const landingBuildIdentity = {
  schema: landingBuildProvenance.schema,
  version: landingBuildProvenance.version,
  sourceId: landingBuildProvenance.sourceId,
};

const LOCAL_UI_PORT = Number(process.env.PORT || 4_174);
const LOCAL_UI_HOST = process.env.HOST || "127.0.0.1";
const landingEnv = loadEnv(process.env.NODE_ENV || "development", resolve(import.meta.dirname, "landing"), "");
const apiTarget = process.env.MYCELLIOS_UI_API_TARGET?.trim()
  || landingEnv.MYCELLIOS_UI_API_TARGET?.trim()
  || "https://www.mycellios.com";
const identityTarget = process.env.MYCELLIOS_UI_IDENTITY_TARGET?.trim()
  || landingEnv.MYCELLIOS_UI_IDENTITY_TARGET?.trim()
  || "https://www.mycellios.com";
const contentTarget = process.env.MYCELLIOS_UI_CONTENT_TARGET?.trim() || apiTarget;
const contentProxy = () => ({ target: contentTarget, changeOrigin: true, secure: contentTarget.startsWith("https://") });
const productionProxy = (websocket = false) => ({
  target: apiTarget,
  changeOrigin: true,
  secure: apiTarget.startsWith("https://"),
  ...(websocket ? { ws: true } : {}),
});
const identityProxy = () => ({
  target: identityTarget,
  changeOrigin: true,
  secure: identityTarget.startsWith("https://"),
});

/*
 * Let the browser start fetching the hero renderer while it is still parsing
 * the HTML.
 *
 * The mushroom chunk is the biggest asset on the page and it is reached through
 * a dynamic `import()`, so the browser cannot know it exists until it has
 * downloaded and parsed the entry bundle. Desktop visitors can start fetching
 * it while parsing HTML; phones skip it because the hero never mounts there.
 *
 * This injects the preload from a tiny inline script in `<head>`, which runs
 * during HTML parse — before the entry bundle has even finished downloading —
 * so the two large fetches overlap from the very start.
 *
 * It is a script rather than a plain `<link rel="modulepreload" media="...">`
 * because the preload has to be *conditional* and `media` on `modulepreload` is
 * not reliably honoured across browsers. Keep the width gate aligned with
 * wantsMushroom() so the 3D chunk stays off phones.
 */
function preloadHeroRenderer() {
  let file: string | null = null;
  return {
    name: "mycellios:preload-hero-renderer",
    apply: "build" as const,
    generateBundle(_options: unknown, bundle: Record<string, unknown>) {
      file = Object.keys(bundle).find((name) => /mushroom-stage-[^/]*\.js$/.test(name)) ?? null;
    },
    transformIndexHtml(html: string) {
      if (!file) return html;
      const script =
        `<script>(function(){` +
        `if(location.pathname!=="/"&&location.pathname!=="/rebrand"&&location.pathname!=="/rebrand/")return;` +
        `if(new URLSearchParams(location.search).get("landing")!=="previous")return;` +
        `if(window.matchMedia&&window.matchMedia("(max-width: 700px)").matches)return;` +
        `var l=document.createElement("link");` +
        `l.rel="modulepreload";l.crossOrigin="";l.fetchPriority="high";l.href="/${file}";` +
        `document.head.appendChild(l);` +
        `})();</script>`;
      return html.replace("</head>", `  ${script}\n  </head>`);
    },
  };
}

export default defineConfig({
  root: "landing",
  define: {
    __MYCELLIOS_BUILD_IDENTITY__: JSON.stringify(landingBuildIdentity),
  },
  plugins: [{
    name: "local-muse-gpu",
    configureServer(server) {
      const file = landingEnv.MYCELLIOS_MUSE_GPU_FILE;
      if (!file) return;
      server.middlewares.use("/public/v1/muse-gpu", async (_req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ gpu: await readMuseGpu(file) }));
      });
    },
  }, landingSeoAssets(), react(), preloadHeroRenderer(), marketingNavigationAssets(import.meta.dirname), agentChangelogRecent(import.meta.dirname)],
  publicDir: "public",
  server: {
    host: LOCAL_UI_HOST,
    port: LOCAL_UI_PORT,
    strictPort: true,
    allowedHosts: ["www.mycellios.com", "www.mycellios.com"],
    fs: { allow: servableRoots },
    proxy: {
      "/public/v1/auth-config": identityProxy(),
      "/v1/auth": identityProxy(),
      "/mobile/v1": productionProxy(true),
      "/local": productionProxy(),
      // `/blog` is server-rendered by the coordinator. Without this explicit
      // proxy the Vite SPA fallback returns the landing document for the blog
      // route, which looks like an empty/broken page in the Dev Runner.
      "^/blog(?:/|\\?|$)": contentProxy(),
      "/public/v1/journal": contentProxy(),
      // Documentation paths redirect from the coordinator to their canonical
      // sources; the SPA fallback would silently render the homepage instead.
      "/docs": productionProxy(),
      "^/downloads/": { ...productionProxy(), bypass: (request) => /^\/downloads\/desktop\/?(?:\?|$)/.test(request.url ?? "") ? "/desktop-downloads.html" : undefined },
      "/public": productionProxy(),
      "/v1": productionProxy(),
    },
  },
  preview: {
    host: LOCAL_UI_HOST,
    port: LOCAL_UI_PORT,
    strictPort: true,
    allowedHosts: ["www.mycellios.com", "www.mycellios.com"],
    proxy: {
      "/public/v1/auth-config": identityProxy(),
      "/v1/auth": identityProxy(),
      "/mobile/v1": productionProxy(true),
      "/local": productionProxy(),
      "^/blog(?:/|\\?|$)": contentProxy(),
      "/public/v1/journal": contentProxy(),
      "/docs": productionProxy(),
      "^/downloads/": productionProxy(),
      "/public": productionProxy(),
      "/v1": productionProxy(),
    },
  },
  build: {
    outDir: resolve(import.meta.dirname, "landing-dist"),
    emptyOutDir: true,
    manifest: true,
    sourcemap: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            ...["essentials", "workspace", "workflows", "lesson"].map(topic => ({
              name: "guide-" + topic,
              test: (id: string) => id.endsWith("/contracts/guide-" + topic + ".ts"),
              includeDependenciesRecursively: false,
            })),
            {
              // Both journey scenes use the same Three.js runtime.
              name: "three.module",
              test: /\/node_modules\/three\/build\/three\.(?:core|module)\.js$/,
              includeDependenciesRecursively: false,
            },
            {
              name: "react-runtime",
              test: /\/node_modules\/(?:react|react-dom|scheduler)\//,
              includeDependenciesRecursively: false,
            },
            {
              // Keep the optional animation engine out of shared route helpers.
              name: "gsap",
              test: /\/node_modules\/gsap\/(?:index|gsap-core|CSSPlugin)\.js$/,
              includeDependenciesRecursively: false,
            },
            {
              name: "agent-network-entry",
              test: /\/rebrand\/(?:DistributedEarnScene|distributed-earn-model)\./,
              includeDependenciesRecursively: false,
            },
          ],
        },
      },
    },
  },
});
