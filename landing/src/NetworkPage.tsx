import { NetworkMargins } from "./NetworkMargins";
import { drawAtmosphere } from "./globe-atmosphere";
import { parseMuseGpu, type MuseGpu } from "../../src/contracts/muse-gpu";
import { Badge as UiBadge } from "./ui/primitives";
import { Button as UiButton, Disclosure, DisclosureSummary, Card as UiCard, Heading as UiHeading, Link as UiLink, Text as UiText } from "./ui/primitives";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ArrowRight, ChevronDown, Cpu, Database, ExternalLink, Globe2, LayoutDashboard, Pause, Play, RefreshCw } from "lucide-react";
import { MARKETING_AGENT_URL, MarketingHeader as LandingHeader } from "./rebrand/MarketingHeader";
import { useReducedMotion } from "./ui/use-reduced-motion";
import {
  BORDER_LINES,
  LAND_POINTS,
  placeWorker,
  rotatePoint,
  sphere,
  visitorLocation,
  type Vec3,
} from "./network-globe";
import { publicHardwareLabel, publicRegionLabel } from "./network-labels";
import { isTestModel, publicModelLabel } from "./overview-stats";
import { placeByCountry } from "./network-country";
import "./network-page.css";
import "./ui/dark-theme.css";

export interface NetworkGpu {
  id: string;
  vendor: string;
  model: string;
  offeredVramMb: number;
}

export interface NetworkDeployment {
  deploymentId: string;
  model: string;
  mode: string;
  freeSlots: number;
}

export interface NetworkWorker {
  id: string;
  kind: "desktop" | "browser" | "cell";
  status: "online" | "suspect" | "offline" | "draining";
  connected: boolean;
  region: string;
  /** Coarse ISO country from the coordinator's edge; absent when unknown. */
  country?: string | null;
  offeredVramMb: number;
  reliability: number;
  jobsCompleted: number;
  lastSeenAt: string;
  gpus: NetworkGpu[];
  deployments: NetworkDeployment[];
}

export interface NetworkJob {
  id: string;
  model: string;
  status: string;
  workerId: string | null;
  inputTokens: number;
  outputTokens: number;
  updatedAt: string;
}

export interface NetworkSnapshot {
  capturedAt: string;
  version: string;
  summary: {
    registered: number;
    connected: number;
    online: number;
    mobile: number;
    offeredVramMb: number;
    completedJobs: number;
    /** Physical GPUs on online, deduplicated hosts (coordinator inventory). */
    gpuCount?: number;
    /** Connected coordinator pipeline cells; they never add hardware. */
    virtualWorkers?: number;
  };
  workers: NetworkWorker[];
  models: Array<{ id: string; replicas: number; pipelines: number }>;
  jobs: NetworkJob[];
}

export type NetworkHistoryRange = "24h" | "7d" | "30d" | "90d";
export type NetworkViewMode = "overview" | "globe";

export interface NetworkTelemetrySample {
  capturedAt: string;
  registeredNodes: number;
  connectedNodes: number;
  onlineNodes: number;
  browserNodes: number;
  activeModels: number;
  modelReplicas: number;
  modelPipelines: number;
  offeredVramMb: number;
  freeVramMb: number;
  inflightJobs: number;
  runningJobs: number;
  completedJobs: number;
}

export interface NetworkTelemetryHistory {
  capturedAt: string;
  intervalMinutes: number;
  retentionDays: number;
  range: NetworkHistoryRange;
  samples: NetworkTelemetrySample[];
}

export function historyForRange(history: NetworkTelemetryHistory | null, range: NetworkHistoryRange): NetworkTelemetryHistory | null {
  return history?.range === range ? history : null;
}

const EMPTY_SNAPSHOT: NetworkSnapshot = {
  capturedAt: new Date(0).toISOString(),
  version: "—",
  summary: { registered: 0, connected: 0, online: 0, mobile: 0, offeredVramMb: 0, completedJobs: 0 },
  workers: [],
  models: [],
  jobs: [],
};

const SNAPSHOT_COMMAND = "curl -s https://www.mycellios.com/public/v1/snapshot";
const HISTORY_RANGES: Array<{ value: NetworkHistoryRange; label: string }> = [
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
];

const PREVIEW_ROWS = 5;

type NodeState = "serving" | "standby" | "joining" | "offline";

export function nodeState(worker: NetworkWorker): NodeState {
  if (!worker.connected) return "offline";
  if (worker.status === "online") return worker.deployments.length > 0 ? "serving" : "standby";
  if (worker.status === "draining" || worker.status === "suspect") return "standby";
  return "joining";
}

export function deriveNetworkMetrics(snapshot: NetworkSnapshot, muse: MuseGpu | null = null) {
  const connectedWorkers = snapshot.workers.filter((worker) => worker.connected);
  const activeWorkers = connectedWorkers.filter((worker) => worker.status === "online");
  const activeJobs = snapshot.jobs.filter((job) =>
    ["queued", "leasing", "running", "streaming"].includes(job.status));
  const regions = new Set(
    connectedWorkers
      .flatMap((worker) => {
        const location = placeWorker(worker.region);
        if (location) return [`${location.lon},${location.lat}`];
        return worker.country && placeByCountry(worker.country, worker.id) ? [worker.country.toUpperCase()] : [];
      }),
  );
  if (muse) regions.add("CN");
  // Prefer the coordinator's inventory: it merges sessions of one host and skips virtual cells.
  const gpuCount = snapshot.summary.gpuCount ?? activeWorkers.reduce(
    (total, worker) => total + (worker.kind === "cell" ? 0 : worker.gpus.length || (worker.kind === "browser" ? 1 : 0)),
    0,
  );
  return {
    activeWorkers,
    activeJobs,
    gpuCount: gpuCount + (muse ? 1 : 0),
    regions: regions.size,
    memoryGb: (snapshot.summary.offeredVramMb + (muse?.totalMiB ?? 0)) / 1_024,
    availableModels: snapshot.models.length,
    // Managed catalog entries count once, independently of public replica telemetry.
    listedModels: new Set(["muse", ...snapshot.models.map(({ id }) =>
      id === "mycellios/managed/vast/muse" ? "muse" : id)]).size,
    tokensServed: snapshot.jobs.reduce(
      (total, job) => total + job.inputTokens + job.outputTokens,
      0,
    ),
  };
}

export interface DailyJobBucket {
  /** UTC day, ISO date only (YYYY-MM-DD). */
  day: string;
  count: number;
}

/**
 * Buckets completed jobs per UTC day from the persisted cumulative counter:
 * every positive sample-to-sample delta lands in the day of the later sample.
 * Counter resets (negative deltas) are ignored rather than synthesised, and
 * the first sample contributes nothing — there is no earlier baseline.
 */
export function deriveDailyJobs(samples: NetworkTelemetrySample[]): DailyJobBucket[] {
  const ordered = samples
    .filter((sample) => Number.isFinite(Date.parse(sample.capturedAt)))
    .slice()
    .sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));
  if (ordered.length === 0) return [];
  const deltas = new Map<string, number>();
  for (let index = 1; index < ordered.length; index += 1) {
    const delta = ordered[index]!.completedJobs - ordered[index - 1]!.completedJobs;
    if (delta > 0) {
      const day = ordered[index]!.capturedAt.slice(0, 10);
      deltas.set(day, (deltas.get(day) ?? 0) + delta);
    }
  }
  const start = Date.parse(`${ordered[0]!.capturedAt.slice(0, 10)}T00:00:00Z`);
  const end = Date.parse(`${ordered.at(-1)!.capturedAt.slice(0, 10)}T00:00:00Z`);
  const buckets: DailyJobBucket[] = [];
  for (let time = start; time <= end; time += 86_400_000) {
    const day = new Date(time).toISOString().slice(0, 10);
    buckets.push({ day, count: deltas.get(day) ?? 0 });
  }
  return buckets;
}

interface GlobeNode {
  worker: NetworkWorker;
  vector: Vec3;
  located: boolean;
  country: string | null;
  state: NodeState;
  /** Screen position from the last frame, used for hit-testing. */
  x: number;
  y: number;
  front: boolean;
}

const INK = { serving: "34, 197, 94", standby: "255, 255, 255" };
const EMBEDDED_CONNECTED_INK = "234, 179, 8";

// Country-level position of the dedicated Muse installation, never a host address.
const musePosition = sphere(104.2, 35.9);

function useMuseGpu(enabled: boolean) {
  const [gpu, setGpu] = useState<MuseGpu | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let current: AbortController | undefined;
    let timer = 0;
    const poll = async () => {
      const controller = new AbortController();
      current = controller;
      let next = null;
      try {
        const response = await fetch("/public/v1/muse-gpu", {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
        });
        if (response.ok) next = parseMuseGpu((await response.json()).gpu);
      } catch { /* Missing telemetry cannot count as online capacity. */ }
      if (!controller.signal.aborted) setGpu(next);
    };
    const stop = () => {
      window.clearInterval(timer);
      current?.abort();
    };
    const sync = () => {
      stop();
      if (document.hidden) return setGpu(null);
      void poll();
      timer = window.setInterval(poll, 4000);
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", sync);
    };
  }, [enabled]);
  return gpu;
}

export function NetworkPage({
  initialSnapshot,
  initialHistory,
  initialViewMode,
  animate = true,
}: {
  initialSnapshot?: NetworkSnapshot;
  initialHistory?: NetworkTelemetryHistory;
  initialViewMode?: NetworkViewMode;
  animate?: boolean;
}) {
  const [viewMode, setViewMode] = useState<NetworkViewMode>(() => initialViewMode
    ?? (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("view") === "globe" ? "globe" : "overview"));
  useEffect(() => {
    // The lazy route can mount after the browser tries to follow a fragment.
    const id = window.location.hash.slice(1);
    if (["live", "usage", "history", "activity", "nodes", "models"].includes(id)) {
      document.getElementById(id)?.scrollIntoView();
    }
  }, []);
  const [snapshot, setSnapshot] = useState(initialSnapshot ?? EMPTY_SNAPSHOT);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(initialSnapshot === undefined);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [comparisonsOpen, setComparisonsOpen] = useState(false);
  const [allJobs, setAllJobs] = useState(false);
  const [allModels, setAllModels] = useState(false);
  const [historyRange, setHistoryRange] = useState<NetworkHistoryRange>(initialHistory?.range ?? "30d");
  const [history, setHistory] = useState<NetworkTelemetryHistory | null>(initialHistory ?? null);
  const [historyLoading, setHistoryLoading] = useState(initialSnapshot === undefined && initialHistory === undefined);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const snapshotRequest = useRef<AbortController | null>(null);
  const historyRequest = useRef<AbortController | null>(null);

  const selectViewMode = useCallback((next: NetworkViewMode) => {
    setViewMode(next);
    setSelectedId(null);
    if (typeof window !== "undefined") {
      window.history.replaceState({}, "", next === "globe" ? "/network?view=globe" : "/network");
    }
  }, []);

  useEffect(() => {
    const syncFromLocation = () => setViewMode(new URLSearchParams(window.location.search).get("view") === "globe" ? "globe" : "overview");
    window.addEventListener("popstate", syncFromLocation);
    return () => window.removeEventListener("popstate", syncFromLocation);
  }, []);

  const refresh = useCallback(async () => {
    snapshotRequest.current?.abort();
    const controller = new AbortController();
    snapshotRequest.current = controller;
    try {
      const response = await fetch("/public/v1/snapshot", {
        cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
      });
      if (!response.ok) throw new Error(`Network snapshot returned HTTP ${response.status}.`);
      const next = await response.json() as NetworkSnapshot;
      if (controller.signal.aborted) return;
      setSnapshot(next);
      setError(null);
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof Error && caught.name === "TimeoutError"
        ? "The network snapshot timed out. Try again." : caught instanceof Error ? caught.message : "The network snapshot is unavailable.");
    } finally {
      if (snapshotRequest.current === controller) {
        snapshotRequest.current = null;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (initialSnapshot) return;
    let timer = 0;
    const updateVisibility = () => {
      window.clearInterval(timer);
      if (document.visibilityState === "hidden") {
        snapshotRequest.current?.abort();
        snapshotRequest.current = null;
        return;
      }
      void refresh();
      timer = window.setInterval(() => void refresh(), 15_000);
    };
    updateVisibility();
    document.addEventListener("visibilitychange", updateVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", updateVisibility);
      snapshotRequest.current?.abort();
      snapshotRequest.current = null;
    };
  }, [initialSnapshot, refresh]);

  const refreshHistory = useCallback(async () => {
    historyRequest.current?.abort();
    const controller = new AbortController();
    historyRequest.current = controller;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const response = await fetch(`/public/v1/history?range=${historyRange}`, {
        cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
      });
      if (!response.ok) throw new Error(`Network history returned HTTP ${response.status}.`);
      const next = await response.json() as NetworkTelemetryHistory;
      if (controller.signal.aborted) return;
      setHistory(next);
      setHistoryError(null);
    } catch (caught) {
      if (!controller.signal.aborted) setHistoryError(caught instanceof Error && caught.name === "TimeoutError"
        ? "The network history timed out. Try again." : caught instanceof Error ? caught.message : "The network history is unavailable.");
    } finally {
      if (historyRequest.current === controller) {
        historyRequest.current = null;
        if (!controller.signal.aborted) setHistoryLoading(false);
      }
    }
  }, [historyRange]);

  useEffect(() => {
    if (initialHistory) return;
    void refreshHistory();
    return () => {
      historyRequest.current?.abort();
      historyRequest.current = null;
    };
  }, [initialHistory, refreshHistory]);

  const visibleHistory = historyForRange(history, historyRange);
  function selectHistoryRange(next: NetworkHistoryRange) {
    if (next === historyRange) return;
    setHistoryRange(next);
    setHistoryLoading(true);
    setHistoryError(null);
  }

  const muse = useMuseGpu(!initialSnapshot);
  const museOnline = muse !== null;
  const museDetail = muse ? `Muse · RTX 3090 · ${muse.utilization}%` : "Muse · no live data";
  const metrics = useMemo(() => deriveNetworkMetrics(snapshot, muse), [snapshot, muse]);

  const dailyJobs = useMemo(() => deriveDailyJobs(visibleHistory?.samples ?? []), [visibleHistory]);

  const recentJobs = useMemo(() => snapshot.jobs
    .slice()
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)), [snapshot.jobs]);

  const nodes = useMemo<GlobeNode[]>(() => snapshot.workers.flatMap((worker) => {
    const city = placeWorker(worker.region);
    const near = city ? null : placeByCountry(worker.country, worker.id);
    const placement = city ?? (near ? { ...near, located: false, country: worker.country ?? null } : null);
    if (!placement) return [];
    return [{
      worker,
      vector: sphere(placement.lon, placement.lat),
      located: placement.located,
      country: placement.country,
      state: nodeState(worker),
      x: 0,
      y: 0,
      front: false,
    }];
  }), [snapshot.workers]);

  const unlocatedWorkers = snapshot.workers.length - nodes.length;
  // Connected machines without any location are counted, never placed on an invented spot.
  const orbitWorkers = useMemo(() => {
    const located = new Set(nodes.map((node) => node.worker.id));
    return snapshot.workers.filter((worker) => worker.connected && !located.has(worker.id));
  }, [snapshot.workers, nodes]);
  const busyWorkerIds = useMemo(() => new Set(snapshot.jobs
    .filter((job) => job.workerId && ["leasing", "running", "streaming"].includes(job.status))
    .map((job) => job.workerId as string)), [snapshot.jobs]);

  // Refs mirror the render inputs so the animation loop never re-subscribes and
  // never forces a React render per frame.
  const museRef = useRef(museOnline);
  museRef.current = museOnline;
  const nodesRef = useRef(nodes);
  const reduceMotion = useReducedMotion();
  const [paused, setPaused] = useState(false);
  const pauseRef = useRef(false);
  const playbackRef = useRef<(() => void) | null>(null);
  const clock = useRef(0);
  const cameraRef = useRef<{ yaw: number; tilt: number } | null>(null);
  const drawRef = useRef<(() => void) | null>(null);
  const selectedRef = useRef<string | null>(selectedId);
  const hoveredRef = useRef<string | null>(null);
  nodesRef.current = nodes;
  const busyRef = useRef(busyWorkerIds);
  busyRef.current = busyWorkerIds;
  selectedRef.current = selectedId;

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    const tokens = getComputedStyle(canvas);
    const channels = (token: string, fallback: string) => {
      const hex = tokens.getPropertyValue(token).trim().match(/^#([\da-f]{6})$/i)?.[1];
      return hex ? hex.match(/../g)!.map(value => parseInt(value, 16)).join(",") : fallback;
    };
    const ink = { serving: channels("--agent-success", INK.serving), standby: channels("--agent-fg", INK.standby) };

    const connectedInk = channels("--net-connected", EMBEDDED_CONNECTED_INK);
    const offlineInk = channels("--net-offline", ink.standby);
    const accent = tokens.getPropertyValue("--net-accent").trim();
    const linkInk = tokens.getPropertyValue("--net-land").trim();
    const ocean = tokens.getPropertyValue("--net-ocean").trim();
    const labelOutline = tokens.getPropertyValue("--net-label-outline").trim();
    const full = viewMode === "globe";
    const landInk = channels("--net-land", ink.standby);
    const visitor = viewMode === "globe" ? { lon: 12, lat: 30 } : visitorLocation();
    let targetYaw = -visitor.lon * (Math.PI / 180);
    let targetTilt = Math.max(-1, Math.min(1, visitor.lat * (Math.PI / 180) * 0.9));

    let focusPending = viewMode === "globe";
    let includeMuse = focusPending;
    const view = {
      yaw: cameraRef.current?.yaw ?? (reduceMotion || !animate ? targetYaw : targetYaw - 0.55),
      tilt: cameraRef.current?.tilt ?? (reduceMotion || !animate ? targetTilt : 0.18),
      velocity: 0,
      easing: !cameraRef.current && !reduceMotion && animate,
    };
    let width = 0;
    let height = 0;
    let centerX = 0;
    let centerY = 0;
    let radius = 0;
    const scratch: Vec3 = [0, 0, 0];

    const layout = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.imageSmoothingEnabled = false;
      centerX = width / 2;
      if (viewMode === "globe") {
        if (width <= 820) {
          centerY = (height - 204) / 2;
          radius = Math.min(width * .435, Math.max(80, (height - 500) / 2));
        } else {
          centerY = height / 2 + 20;
          radius = Math.min(width * .3, height * .39);
        }
      } else {
        // A square overview canvas fits the globe. The compact embedded view crops it at the horizon.
        radius = Math.min(width * 0.42, height * 0.9);
        centerY = height * 0.08 + radius;
      }
    };

    const draw = () => {
      if (!width || !height) return;
      const sinYaw = Math.sin(view.yaw);
      const cosYaw = Math.cos(view.yaw);
      const sinTilt = Math.sin(view.tilt);
      const cosTilt = Math.cos(view.tilt);
      const project = (source: ArrayLike<number>, offset: number) =>
        rotatePoint(source, offset, sinYaw, cosYaw, sinTilt, cosTilt, scratch);

      context.clearRect(0, 0, width, height);

      if (full) drawAtmosphere(context, centerX, centerY, radius, project, ocean || undefined, linkInk || undefined);

      // Sphere edge.
      context.strokeStyle = `rgba(${ink.standby},0.09)`;
      context.lineWidth = 1;
      context.beginPath();
      context.arc(centerX, centerY, radius, 0, Math.PI * 2);
      context.stroke();

      // Dim far-side cells keep the ocean hemisphere legible as the globe turns.
      const dot = full ? Math.min(3, Math.max(1.25, radius / 135)) : 2;
      context.fillStyle = `rgb(${landInk})`;
      for (let i = 0; i < LAND_POINTS.length; i += 3) {
        const point = project(LAND_POINTS, i);
        const z = point[2];
        if (z <= .02 && !full) continue;
        context.globalAlpha = full ? (z < 0 ? .065 : .16 + .63 * z) : .06 + .34 * z;
        context.fillRect(centerX + point[0] * radius, centerY - point[1] * radius, dot, dot);
      }
      context.globalAlpha = 1;

      // Country borders, cut wherever they cross the horizon.
      context.strokeStyle = `rgba(${ink.standby},0.2)`;
      context.lineWidth = 0.6;
      context.beginPath();
      for (const line of BORDER_LINES) {
        let pen = false;
        for (let vertex = 0; vertex < line.length / 3; vertex += 1) {
          const point = project(line, vertex * 3);
          if (point[2] > 0.02) {
            const x = centerX + point[0] * radius;
            const y = centerY - point[1] * radius;
            if (pen) context.lineTo(x, y);
            else context.moveTo(x, y);
            pen = true;
          } else {
            pen = false;
          }
        }
      }
      context.stroke();

      // Country-only placements are approximate.

      // Nodes. Screen positions are cached here for pointer hit-testing.
      context.font = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      context.textBaseline = "middle";
      const coincident = new Map<string, number>();
      for (const node of nodesRef.current) {
        const point = project(node.vector, 0);
        if (point[2] <= 0.02) {
          node.front = false;
          continue;
        }
        // Separate overlapping pins in screen pixels, keeping country coordinates intact.
        const key = node.vector.join(",");
        const index = coincident.get(key) ?? 0;
        coincident.set(key, index + 1);
        const offset = (viewMode === "globe" ? 15 : 6) * Math.sqrt(index);
        const x = centerX + point[0] * radius + Math.cos(index * 2.4) * offset;
        const y = centerY - point[1] * radius + Math.sin(index * 2.4) * offset;
        node.x = x;
        node.y = y;
        node.front = true;
        const ix = x | 0;
        const iy = y | 0;
        // Fade nodes in as they round the horizon so they never pop.
        const edge = Math.min(1, (point[2] - 0.02) * 4);
        const selected = node.worker.id === selectedRef.current;
        const hovered = node.worker.id === hoveredRef.current;

        const busy = busyRef.current.has(node.worker.id);
        if (busy || node.worker.connected) {
          const tone = busy ? ink.serving : connectedInk;
          context.fillStyle = `rgba(${tone},${(0.2 * edge).toFixed(2)})`;
          context.fillRect(ix - 4, iy - 4, 8, 8);
          context.fillStyle = `rgba(${tone},${edge.toFixed(2)})`;
          context.fillRect(ix - 2, iy - 2, 4, 4);
        } else {
          const alpha = (accent ? 1 : node.state === "standby" ? 0.8 : 0.34) * edge;
          context.fillStyle = `rgba(${offlineInk},${alpha.toFixed(2)})`;
          context.fillRect(ix - 2, iy - 2, 4, 4);
        }

        if (selected || hovered) {
          context.strokeStyle = selected ? `rgba(${ink.serving},0.95)` : `rgba(${ink.standby},0.7)`;
          context.lineWidth = 1;
          context.strokeRect(ix - 6.5, iy - 6.5, 13, 13);
          const label = (node.located ? node.worker.region : shortId(node.worker.id)).toLowerCase();
          const textWidth = context.measureText(label).width;
          const textX = ix + 11 + textWidth > width - 4 ? ix - 11 - textWidth : ix + 11;
          context.fillStyle = selected ? `rgba(${ink.serving},0.95)` : `rgba(${ink.standby},0.85)`;
          context.fillText(label, textX, iy);
        }
      }

      // Schematic arcs connect visible locations, never individual requests.
      const pins = nodesRef.current.filter(n => n.front && n.worker.connected).slice(0, 12);
      const remote = museRef.current ? project(musePosition, 0) : null;
      const managed = remote && remote[2] > 0.02
        ? { x: centerX + remote[0] * radius, y: centerY - remote[1] * radius } : null;
      const anchor = managed ?? pins.shift();
      if (!anchor) return;
      context.save();
      pins.slice(0, 5).forEach((pin, i) => {
        const length = Math.hypot(pin.x - anchor.x, pin.y - anchor.y);
        const lift = Math.min(radius * 0.68, 22 + length * (0.2 + 0.09 * i));
        context.beginPath();
        context.moveTo(pin.x, pin.y);
        const cx = (pin.x + anchor.x) / 2 + (i % 2 ? -1 : 1) * 12;
        const cy = (pin.y + anchor.y) / 2 - lift;
        context.quadraticCurveTo(cx, cy, anchor.x, anchor.y);
        context.strokeStyle = i === 0 ? accent || "#c8ff85" : linkInk || "#73eacf";
        context.globalAlpha = i === 0 ? 0.9 : 0.55;
        context.lineWidth = 1.25;
        context.stroke();
        if (full && animate && !reduceMotion && length > 45) {
          const t = (clock.current / (5300 + 600 * i) + i * .37) % 1;
          const u = 1 - t;
          const x = u * u * pin.x + 2 * u * t * cx + t * t * anchor.x;
          const y = u * u * pin.y + 2 * u * t * cy + t * t * anchor.y;
          context.fillStyle = accent || "#e5ffb0";
          context.globalAlpha = .22;
          context.beginPath();
          context.arc(x, y, 5, 0, 2 * Math.PI);
          context.fill();
          context.globalAlpha = 1;
          context.fillRect(x - 1.75, y - 1.75, 3.5, 3.5);
        }
      });
      if (managed) {
        context.globalAlpha = 1;
        context.fillStyle = accent || "#d7ff90";
        context.fillRect(managed.x - 4, managed.y - 4, 8, 8);
        context.textAlign = managed.x + 48 > width ? "right" : "left";
        const labelX = managed.x + (context.textAlign === "right" ? -9 : 9);
        context.strokeStyle = labelOutline || "#0d2223";
        context.lineWidth = 4;
        context.lineJoin = "round";
        context.strokeText("Muse", labelX, managed.y);
        context.fillText("Muse", labelX, managed.y);
      }
      context.restore();
    };

    const shortestAngle = (from: number, to: number, fraction: number) => {
      const delta = ((((to - from + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;
      return from + delta * fraction;
    };

    let frame = 0;
    let previous = 0;
    let resumeAt = 0;
    let inViewport = typeof IntersectionObserver === "undefined";
    const shouldAnimate = () => animate && !reduceMotion && (!full || !pauseRef.current) && document.visibilityState === "visible" && inViewport;
    const tick = (timestamp: number) => {
      frame = 0;
      if (!shouldAnimate()) return;
      if (full && previous && timestamp - previous < 30) {
        frame = window.requestAnimationFrame(tick);
        return;
      }
      const elapsed = previous ? Math.min(timestamp - previous, 80) : 16;
      const frames = elapsed / (1000 / 60);
      previous = timestamp;
      if (full) clock.current += elapsed;
      if (dragRef.current) {
        // The pointer owns the camera.
      } else if (Math.abs(view.velocity) > 0.0003) {
        const decay = 0.93 ** frames;
        view.yaw += view.velocity * (1 - decay) / (1 - 0.93);
        view.velocity *= decay;
      } else if (view.easing) {
        const fraction = 1 - 0.95 ** frames;
        view.yaw = shortestAngle(view.yaw, targetYaw, fraction);
        view.tilt += (targetTilt - view.tilt) * fraction;
        if (Math.abs(shortestAngle(view.yaw, targetYaw, 1) - view.yaw) < 0.01
          && Math.abs(targetTilt - view.tilt) < 0.01) {
          view.easing = false;
        }
      } else if (!full || (!selectedRef.current && !hoveredRef.current && timestamp >= resumeAt)) {
        view.yaw += (full ? .00135 : .0016) * frames;
      }
      draw();
      if (!dragRef.current) {
        frame = window.requestAnimationFrame(tick);
      } else previous = 0;
    };
    const updateAnimation = () => {
      if (!shouldAnimate()) {
        window.cancelAnimationFrame(frame);
        frame = 0;
        previous = 0;
        return;
      }
      if (!frame) frame = window.requestAnimationFrame(tick);
    };
    playbackRef.current = updateAnimation;
    const intersectionObserver = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries) => {
      inViewport = entries[0]?.isIntersecting ?? false;
      updateAnimation();
    });
    intersectionObserver?.observe(canvas);
    document.addEventListener("visibilitychange", updateAnimation);

    // Pointer handling lives here so it can mutate the camera without a render.
    const pointerPosition = (event: PointerEvent) => {
      const bounds = canvas.getBoundingClientRect();
      return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    };
    const nodeAt = (x: number, y: number) => {
      let best: GlobeNode | null = null;
      let bestDistance = 14;
      for (const node of nodesRef.current) {
        if (!node.front) continue;
        const distance = Math.abs(node.x - x) + Math.abs(node.y - y);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = node;
        }
      }
      return best;
    };

    const onPointerDown = (event: PointerEvent) => {
      focusPending = false;
      includeMuse = false;
      dragRef.current = { x: event.clientX, y: event.clientY, moved: false };
      view.velocity = 0;
      view.easing = false;
      canvas.setPointerCapture(event.pointerId);
      canvas.classList.add("dragging");
    };
    const onPointerMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (drag) {
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        const gain = 1 / (radius || 300);
        view.yaw += dx * gain;
        view.tilt = Math.max(-1.2, Math.min(1.2, view.tilt + dy * gain));
        view.velocity = dx * gain;
        if (Math.abs(dx) + Math.abs(dy) > 0) drag.moved = drag.moved || Math.abs(dx) + Math.abs(dy) > 5;
        drag.x = event.clientX;
        drag.y = event.clientY;
        draw();
        return;
      }
      const { x, y } = pointerPosition(event);
      const hit = nodeAt(x, y);
      const hitId = hit?.worker.id ?? null;
      if (hitId !== hoveredRef.current) {
        hoveredRef.current = hitId;
        canvas.style.cursor = hit ? "pointer" : "";
        draw();
      }
    };
    const onPointerUp = (event: PointerEvent) => {
      const drag = dragRef.current;
      dragRef.current = null;
      canvas.classList.remove("dragging");
      resumeAt = performance.now() + 2200;
      hoveredRef.current = null;
      if (!shouldAnimate()) view.velocity = 0;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      updateAnimation();
      if (drag && !drag.moved) {
        const { x, y } = pointerPosition(event);
        const hit = nodeAt(x, y);
        setSelectedId(hit ? hit.worker.id : null);
      }
    };
    const onPointerCancel = () => {
      dragRef.current = null;
      canvas.classList.remove("dragging");
      updateAnimation();
    };
    const clearHover = () => { hoveredRef.current = null; };
    canvas.addEventListener("pointerleave", clearHover);
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerCancel);

    let resizeTimer = 0;
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        layout();
        draw();
      }, 40);
    };
    // The canvas' CSS box changes when Overview/Globe changes. Observing the
    // element itself keeps its bitmap and projection in lockstep with that box;
    // a window resize listener alone leaves the previous bitmap stretched.
    const resizeObserver = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
        layout();
        draw();
      });
    resizeObserver?.observe(canvas);
    window.addEventListener("resize", onResize);

    // Wait for the first mappable connection. Later refreshes leave the camera alone.
    drawRef.current = () => {
      const focus = (focusPending || (includeMuse && museRef.current)) && nodesRef.current.find(node => node.worker.connected);
      if (focus && !pauseRef.current) {
        focusPending = false;
        const [x, y, z] = focus.vector;
        const [mx, my, mz] = museRef.current ? musePosition : [0, 0, 0] as const;
        if (museRef.current) includeMuse = false;
        targetYaw = -Math.atan2(x + mx, z + mz);
        targetTilt = Math.atan2(y + my, Math.hypot(x + mx, z + mz));
        if (shouldAnimate()) {
          view.easing = true;
          updateAnimation();
        } else {
          view.yaw = targetYaw;
          view.tilt = targetTilt;
        }
      }
      draw();
    };
    layout();
    drawRef.current();
    updateAnimation();

    return () => {
      cameraRef.current = { yaw: view.yaw, tilt: view.tilt };
      dragRef.current = null;
      canvas.classList.remove("dragging");
      drawRef.current = null;
      playbackRef.current = null;
      hoveredRef.current = null;
      window.cancelAnimationFrame(frame);
      window.clearTimeout(resizeTimer);
      intersectionObserver?.disconnect();
      document.removeEventListener("visibilitychange", updateAnimation);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", onResize);
      canvas.removeEventListener("pointerleave", clearHover);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerCancel);
    };
  }, [animate, viewMode, reduceMotion]);

  useEffect(() => { drawRef.current?.(); }, [nodes, busyWorkerIds, selectedId, museOnline]);

  const selectedNode = nodes.find((node) => node.worker.id === selectedId) ?? null;
  const hasData = snapshot.capturedAt !== EMPTY_SNAPSHOT.capturedAt;
  // Models in service, merged from the former Stats page: public models first, tests last.
  // Every worker record, online first, as the former Stats ledger listed them.
  const devices = useMemo(() => groupDevices(snapshot.workers), [snapshot.workers]);
  const modelRows = useMemo(() => {
    const recentTokens = new Map<string, number>();
    snapshot.jobs.forEach((job) => recentTokens.set(job.model, (recentTokens.get(job.model) ?? 0) + job.inputTokens + job.outputTokens));
    return snapshot.models.map((model) => ({ ...model, recentTokens: recentTokens.get(model.id) ?? 0 })).sort((a, b) => Number(isTestModel(a.id)) - Number(isTestModel(b.id)) || b.replicas - a.replicas || b.recentTokens - a.recentTokens);
  }, [snapshot]);
  const stale = hasData && Date.now() - Date.parse(snapshot.capturedAt) > 60_000;
  const observed = (value: string | number) => hasData ? String(value) : "—";

  useEffect(() => {
    if (selectedId && !snapshot.workers.some((worker) => worker.id === selectedId)) {
      setSelectedId(null);
    }
  }, [selectedId, snapshot.workers]);

  useEffect(() => {
    if (!selectedId) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setSelectedId(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId]);

  const inactive = nodes.filter((node) => node.state !== "serving").slice(0, 3);

  const copyCommand = useCallback(() => {
    const done = () => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_400);
    };
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(SNAPSHOT_COMMAND).then(done, done);
      return;
    }
    done();
  }, []);

  const publicOverview = viewMode === "overview" && !embeddedInAgent();
  const shownJobs = publicOverview && allJobs ? recentJobs : recentJobs.slice(0, publicOverview ? PREVIEW_ROWS : 8);
  const shownModels = publicOverview && allModels ? modelRows : modelRows.slice(0, publicOverview ? PREVIEW_ROWS : 16);
  const heading = <div className="net-heading">
    <UiHeading as="h1" className={!publicOverview ? "net-visually-hidden" : "net-overview-title"}>
      {embeddedInAgent() ? "Mycellios network" : "The distributed AI network."}
    </UiHeading>
    {viewMode === "overview" && <div className="net-freshness">
      <span role="status" className="net-freshness-badge" data-state={error || stale ? "warning" : loading ? "connecting" : "live"}>
        {error ? hasData ? "Last verified snapshot" : "Network unavailable" : loading ? "Connecting" : stale ? "Delayed" : "Live"}
      </span>
      {hasData && <time dateTime={snapshot.capturedAt}>Updated {relativeTime(snapshot.capturedAt)}</time>}
    </div>}
  </div>;
  const completed = <span><strong>{observed(snapshot.summary.completedJobs.toLocaleString("en-US"))}</strong>completed jobs{publicOverview && " in total"}</span>;
  const connected = <span><strong>{observed(snapshot.summary.connected)}</strong>connected nodes</span>;
  const ready = <span><strong>{observed(snapshot.summary.online)}</strong>nodes ready</span>;
  const gpus = <span><strong>{observed(metrics.gpuCount)}</strong>GPUs online{!publicOverview && <small>{museDetail}</small>}</span>;
  const models = <span><strong>{observed(metrics.listedModels)}</strong>models listed</span>;
  const active = <span><strong>{observed(metrics.activeJobs.length)}</strong>active tasks</span>;
  const memory = <span><strong>{observed(formatMemory(metrics.memoryGb))}</strong>GPU memory</span>;

  return <>{!embeddedInAgent() && <LandingHeader active="network" tone="dark" />}<main className={`net net-view-${viewMode}${embeddedInAgent() ? " net-embedded" : ""}`} data-qa="network">
    {publicOverview && <NetworkMargins />}
    <div className="net-stage" id={publicOverview ? "live" : undefined}>
      {viewMode === "globe" && <canvas
        ref={canvasRef}
        className="net-globe"
        aria-label={`Interactive globe showing ${nodes.length} Mycellios worker records with reported regional locations`}
        role="img"
      />}

      <header className={viewMode === "overview" ? "net-dashboard-head" : "net-globe-tools"}>
        {publicOverview ? <nav className="net-section-links" aria-label="Network sections">
          <UiLink href="#live"><span>01</span> Live</UiLink>
          <span aria-hidden="true">·</span>
          <UiLink href="#usage"><span>02</span> Usage</UiLink>
          <span aria-hidden="true">·</span>
          <UiLink href="/engine">Engine <ExternalLink size={14} aria-hidden="true" /></UiLink>
        </nav> : heading}
        <div className="net-hud net-view-switcher" role="group" aria-label="Network view">
          <UiButton type="button" className={viewMode === "overview" ? "active" : ""} aria-pressed={viewMode === "overview"} onClick={() => selectViewMode("overview")}>
            <LayoutDashboard size={16} aria-hidden="true" /> Overview
          </UiButton>
          <UiButton type="button" className={viewMode === "globe" ? "active" : ""} aria-pressed={viewMode === "globe"} onClick={() => selectViewMode("globe")}>
            <Globe2 size={16} aria-hidden="true" /> Globe
          </UiButton>
          {viewMode === "globe" && animate && !reduceMotion && <UiButton type="button"
            aria-label={paused ? "Resume rotation" : "Pause rotation"}
            onClick={() => {
              pauseRef.current = !paused;
              setPaused(!paused);
              playbackRef.current?.();
            }}>
            {paused ? <Play size={14} /> : <Pause size={14} />}
          </UiButton>}
        </div>
      </header>

      {viewMode === "overview" && <section className="net-dashboard" aria-label="Live network overview">
        <UiCard className="net-dashboard-visuals">
          <UiCard className="net-globe-card">
            <canvas
              ref={canvasRef}
              className="net-globe"
              aria-label={hasData ? `Interactive globe showing ${nodes.length} Mycellios worker records with reported regional locations` : "Interactive globe awaiting network snapshot"}
              role="img"
            />
            <div className="net-globe-key" aria-label="Machine states"><span><i className="busy" />running inference</span><span><i className="connected" />connected</span><span>Illustrative links</span></div>
            <header><span>NODE LOCATIONS</span><strong>{hasData ? metrics.regions ? `${metrics.regions} reported ${metrics.regions === 1 ? "region" : "regions"}` : snapshot.summary.connected ? "Locations not reported" : "No connected nodes" : "Awaiting snapshot"}</strong></header>
            <UiButton type="button" onClick={() => selectViewMode("globe")} aria-label="Open full-screen globe"><ArrowRight /></UiButton>
          </UiCard>
          {publicOverview ? <div className="net-live-copy">
            {heading}
            <UiText>Computers on the network run AI models together. Share your computing power and earn Credits for verified work.</UiText>
            <UiLink href="/earn" variant="primary" size="lg" className="net-earn">Start earning <ArrowRight size={16} aria-hidden="true" /></UiLink>
            <div className="net-live-figures">{connected}{gpus}{memory}</div>
          </div> : <div className="net-summary">
            {completed}{connected}{ready}{gpus}{models}{active}{memory}
          </div>}
        </UiCard>
      </section>}

      <div className="net-hud net-legend" role="list" aria-label="Node state legend">
        <span role="listitem">Illustrative links</span>
        {orbitWorkers.length > 0 && <span role="listitem">{orbitWorkers.length} connected · location unavailable</span>}
        <span role="listitem"><i className="busy" style={{ background: "#22c55e" }} />running inference</span>
        <span role="listitem"><i className="linked" />connected</span>
        <span role="listitem"><i className="offline" style={{ background: "rgba(255,255,255,0.28)" }} />offline</span>
      </div>

      <div className="net-hud net-stats net-stats-left" aria-label="Network capacity">
        <Stat value={observed(metrics.gpuCount)} label="GPUS ONLINE" detail={museDetail} />
        <Stat value={observed(metrics.regions)} label="REGIONS" />
        <Stat value={observed(metrics.listedModels)} label="MODELS LISTED" />
      </div>

      <div
        className={`net-hud net-stats net-stats-right${selectedNode ? " hidden" : ""}`}
        aria-label="Network activity"
      >
        <Stat value={observed(metrics.activeJobs.length)} label="ACTIVE TASKS" />
        <Stat value={observed(metrics.tokensServed.toLocaleString("en-US"))} label="TOKENS IN RECENT JOBS" />
        <Stat value={observed(formatMemory(metrics.memoryGb))} unit label="REGISTERED GPU MEMORY" />
      </div>

      <div className="net-hud net-ticker">
        <div className="net-ticker-label">{inactive.length > 0 ? "nodes not serving" : "node activity"}</div>
        {inactive.length === 0
          ? <div className="net-ticker-row empty">
              {!hasData ? "Waiting for network snapshot." : nodes.length === 0 ? snapshot.workers.length ? "No mappable locations reported yet." : "Waiting for the first node." : "Every mapped worker is serving."}
            </div>
          : inactive.map((node, index) => <div
              key={node.worker.id}
              className="net-ticker-row"
              style={{ opacity: 1 - index * 0.28 }}
            >
              <span className="mark">▸</span>
              <b>{describeHardware(node.worker)}</b>
              {` ${node.state === "standby" ? "on standby" : node.state} · `}
              <span className="loc">
                {node.located ? `${node.worker.region}${node.country ? `, ${node.country}` : ""}` : node.country ?? "region not announced"}
              </span>
            </div>)}
      </div>

      <div className="net-hud net-cmd">
        <code><span>{SNAPSHOT_COMMAND}</span></code>
        <UiButton type="button" onClick={copyCommand}>{copied ? "copied" : "copy"}</UiButton>
      </div>

      <div className="net-hud net-status">
        <span className={error || stale ? "degraded" : ""}>
          <i />
          {error ? "REFRESH FAILED" : loading ? "CONNECTING" : stale ? "STALE" : "LIVE"}
        </span>
        <span>{hasData ? `${relativeTime(snapshot.capturedAt)} · v${snapshot.version}` : "—"}</span>
        <UiLink href="/earn">connect a device →</UiLink>
      </div>

      {selectedNode && <NodePanel
        node={selectedNode}
        jobs={snapshot.jobs.filter((job) => job.workerId === selectedNode.worker.id)}
        onClose={() => setSelectedId(null)}
      />}

      {!loading && !error && nodes.length === 0 && <div className="net-empty">
        <strong>{snapshot.workers.length ? "Waiting for reported locations" : "No nodes announced"}</strong>
        <span>{snapshot.workers.length ? `${unlocatedWorkers === 1 ? "One node has" : `${unlocatedWorkers} nodes have`} not reported a supported city or country. They are still included in the network totals.` : "The coordinator is reachable, but no worker is currently visible."}</span>
        <UiLink href="/dashboard?view=nodes">Review worker regions →</UiLink>
      </div>}

      {error && <div className="net-error" role="alert">
        <span>{hasData ? "Live refresh failed. Showing the last successful snapshot." : error}</span>
        <UiButton onClick={() => void refresh()}>Retry</UiButton>
      </div>}
    </div>

    <section className="net-data" id="network-evidence" aria-labelledby="net-data-title">
      <div className="net-data-shell">
        <UiHeading as="h2" className="net-visually-hidden" id="net-data-title">Network details</UiHeading>
        <section id="history" className="net-wall" aria-labelledby="net-wall-network-title">
          <header className="net-wall-head" id={publicOverview ? "usage" : undefined}>
            {publicOverview ? <div className="net-usage-total">
              <UiHeading as="h2" id="net-wall-network-title"><span>02</span> Usage</UiHeading>
              {completed}
            </div> : <UiHeading as="h2" id="net-wall-network-title">Network history</UiHeading>}
            <div className="net-range" role="group" aria-label={publicOverview ? "Network history range" : "History range"}>
              {HISTORY_RANGES.map(({ value, label }) => <UiButton type="button" key={value} className={historyRange === value ? "active" : ""} aria-pressed={historyRange === value} onClick={() => selectHistoryRange(value)}>{label}</UiButton>)}
            </div>
          </header>

          {historyError && <div className="net-history-alert" role="alert"><Database /><span><strong>History unavailable</strong>{historyError}</span><UiButton type="button" onClick={() => void refreshHistory()}><RefreshCw />Retry</UiButton></div>}
          {historyLoading && !visibleHistory && <div className="net-history-loading" role="status"><span />Reading persisted samples…</div>}
          {visibleHistory && visibleHistory.samples.length > 0 ? <div className="net-wall-grid">
            {publicOverview && <PeriodStats samples={visibleHistory.samples} buckets={dailyJobs} />}
            <StripedBarChart
              full={publicOverview}
              title="Jobs completed per day"
              note={!publicOverview ? "Daily totals in UTC" : visibleHistory.samples.length < 2 ? "1 sample · Waiting for the next reading" : `Daily totals in UTC · ${visibleHistory.samples.length} samples`}
              buckets={dailyJobs}
            />
            <StepAreaChart
              featured={publicOverview}
              title="Online capacity (GB)"
              note="Shared GPU memory"
              samples={visibleHistory.samples}
              metric="offeredVramMb"
              divisor={1024}
              unit="GB"
              tone="bronze"
            />
            <StepLineChart
              featured={publicOverview}
              highResolution
              title="Nodes online"
              note={`sampled every ${visibleHistory.intervalMinutes} min · ${visibleHistory.samples.length} sample${visibleHistory.samples.length === 1 ? "" : "s"}`}
              samples={visibleHistory.samples}
              metric="onlineNodes"
              unit="nodes"
              tone="ivory"
            />
            {publicOverview && <div className="net-comparisons net-usage-trends">
              <LoadAndModels samples={visibleHistory.samples} />
            </div>}
            <NetworkDisclosure enabled={publicOverview} label="More metrics" open={comparisonsOpen} onOpenChange={setComparisonsOpen}>
              <div className="net-comparisons">
                <DashboardChart title="Memory availability" unit="GB" samples={visibleHistory.samples} series={[{ key: "offeredVramMb", label: "Online", tone: "bronze", divisor: 1024 }, { key: "freeVramMb", label: "Free", tone: "sage", divisor: 1024 }]} />
                <DashboardChart title="Node availability" unit="nodes" samples={visibleHistory.samples} series={[{ key: "connectedNodes", label: "Connected", tone: "ink" }, { key: "onlineNodes", label: "Online", tone: "sage" }]} />
                {!publicOverview && <LoadAndModels samples={visibleHistory.samples} embedded />}
                <DashboardChart title="Completed work" unit="jobs" samples={visibleHistory.samples} series={[{ key: "completedJobs", label: "Completed", tone: "sage" }]} />
              </div>
            </NetworkDisclosure>
          </div> : !historyLoading && !historyError ? <div className="net-no-history"><strong>No historical samples yet.</strong><span>The first observation will appear after the coordinator persists it.</span></div> : null}
        </section>

        <section id="activity" className="net-wall" aria-labelledby="net-wall-activity-title">
          <header className="net-wall-head">
            <UiHeading as="h2" id="net-wall-activity-title">Recorded activity</UiHeading>
            <span className="net-wall-note">Latest jobs first</span>
          </header>
          <div className="net-wall-panel net-wall-activity">
            {recentJobs.length > 0 ? <div className="net-wall-activity-table" role="table" aria-label="Recent jobs">
              <div className="net-wall-activity-row head" role="row"><span>job</span><span>model</span><span>status</span><span>tokens</span><span>age</span></div>
              {shownJobs.map((job) => <div className="net-wall-activity-row" role="row" key={job.id}>
                <span className="id">{shortId(job.id)}</span>
                <span title={job.model}>{publicModelLabel(job.model)}</span>
                <UiBadge className={`status s-${job.status}`}>{job.status}</UiBadge>
                <span>{(job.inputTokens + job.outputTokens).toLocaleString("en-US")}<small className="net-mobile-unit"> tokens</small></span>
                <span>{relativeTime(job.updatedAt)}</span>
              </div>)}
            </div> : <div className="net-wall-empty"><strong>No jobs observed in the current snapshot.</strong><span>Completed and in-flight jobs appear here as the coordinator records them.</span></div>}
          </div>
          {publicOverview && recentJobs.length > PREVIEW_ROWS && <ListToggle label="recent jobs" expanded={allJobs} onChange={setAllJobs} />}
        </section>

        <section className="net-ledger" id="models" aria-labelledby="net-models-title">
          <header className="net-section-head">
            <div><span className="net-kicker">MODELS</span><UiHeading as="h2" id="net-models-title">Models</UiHeading></div>
          </header>
          {publicOverview && <div className="net-live-details" role="group" aria-label="Live inventory">{ready}{models}{active}</div>}
          <UiCard className="net-managed-model">
            <div>
              <strong>Muse Glimmer 1.5 30B</strong>
              <span>Managed by Mycellios{muse && ` · RTX 3090 · ${muse.utilization}% GPU · ${formatMemory(muse.usedMiB / 1024)} / 24 GB VRAM`}</span>
              <UiText>Check availability, Credit prices and external processing permissions in Agent under Settings → Models.</UiText>
            </div>
            {!embeddedInAgent() && <UiLink href={MARKETING_AGENT_URL}>Open Agent <ExternalLink size={14} /></UiLink>}
          </UiCard>
          {modelRows.length > 0 ? <div className="net-ledger-table" role="table" aria-label="Models on public nodes">
            <div className="net-ledger-row head" role="row"><span>Model on public nodes</span><span>Replicas</span><span>Pipelines</span><span>Recent tokens</span><span /></div>
            {shownModels.map((model) => <div className="net-ledger-row" role="row" key={model.id}>
              <span><strong>{publicModelLabel(model.id)}</strong><small>{model.id}</small></span>
              <span>{model.replicas.toLocaleString("en-US")}<small className="net-mobile-unit"> replicas</small></span>
              <span>{model.pipelines.toLocaleString("en-US")}<small className="net-mobile-unit"> pipelines</small></span>
              <span>{model.recentTokens.toLocaleString("en-US")}<small className="net-mobile-unit"> tokens</small></span>
              <span />
            </div>)}
          </div> : <UiText className="net-inventory-note">
            {hasData ? "No models are currently running on public nodes." : "Waiting for public node data."}
          </UiText>}
          {publicOverview && modelRows.length > PREVIEW_ROWS && <ListToggle label="public models" expanded={allModels} onChange={setAllModels} />}
        </section>

        <section id="nodes" className="net-ledger" aria-labelledby="net-ledger-title">
          <header className="net-section-head">
            <UiHeading as="h2" id="net-ledger-title">Network nodes</UiHeading>
            <UiLink href="/earn">Connect a device <ArrowRight /></UiLink>
          </header>
          {hasData && <UiText className="net-inventory-note">
            {snapshot.summary.registered.toLocaleString("en-US")} registered nodes · {snapshot.summary.online} ready for work
          </UiText>}
          {devices.length ? <NetworkDisclosure enabled={publicOverview} label="Node hardware">
            <div className="net-fleet">
              {(["Connected", "Offline"] as const).map(group => {
                const rows = devices.filter(row => row.connected === (group === "Connected"));
                if (!rows.length) return null;
                return <UiCard key={group} className="net-fleet-group">
                  <UiHeading as="h3"><i aria-hidden="true" className={group === "Connected" ? "linked" : "disconnected"} />{group} · {rows.reduce((sum, row) => sum + row.count, 0)}</UiHeading>
                  <div className="net-device-head"><span>Hardware</span><span>Jobs completed</span></div>
                  <ul>
                    {rows.map(row => <li key={row.key}>
                      <Cpu size={17} aria-hidden="true" />
                      <div>
                        <strong>{row.count > 1 && `${row.count} × `}{row.label}</strong>
                        <small>{row.memory > 0 && `${formatMemory(row.memory / 1024)}${row.count > 1 ? " each" : ""} · `}
                          {row.connected ? row.ready ? "Ready" : "Not ready" : `${row.count > 1 ? "Most recent connection" : "Last seen"} ${relativeTime(row.lastSeen)}`}
                        </small>
                      </div>
                      <span>{row.jobs.toLocaleString("en-US")}</span>
                    </li>)}
                  </ul>
                </UiCard>;
              })}
            </div>
          </NetworkDisclosure> : <div className="net-ledger-empty">{hasData ? "No nodes are present in the current snapshot." : "Awaiting network snapshot."}</div>}
          <UiText className="net-inventory-note">Only devices marked ready can take new jobs. Completed jobs are lifetime totals for each group.</UiText>
        </section>
        <footer className="net-source">
          <span>Latest snapshot <strong>{hasData ? relativeTime(snapshot.capturedAt) : loading ? "connecting" : "unavailable"}</strong>{visibleHistory && ` · History sampled every ${visibleHistory.intervalMinutes} min`}</span>
          <UiLink href="/docs/protocol">Network guide <ExternalLink /></UiLink>
          <UiLink href="https://github.com/Mycellios/mycellios" target="_blank" rel="noreferrer">Source code <ExternalLink /></UiLink>
        </footer>
      </div>
    </section>
  </main></>;
}

function NetworkDisclosure({ enabled, label, children, open, onOpenChange }: {
  enabled: boolean;
  label: string;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  if (!enabled) return <>{children}</>;
  return <Disclosure className="net-disclosure" open={open} onToggle={event => onOpenChange?.(event.currentTarget.open)}>
    <DisclosureSummary>{label}<ChevronDown size={16} aria-hidden="true" /></DisclosureSummary>
    {children}
  </Disclosure>;
}

function ListToggle({ label, expanded, onChange }: { label: string; expanded: boolean; onChange: (next: boolean) => void }) {
  return <UiButton type="button" className="net-list-toggle" aria-expanded={expanded} onClick={() => onChange(!expanded)}>
    {expanded ? "Show fewer" : "Show all"} {label}<ChevronDown size={16} aria-hidden="true" />
  </UiButton>;
}

function LoadAndModels({ samples, embedded = false }: { samples: NetworkTelemetrySample[]; embedded?: boolean }) {
  const models = <DashboardChart detailed={!embedded} title="Models and replicas" unit="models" samples={samples} series={[{ key: "activeModels", label: "Models", tone: "ink" }, { key: "modelReplicas", label: "Replicas", tone: "bronze" }]} />;
  const load = <DashboardChart detailed={!embedded} title="Inference load" unit="jobs" samples={samples} series={[{ key: "inflightJobs", label: "In flight", tone: "bronze" }, { key: "runningJobs", label: "Running", tone: "sage" }]} />;
  return embedded ? <>{models}{load}</> : <>{load}{models}</>;
}

function PeriodStats({ samples, buckets }: { samples: NetworkTelemetrySample[]; buckets: DailyJobBucket[] }) {
  const peak = (key: "offeredVramMb" | "onlineNodes") => samples.reduce((max, sample) => Math.max(max, sample[key]), 0);
  const jobs = buckets.reduce((total, bucket) => total + bucket.count, 0);
  const peakJobs = buckets.reduce((max, bucket) => Math.max(max, bucket.count), 0);
  const jobValue = (value: number) => samples.length < 2 ? "—" : value.toLocaleString("en-US");
  return <div className="net-period-stats" aria-live="polite">
    <span><strong>{jobValue(jobs)}</strong>jobs completed in this period</span>
    <span><strong>{jobValue(peakJobs)}</strong>peak jobs per UTC day</span>
    <span><strong>{formatMemory(peak("offeredVramMb") / 1024)}</strong>peak GPU memory</span>
    <span><strong>{peak("onlineNodes").toLocaleString("en-US")}</strong>peak online nodes</span>
  </div>;
}

export function groupDevices(workers: readonly NetworkWorker[]) {
  const groups = new Map<string, {
    key: string; label: string; connected: boolean; ready: boolean; memory: number;
    count: number; jobs: number; lastSeen: string;
  }>();
  for (const worker of workers) {
    const label = publicHardwareLabel(worker).replace(/\(tm\)|\(r\)/gi, "").replace("CPU · system memory", "CPU");
    const ready = worker.connected && worker.status === "online";
    // Offline memory is unavailable. Group past jobs by hardware alone.
    const memory = worker.connected ? worker.offeredVramMb : 0;
    const key = JSON.stringify([label, worker.connected, ready, memory]);
    const group = groups.get(key) ?? {
      key, label, connected: worker.connected, ready, memory,
      count: 0, jobs: 0, lastSeen: worker.lastSeenAt,
    };
    group.count++;
    group.jobs += worker.jobsCompleted;
    if (Date.parse(worker.lastSeenAt) > Date.parse(group.lastSeen)) group.lastSeen = worker.lastSeenAt;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => Number(b.ready) - Number(a.ready) || b.jobs - a.jobs || b.memory - a.memory);
}

type WallTone = "ivory" | "bronze" | "sage";

interface WallChartGeo {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  plotWidth: number;
  plotHeight: number;
  ceiling: number;
  x: (index: number) => number;
  y: (value: number) => number;
}

interface WallTipLine {
  label: string;
  value: string;
  tone?: WallTone;
}

/**
 * Shared chart frame: y ticks at 0/mid/max, three x labels, a pointer-driven
 * vertical guide and a small mono tooltip. The hover is pure React state on
 * pointer events, so server rendering never touches window.
 */
function WallChartFrame({ count, max, banded = false, featured = false, compact = false, xLabels, tooltip, ariaLabel, children }: {
  count: number;
  max: number;
  banded?: boolean;
  featured?: boolean;
  compact?: boolean;
  xLabels: [string, string, string];
  tooltip: (index: number) => { title: string; lines: WallTipLine[] };
  ariaLabel: string;
  children: (geo: WallChartGeo) => ReactNode;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [observedWidth, setObservedWidth] = useState<number | null>(null);
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const measure = () => {
      const nextWidth = Math.round(svg.getBoundingClientRect().width);
      if (nextWidth > 0) setObservedWidth(nextWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);

  const baseWidth = compact ? 480 : 720;
  const baseHeight = compact ? 190 : 220;
  const width = observedWidth ?? baseWidth;
  const height = observedWidth === null ? baseHeight : featured ? Math.min(252, Math.max(176, width / 4)) : 144;
  const left = featured ? Math.max(46, 12 + formatChartValue(max).length * 8) : 46;
  const right = 14;
  const top = 16;
  const bottom = 30;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const ceiling = Math.max(1, max);
  const x = banded
    ? (index: number) => left + ((index + 0.5) / Math.max(count, 1)) * plotWidth
    : (index: number) => count <= 1 ? left + plotWidth / 2 : left + (index / (count - 1)) * plotWidth;
  const y = (value: number) => top + (1 - value / ceiling) * plotHeight;
  // Pointer movement only changes the tooltip. Reuse the full-resolution paths.
  const series = useMemo(() => count > 0 && children({
    width, height, left, right, top, bottom, plotWidth, plotHeight, ceiling, x, y,
  }), [children, count, width, height, left, ceiling, banded]);

  const [hover, setHover] = useState<number | null>(null);

  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg || count === 0) return;
    const bounds = svg.getBoundingClientRect();
    if (bounds.width <= 0) return;
    const px = ((event.clientX - bounds.left) / bounds.width) * width;
    const ratio = Math.min(1, Math.max(0, (px - left) / plotWidth));
    setHover(banded
      ? Math.min(count - 1, Math.floor(ratio * count))
      : Math.round(ratio * (count - 1)));
  };

  const tip = hover !== null && count > 0 ? tooltip(Math.max(0, Math.min(count - 1, hover))) : null;
  const tipWidth = tip
    ? Math.min(width - 8, Math.max(104, Math.max(tip.title.length, ...tip.lines.map((line) => `${line.label} ${line.value}`.length)) * 7.6 + 22))
    : 0;
  const tipLineHeight = 18;
  const tipHeight = tip ? 24 + tip.lines.length * tipLineHeight : 0;
  const tipX = tip && hover !== null
    ? Math.max(4, Math.min(width - tipWidth - 4, x(hover) + 12 + tipWidth > width - right ? x(hover) - 12 - tipWidth : x(hover) + 12))
    : 0;

  return <svg
    ref={svgRef}
    className={`net-wall-chart${compact ? " compact" : ""}`}
    viewBox={`0 0 ${width} ${height}`}
    role="img"
    aria-label={ariaLabel}
    onPointerMove={onPointerMove}
    onPointerLeave={() => setHover(null)}
  >
    {[0, 0.5, 1].map((ratio) => <g key={ratio}>
      <line className="grid" x1={left} x2={width - right} y1={y(ceiling * ratio)} y2={y(ceiling * ratio)} />
      <text x={left - 8} y={y(ceiling * ratio) + 3.5} textAnchor="end">{formatChartValue(ceiling * ratio)}</text>
    </g>)}
    {series}
    <text className="axis" x={left} y={height - 8}>{width < 500 ? xLabels[0].split(",")[0] : xLabels[0]}</text>
    {(!featured || plotWidth >= 210 || count === 1) && <text className="axis" x={left + plotWidth / 2} y={height - 8} textAnchor="middle">{width < 500 ? xLabels[1].split(",")[0] : xLabels[1]}</text>}
    <text className="axis" x={width - right} y={height - 8} textAnchor="end">{width < 500 ? xLabels[2].split(",")[0] : xLabels[2]}</text>
    {tip && hover !== null && <g className="net-wall-tip" pointerEvents="none">
      <line className="guide" x1={x(hover)} x2={x(hover)} y1={top} y2={top + plotHeight} />
      <rect x={tipX} y={top + 4} width={tipWidth} height={tipHeight} rx={5} />
      <text className="tip-title" x={tipX + 11} y={top + 4 + 15}>{tip.title}</text>
      {tip.lines.map((line, index) => <text key={line.label} className={`tip-line ${line.tone ?? ""}`} x={tipX + 11} y={top + 4 + 30 + index * tipLineHeight}>{line.label} {line.value}</text>)}
    </g>}
  </svg>;
}

/** Step-after line: the value holds from its sample until the next one. */
function stepLinePath(values: number[], geo: WallChartGeo): string {
  let path = "";
  for (let index = 0; index < values.length; index += 1) {
    const px = geo.x(index);
    const py = geo.y(values[index]!);
    path += index === 0
      ? `M ${px.toFixed(2)} ${py.toFixed(2)}`
      : ` L ${px.toFixed(2)} ${geo.y(values[index - 1]!).toFixed(2)} L ${px.toFixed(2)} ${py.toFixed(2)}`;
  }
  return path;
}

function stepAreaPath(values: number[], geo: WallChartGeo): string {
  const line = stepLinePath(values, geo);
  if (!line) return "";
  const baseline = geo.y(0).toFixed(2);
  return `${line} L ${geo.x(values.length - 1).toFixed(2)} ${baseline} L ${geo.x(0).toFixed(2)} ${baseline} Z`;
}

function sampleXLabels(points: NetworkTelemetrySample[], compact = false): [string, string, string] {
  const span = Date.parse(points.at(-1)!.capturedAt) - Date.parse(points[0]!.capturedAt);
  const label = (sample: NetworkTelemetrySample) => span <= 36 * 60 * 60 * 1000
    ? formatChartShortTimestamp(sample.capturedAt)
    : compact ? formatChartShortDate(sample.capturedAt) : formatChartDate(sample.capturedAt);
  if (!compact && points.length === 1) return ["", label(points[0]!), ""];
  if (!compact && points.length === 2) return [label(points[0]!), "", label(points[1]!)];
  return [
    label(points[0]!),
    label(points[Math.floor((points.length - 1) / 2)]!),
    label(points.at(-1)!),
  ];
}

function WallPanel({ title, note, full = false, children }: { title: string; note?: string | undefined; full?: boolean; children: ReactNode }) {
  return <UiCard className={`net-wall-panel${full ? " full" : ""}`}>
    <header className="net-wall-panel-head"><strong>{title}</strong>{note ? <span>{note}</span> : null}</header>
    {children}
  </UiCard>;
}

/** Daily buckets rendered as stacks of thin horizontal stripes, like the reference wall. */
function StripedBarChart({ title, note, full = false, buckets }: { title: string; note?: string; full?: boolean; buckets: DailyJobBucket[] }) {
  const max = Math.max(0, ...buckets.map((bucket) => bucket.count));
  return <WallPanel title={title} note={note} full={full}>
    {buckets.length > 0 ? <WallChartFrame
      count={buckets.length}
      max={max}
      banded
      featured={full}
      ariaLabel={`${title}: ${buckets.length} daily buckets derived from the persisted counter`}
      xLabels={[
        buckets.length > 1 ? buckets[0]!.day.slice(5) : "",
        buckets.length > 2 ? buckets[Math.floor((buckets.length - 1) / 2)]!.day.slice(5) : buckets.length === 1 ? buckets[0]!.day.slice(5) : "",
        buckets.length > 1 ? buckets.at(-1)!.day.slice(5) : "",
      ]}
      tooltip={(index) => ({
        title: buckets[index]!.day,
        lines: [{ label: "jobs completed", value: buckets[index]!.count.toLocaleString("en-US") }],
      })}
    >{(geo) => <g className="net-wall-bars">
      {buckets.map((bucket, index) => {
        if (bucket.count <= 0) return null;
        const band = geo.plotWidth / buckets.length;
        const barWidth = full ? Math.min(80, band * 0.7) : Math.min(30, Math.max(2.5, band * 0.6));
        const cx = geo.x(index);
        const barTop = geo.y(bucket.count);
        const barBottom = geo.y(0);
        const stripes: ReactNode[] = [];
        for (let sy = barTop; sy < barBottom - 0.5; sy += 3) {
          stripes.push(<rect key={sy} x={cx - barWidth / 2} y={sy} width={barWidth} height={Math.min(2, barBottom - sy)} />);
        }
        return <g key={bucket.day}>{stripes}</g>;
      })}
    </g>}</WallChartFrame> : <div className="net-wall-empty"><strong>No persisted samples in this range yet.</strong></div>}
  </WallPanel>;
}

/** Step-area series filled with a dot-grid pattern. */
function StepAreaChart({ title, note, featured = false, samples, metric, divisor = 1, unit, tone }: {
  title: string;
  note?: string;
  featured?: boolean;
  samples: NetworkTelemetrySample[];
  metric: ChartMetricKey;
  divisor?: number;
  unit: string;
  tone: WallTone;
}) {
  const patternId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const points = featured ? samples : downsample(samples, 180);
  const values = points.map((sample) => sample[metric] / divisor);
  const max = Math.max(0, ...values);
  const seriesLabel = title.replace(/\s*\(.*\)$/, "");
  return <WallPanel title={title} note={note}>
    <WallChartFrame
      count={points.length}
      max={max}
      featured={featured}
      compact={!featured}
      ariaLabel={`${title}: ${points.length} persisted observations`}
      xLabels={sampleXLabels(points, !featured)}
      tooltip={(index) => ({
        title: formatChartDate(points[index]!.capturedAt),
        lines: [{ label: seriesLabel, value: `${formatChartValue(values[index]!)} ${unit}`, tone }],
      })}
    >{(geo) => <>
      <defs>
        <pattern id={patternId} className={`net-wall-dots ${tone}`} width="6" height="6" patternUnits="userSpaceOnUse">
          <circle cx="1.7" cy="1.7" r="1" />
        </pattern>
      </defs>
      {values.length === 1
        ? <circle className={`net-wall-dot ${tone}`} cx={geo.x(0)} cy={geo.y(values[0]!)} r="2.5" />
        : <>
          <path className={`net-wall-area ${tone}`} d={stepAreaPath(values, geo)} fill={`url(#${patternId})`} />
          <path className={`net-wall-line ${tone}`} d={stepLinePath(values, geo)} />
        </>}
    </>}</WallChartFrame>
  </WallPanel>;
}

/** High-resolution step line over every persisted sample. */
function StepLineChart({ title, note, featured = false, highResolution = false, samples, metric, unit, tone }: {
  title: string;
  note?: string;
  featured?: boolean;
  highResolution?: boolean;
  samples: NetworkTelemetrySample[];
  metric: ChartMetricKey;
  unit: string;
  tone: WallTone;
}) {
  const points = featured ? samples : downsample(samples, highResolution ? 400 : 180);
  const values = points.map((sample) => sample[metric]);
  const max = Math.max(0, ...values);
  return <WallPanel title={title} note={note}>
    <WallChartFrame
      count={points.length}
      max={max}
      featured={featured}
      compact={!featured}
      ariaLabel={`${title}: ${points.length} persisted observations`}
      xLabels={sampleXLabels(points, !featured)}
      tooltip={(index) => ({
        title: formatChartDate(points[index]!.capturedAt),
        lines: [{ label: title, value: `${formatChartValue(values[index]!)} ${unit}`, tone }],
      })}
    >{(geo) => values.length === 1
      ? <circle className={`net-wall-dot ${tone}`} cx={geo.x(0)} cy={geo.y(values[0]!)} r="2.5" />
      : <path className={`net-wall-line ${tone}`} d={stepLinePath(values, geo)} />}
    </WallChartFrame>
  </WallPanel>;
}

type ChartMetricKey = keyof Pick<NetworkTelemetrySample, "offeredVramMb" | "freeVramMb" | "connectedNodes" | "onlineNodes" | "browserNodes" | "activeModels" | "modelReplicas" | "modelPipelines" | "inflightJobs" | "runningJobs" | "completedJobs">;

function DashboardChart({ title, unit, samples, series, detailed = false }: { detailed?: boolean; title: string; unit: string; samples: NetworkTelemetrySample[]; series: Array<{ key: ChartMetricKey; label: string; tone: "ink" | "sage" | "bronze"; divisor?: number }> }) {
  const points = detailed ? samples : downsample(samples, 48);
  const width = 360;
  const height = 104;
  const value = (sample: NetworkTelemetrySample, key: ChartMetricKey, divisor = 1) => sample[key] / divisor;
  const ceiling = Math.max(1, ...points.flatMap((sample) => series.map((item) => value(sample, item.key, item.divisor))));
  const x = (index: number) => 16 + (index / Math.max(points.length - 1, 1)) * 328;
  const y = (amount: number) => 12 + (1 - amount / ceiling) * (height - 24);
  const latest = points.at(-1);
  return <UiCard className="net-dashboard-chart">
    <header><div><UiHeading as="h2">{title}</UiHeading></div><strong>{latest ? formatChartValue(value(latest, series[0]!.key, series[0]!.divisor)) : "—"} <small>{unit}</small></strong></header>
    {points.length > 0 ? <svg preserveAspectRatio="none" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title}: ${samples.length} persisted observations`}>
      {[0, .5, 1].map((ratio) => <line key={ratio} x1="16" x2="344" y1={12 + ratio * (height - 24)} y2={12 + ratio * (height - 24)} />)}
      {series.map((item) => <polyline className={item.tone} key={item.key} points={points.flatMap((sample, index) => {
        // Skip only redundant points on flat stretches, preserving short bursts.
        if (detailed && points[index - 1]?.[item.key] === sample[item.key] && points[index + 1]?.[item.key] === sample[item.key]) return [];
        return [`${x(index)},${y(value(sample, item.key, item.divisor))}`];
      }).join(" ")} />)}
    </svg> : <div className="net-dashboard-chart-empty">Waiting for persisted samples</div>}
    <footer>{series.map((item) => <span className={item.tone} key={item.key}><i />{item.label}</span>)}</footer>
  </UiCard>;
}

function downsample<T>(items: T[], limit: number): T[] {
  if (items.length <= limit) return items;
  const stride = (items.length - 1) / (limit - 1);
  return Array.from({ length: limit }, (_, index) => items[Math.round(index * stride)]!);
}

function formatChartValue(value: number): string {
  return value >= 100 ? Math.round(value).toLocaleString("en-US") : value >= 10 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/, "");
}

function formatChartDate(value: string): string {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(parsed) : "—";
}

function formatChartShortDate(value: string): string {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }).format(parsed) : "—";
}

function formatChartShortTimestamp(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return "—";
  const date = new Intl.DateTimeFormat("en", { day: "numeric" }).format(parsed);
  const time = new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(parsed);
  return `${date} ${time}`;
}

function Stat({ value, label, unit = false, detail }: { value: string; label: string; unit?: boolean; detail?: string }) {
  // Values like "56.0 GB" carry their unit in the string; the unit renders at
  // body size so the numeral keeps the display face's weight.
  const [amount, suffix] = unit ? splitUnit(value) : [value, ""];
  return <div className="net-stat">
    <div className="net-stat-value">{amount}{suffix && <small> {suffix}</small>}</div>
    <div className="net-stat-label">{label}</div>
    {detail && <small>{detail}</small>}
  </div>;
}

function splitUnit(value: string): [string, string] {
  const match = /^([\d.,]+)\s*(\D.*)$/.exec(value);
  return match ? [match[1]!, match[2]!] : [value, ""];
}

function NodePanel({ node, jobs, onClose }: {
  node: GlobeNode;
  jobs: NetworkJob[];
  onClose: () => void;
}) {
  const { worker, state, located, country } = node;
  const gpu = worker.gpus[0];
  const deployment = worker.deployments[0];
  const reliability = Number.isFinite(worker.reliability)
    ? Math.max(0, Math.min(1, worker.reliability))
    : null;
  const stateLabel = state;
  return <div className="net-hud net-panel" aria-label={`Node detail for ${located ? worker.region : worker.id}`}>
    <div className="net-panel-top">
      <span className="net-panel-city">{located ? worker.region : "Unlocated node"}</span>
      <span className="net-panel-cc">{country ?? worker.kind}</span>
      <UiButton className="net-panel-close" type="button" onClick={onClose} aria-label="Close node detail">×</UiButton>
    </div>
    <div className={`net-panel-state ${state}`}>{stateLabel}</div>
    <div className="net-panel-id">{worker.id}</div>
    <div className="net-panel-rows">
      <Row label="gpu" value={gpu
        ? `${describeHardware(worker)} · ${formatMemory(gpu.offeredVramMb / 1_024)}`
        : worker.kind === "browser" ? "browser compute" : "not announced"} />
      <Row label="device" value={worker.kind} />
      <Row label="memory offered" value={formatMemory(worker.offeredVramMb / 1_024)} />
      <Row label="serving" value={deployment ? `${publicModelLabel(deployment.model)} · ${deployment.mode}` : "—"} />
      <Row label="models held" value={String(worker.deployments.length || "none")} />
      {reliability !== null && <>
        <Row label="reliability" value={`${Math.round(reliability * 100)}%`} />
        <div className="net-panel-bar"><div className="fill" style={{ width: `${(reliability * 100).toFixed(1)}%` }} /></div>
      </>}
      <Row label="jobs completed" value={worker.jobsCompleted.toLocaleString("en-US")} />
      <Row label="jobs in snapshot" value={String(jobs.length)} />
      <Row label="last seen" value={relativeTime(worker.lastSeenAt)} />
    </div>
    {!located && <UiText className="net-panel-note">
      This node did not announce a region, so its globe position is schematic.
    </UiText>}
  </div>;
}

function Row({ label, value }: { label: string; value: string }) {
  return <div className="net-panel-row"><span className="kk">{label}</span><span className="vv">{value}</span></div>;
}

function describeHardware(worker: NetworkWorker): string {
  return publicHardwareLabel(worker).toLowerCase();
}

/** A located node shows its place; everything else shows its short id, never a raw region tag. */
/** Inside Mycellios Agent the page shows only the network, without the site navigation. */
function embeddedInAgent(): boolean {
  try { return typeof window !== "undefined" && window.self !== window.top; } catch { return true; }
}

export function publicNodeName(worker: NetworkWorker): string {
  return publicRegionLabel(worker.region) ?? shortId(worker.id);
}

function formatMemory(gigabytes: number): string {
  if (!Number.isFinite(gigabytes) || gigabytes <= 0) return "0 GB";
  if (gigabytes >= 1_024) return `${(gigabytes / 1_024).toFixed(gigabytes >= 10_240 ? 0 : 2)} TB`;
  return `${gigabytes.toFixed(gigabytes >= 100 ? 0 : 1)} GB`;
}

function shortId(value: string): string {
  return value.length <= 20 ? value : `${value.slice(0, 10)}…${value.slice(-6)}`;
}

function relativeTime(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "unknown";
  const elapsed = Math.max(0, Date.now() - timestamp);
  if (elapsed < 60_000) return "just now";
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m ago`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h ago`;
  return `${Math.floor(elapsed / 86_400_000)}d ago`;
}
