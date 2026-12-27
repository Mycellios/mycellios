import { isEnginePath } from "../../src/contracts/engine-pages.js";
import { marketingPageRedirect } from "../../src/contracts/marketing-pages.js";
import { MARKETING_GUIDE_PATHS } from "../../src/contracts/guide-paths.js";
import { MARKETING_INTEGRATION_PATHS } from "../../src/contracts/marketing-integrations.js";

export type LandingSurface = "engine" | "landing" | "network" | "panel" | "stats" | "pricing" | "compare" | "changelog" | "guide" | "integration" | "terms" | "privacy" | "downloads";

export type PanelView =
  | "overview"
  | "nodes"
  | "network"
  | "models"
  | "jobs"
  | "tests"
  | "downloads"
  | "contribute"
  | "logs"
  | "admin";

export type PanelMode = "simple" | "developer";
export type PanelRole = "public" | "viewer" | "operator" | "admin" | "owner";
export type PanelWidth = "compact" | "standard" | "wide";

export interface PanelRoute {
  id: PanelView;
  label: string;
  width: PanelWidth;
  modes: readonly PanelMode[];
  roles: readonly PanelRole[];
  primaryAction: string;
}

const EVERY_ROLE: readonly PanelRole[] = ["public", "viewer", "operator", "admin", "owner"];
const OPERATIONS_ROLES: readonly PanelRole[] = ["operator", "admin", "owner"];
const ADMIN_ROLES: readonly PanelRole[] = ["admin", "owner"];

export const PANEL_ROUTES: readonly PanelRoute[] = [
  { id: "overview", label: "Overview", width: "standard", modes: ["simple", "developer"], roles: EVERY_ROLE, primaryAction: "Connect device" },
  { id: "nodes", label: "Nodes", width: "wide", modes: ["developer"], roles: EVERY_ROLE, primaryAction: "Connect node" },
  { id: "network", label: "Network", width: "wide", modes: ["simple", "developer"], roles: EVERY_ROLE, primaryAction: "Change range" },
  { id: "models", label: "Models", width: "wide", modes: ["developer"], roles: EVERY_ROLE, primaryAction: "Request model" },
  { id: "jobs", label: "Jobs", width: "wide", modes: ["developer"], roles: EVERY_ROLE, primaryAction: "Inspect job" },
  { id: "tests", label: "Tests", width: "wide", modes: ["developer"], roles: EVERY_ROLE, primaryAction: "Run benchmark" },
  { id: "downloads", label: "Downloads", width: "standard", modes: ["simple", "developer"], roles: EVERY_ROLE, primaryAction: "Download node" },
  { id: "contribute", label: "Run", width: "standard", modes: ["simple", "developer"], roles: EVERY_ROLE, primaryAction: "Connect device" },
  { id: "logs", label: "Logs", width: "wide", modes: ["developer"], roles: OPERATIONS_ROLES, primaryAction: "Export logs" },
  { id: "admin", label: "Admin", width: "wide", modes: ["developer"], roles: ADMIN_ROLES, primaryAction: "Save configuration" },
];

const PANEL_ROUTE_BY_ID = new Map(PANEL_ROUTES.map((route) => [route.id, route]));
const LEGACY_PANEL_VIEWS: Readonly<Record<string, PanelView>> = { history: "network", tasks: "jobs", chat: "overview", inference: "overview", join: "contribute" };

export function normalizePanelView(value: string | null): PanelView | null {
  if (!value) return null;
  const normalized = LEGACY_PANEL_VIEWS[value] ?? value;
  return PANEL_ROUTE_BY_ID.has(normalized as PanelView) ? normalized as PanelView : null;
}

export function canInspectOperationalEvidence(role: PanelRole, accessToken: string | null | undefined): boolean {
  return Boolean(accessToken && (role === "operator" || role === "admin" || role === "owner"));
}

export function visiblePanelRoutes(mode: PanelMode, role: PanelRole): PanelRoute[] {
  return PANEL_ROUTES.filter((route) => route.modes.includes(mode) && route.roles.includes(role));
}

export function panelRoute(view: PanelView): PanelRoute {
  const route = PANEL_ROUTE_BY_ID.get(view);
  if (!route) throw new Error(`Unknown panel view: ${view}`);
  return route;
}

export function panelViewFromLocation(pathname: string, search: string, mobile = false): PanelView {
  const requested = normalizePanelView(new URLSearchParams(search).get("view"));
  if (requested) return requested;
  if (mobile || pathname.startsWith("/browser") || pathname.startsWith("/mobile")) return "contribute";
  if (pathname === "/join") return "contribute";
  if (pathname === "/downloads") return "downloads";
  if (pathname === "/admin") return "admin";
  return "overview";
}

export function panelLocation(view: PanelView | "history" | "join", mobile = false, dashboard = false): string {
  if (mobile) return view === "contribute" ? "/browser/" : `/browser/?view=${view}`;
  if (view === "overview") return "/engine";
  if (dashboard) return `/dashboard?view=${view}`;
  if (view === "downloads") return "/downloads?product=desktop";
  if (view === "admin") return "/admin";
  return `/network?view=${view}`;
}

const PANEL_PATHS = new Set(["/network", "/dashboard", "/admin", "/downloads", "/account", "/browser", "/mobile"]);

export function retiredMarketingDestination(pathname: string): string | null {
  return marketingPageRedirect(pathname);
}

export function resolveLandingSurface(pathname: string, search: string, hostname = ""): LandingSurface {
  if (isEnginePath(pathname)) return "engine";
  if (MARKETING_GUIDE_PATHS.includes(pathname)) return "guide";
  if (MARKETING_INTEGRATION_PATHS.includes(pathname)) return "integration";
  const params = new URLSearchParams(search);
  const view = params.get("view");
  if ((["stats.mycellios.com", "stats.localhost"].includes(hostname) && pathname === "/") || pathname === "/stats" || (pathname === "/dashboard" && view === null)) return "stats";
  if (pathname === "/pricing") return "pricing";
  if (pathname === "/changelog") return "changelog";
  // The public Desktop downloads page, the same screen as the isolated /downloads/desktop build.
  if (pathname === "/downloads/desktop" || (pathname === "/downloads" && params.size === 0)) return "downloads";
  if (pathname === "/terms") return "terms";
  if (pathname === "/privacy") return "privacy";
  if (pathname === "/compare" || pathname.startsWith("/compare/")) return "compare";
  if (pathname === "/network" && (view === null || view === "globe")) return "network";
  if (PANEL_PATHS.has(pathname)) return "panel";
  return "landing";
}
