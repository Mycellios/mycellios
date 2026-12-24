import { lazy, StrictMode, Suspense, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { loadMushroomStage, wantsMushroom } from "./rebrand/HeroMushroom";
import { legacyAccountRedirect } from "../../src/contracts/agent-account-links";
import { resolveLandingSurface, retiredMarketingDestination } from "./routing";
import "./button-style.css";
import "./logo-style.css";
import "./ui/dark-theme.css";
import { initializeDesignProfile } from "./ui/design-profile";

initializeDesignProfile();

const EngineApp = lazy(() => import("./engine/EngineApp").then(module => ({ default: module.EngineApp })));
const Panel = lazy(() => import("./Panel").then((module) => ({ default: module.Panel })));
const NetworkPage = lazy(() => import("./NetworkPage").then((module) => ({ default: module.NetworkPage })));
const RebrandLanding = lazy(() => import("./rebrand/RebrandLanding").then((module) => ({ default: module.RebrandLanding })));
const ModernLanding = lazy(() => import("./rebrand/ModernLanding").then((module) => ({ default: module.ModernLanding })));
const RootedLanding = lazy(() => import("./rebrand/RootedLanding").then((module) => ({ default: module.RootedLanding })));
const AssemblageLanding = lazy(() => import("./rebrand/AssemblageLanding").then((module) => ({ default: module.AssemblageLanding })));
const ReferenceLanding = lazy(() => import("./rebrand/ReferenceLanding").then((module) => ({ default: module.ReferenceLanding })));
const HomeLanding = lazy(() => import("./rebrand/HomeLanding").then((module) => ({ default: module.HomeLanding })));
const PricingPage = lazy(() => import("./rebrand/PricingPage").then((module) => ({ default: module.PricingPage })));
const ComparePage = lazy(() => import("./rebrand/ComparePage").then((module) => ({ default: module.ComparePage })));
const GuidePage = lazy(() => import("./rebrand/GuidePage").then((module) => ({ default: module.GuidePage })));
const IntegrationPage = lazy(() => import("./rebrand/IntegrationPage").then((module) => ({ default: module.IntegrationPage })));
const LegalPage = lazy(() => import("./rebrand/LegalPage").then((module) => ({ default: module.LegalPage })));
const ChangelogPage = lazy(() => import("./rebrand/ChangelogPage").then((module) => ({ default: module.ChangelogPage })));
const EarnStudio = lazy(() => import("./rebrand/EarnStudio").then((module) => ({ default: module.EarnStudio })));
const SporeStudio = lazy(() => import("./rebrand/SporeStudio").then((module) => ({ default: module.SporeStudio })));
const DesktopDownloads = lazy(() => import("./DesktopDownloads").then((module) => ({ default: module.DesktopDownloads })));

function LoadedRoute({ children }: { children: ReactNode }) {
  useEffect(() => {
    const loader = document.getElementById("mycellios-loader");
    if (!loader) return;
    let timer: number | undefined;
    const removeLoader = () => loader.remove();
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => {
      if (loader.dataset.mode === "forest") {
        loader.dispatchEvent(new Event("mycellios:route-ready"));
        return;
      }
      loader.dataset.state = "leaving";
      loader.addEventListener("transitionend", removeLoader, { once: true });
      timer = window.setTimeout(removeLoader, 400);
    }); });
    return () => {
      cancelAnimationFrame(frame);
      if (timer !== undefined) window.clearTimeout(timer);
      loader.removeEventListener("transitionend", removeLoader);
    };
  }, []);
  return children;
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing landing root element");

const forestLoader = document.getElementById("mycellios-loader");
if (forestLoader?.dataset.mode === "forest") {
  let dispose: (() => void) | undefined;
  let disposed = false;
  void import("./rebrand/forest-loader").then(({ startForestLoader }) => {
    if (!disposed && forestLoader.isConnected) dispose = startForestLoader(forestLoader);
  }).catch(() => forestLoader.dispatchEvent(new Event("mycellios:forest-disable")));
  import.meta.hot?.dispose(() => { disposed = true; dispose?.(); });
}

// Phase 2 (merged landing): `/rebrand` no longer serves a separate concept — the
// rebrand design is the landing. Redirect to `/` before applying SEO metadata so
// the canonical tags describe the merged page.
const isRebrandRoute = window.location.pathname === "/rebrand" || window.location.pathname === "/rebrand/";
if (isRebrandRoute) window.history.replaceState({}, "", "/");
const retiredDestination = retiredMarketingDestination(window.location.pathname);
if (retiredDestination) window.history.replaceState({}, "", `${retiredDestination}${window.location.search}${window.location.hash}`);
// Account management moved to the Agent account; old dashboard links keep working.
const movedAccountPage = legacyAccountRedirect(window.location.pathname, window.location.search);
if (movedAccountPage) window.location.replace(movedAccountPage);
if (window.location.pathname === "/join" || window.location.pathname === "/join/") {
  window.history.replaceState({}, "", "/earn");
}
// Retired chat bookmarks open the network overview instead of a dead screen.
const retiredChatUrl = new URL(window.location.href);
if (["inference", "chat"].includes(retiredChatUrl.searchParams.get("view") ?? "")
  && ["/dashboard", "/network", "/downloads", "/account", "/browser", "/mobile"].includes(retiredChatUrl.pathname.replace(/\/+$/, ""))) {
  retiredChatUrl.searchParams.set("view", "overview");
  window.history.replaceState({}, "", `${retiredChatUrl.pathname}${retiredChatUrl.search}${retiredChatUrl.hash}`);
}
// Stats and the network page are one page: /stats opens the network page with its globe.
const unifiedNetworkUrl = window.location.pathname.replace(/\/+$/, "") === "/stats";
if (unifiedNetworkUrl) window.history.replaceState({}, "", `/network${window.location.search}${window.location.hash}`);
// Public production routes already ship their own metadata and content as HTML.
// Keep the complete editorial catalog off the initial application bundle.
function updatePageMetadata() {
  void import("./seo").then(({ applySeoMetadata }) => applySeoMetadata());
}
const consoleUrl = new URL(window.location.href);
if (["/network", "/dashboard"].includes(consoleUrl.pathname.replace(/\/+$/, "")) && consoleUrl.searchParams.get("view") === "overview") {
  consoleUrl.searchParams.delete("view");
  window.history.replaceState({}, "", `/engine${consoleUrl.search}${consoleUrl.hash}`);
}
if (import.meta.env.DEV || window.location.pathname.startsWith("/engine") || retiredDestination || unifiedNetworkUrl || ["stats.mycellios.com", "stats.localhost"].includes(window.location.hostname) || new URLSearchParams(window.location.search).has("view")) {
  updatePageMetadata();
}

const path = window.location.pathname.length > 1
  ? window.location.pathname.replace(/\/+$/, "")
  : window.location.pathname;
const surface = resolveLandingSurface(path, window.location.search, window.location.hostname);
// Cookie-free visit count for the public site; never in development (it proxies to production) or inside Agent.
if (!import.meta.env.DEV && surface !== "panel" && surface !== "engine" && window.self === window.top && typeof navigator.sendBeacon === "function") {
  try { navigator.sendBeacon("/public/v1/visit", new Blob([JSON.stringify({ path })], { type: "application/json" })); } catch { /* best effort */ }
}

const isEarn = path === "/earn";
const isSpore = path.startsWith("/spore");
const isNetwork = surface === "network";
const isPanel = surface === "panel";
const isLanding = surface === "landing" && !isEarn && !isSpore;
const previousLanding = new URLSearchParams(window.location.search).get("landing") === "previous";
const savedLanding = new URLSearchParams(window.location.search).get("landing") === "saved";
const rootedLanding = new URLSearchParams(window.location.search).get("landing") === "rooted";
const assemblageLanding = new URLSearchParams(window.location.search).get("landing") === "assemblage";
// The previous Agent-first page and the forest opening keep the reference landing.
const referenceLanding = new URLSearchParams(window.location.search).get("landing") === "reference"
  || new URLSearchParams(window.location.search).get("intro") === "forest";

const page = surface === "engine" ? <EngineApp />
  : surface === "stats" ? <NetworkPage />
  : surface === "guide" ? <GuidePage />
  : surface === "integration" ? <IntegrationPage />
  : surface === "pricing" ? <PricingPage />
  : surface === "compare" ? <ComparePage />
  : surface === "changelog" ? <ChangelogPage />
  : surface === "downloads" ? <DesktopDownloads />
  : surface === "terms" || surface === "privacy" ? <LegalPage kind={surface} />
  : isEarn ? <EarnStudio />
  : isSpore ? <SporeStudio />
  : isNetwork ? <NetworkPage />
  : isPanel ? <Panel onLocationChange={updatePageMetadata} accountEntry={path === "/account"} mobileEntry={path === "/browser" || path === "/mobile"} />
  : previousLanding ? <RebrandLanding /> : savedLanding ? <ModernLanding /> : rootedLanding ? <RootedLanding /> : assemblageLanding ? <AssemblageLanding /> : referenceLanding ? <ReferenceLanding /> : <HomeLanding />;

/*
 * Start the hero renderer's download here rather than letting the component ask
 * for it after mount.
 *
 * The mushroom chunk is the largest asset on the page, and a dynamic import
 * inside an effect cannot begin until this bundle has been fetched, parsed and
 * rendered — so the two biggest downloads ran strictly back to back and the
 * organism landed a second or two after the text it belongs with. Requesting it
 * now overlaps them: same chunk, same lazy boundary, no bytes added to this
 * bundle, but the network is busy with it while React is still mounting.
 *
 * The condition is derived from the same mutually exclusive flags that select
 * the lazy route. A separate paraphrase of the router would eventually make a
 * phone or studio route download 190KB it never draws. `wantsMushroom()` then
 * applies the same reduced-motion and width tests the component uses.
 */
if (isLanding && previousLanding && wantsMushroom()) {
  void loadMushroomStage().catch(() => {
    /* The component awaits the same shared promise and reports there. */
  });
}

// Vite can evaluate this entry again after an imported module changes. Reuse
// its React root so the previous mounted tree is updated, never duplicated.
const applicationRoot: Root = import.meta.hot?.data.reactRoot ?? createRoot(root);
if (import.meta.hot) import.meta.hot.data.reactRoot = applicationRoot;
applicationRoot.render(
  <StrictMode>
    <Suspense fallback={null}><LoadedRoute>{page}</LoadedRoute></Suspense>
  </StrictMode>,
);
