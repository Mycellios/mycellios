import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button, Text } from "../ui/primitives";

// The same peer graph runs left to right on desktop and down the page on mobile.
// Coordinates, device kind and scale are fixed artwork, independent of live stats.
const NODES = [
  [77, 114, "laptop", .74], [241, 47, "phone", 1], [454, 105, "server", 1],
  [682, 58, "laptop", .74], [888, 96, "phone", 1.3], [1160, 64, "desktop", .74],
  [132, 264, "phone", 1], [315, 209, "laptop", 1.3], [620, 235, "desktop", 1.3],
  [850, 253, "server", 1], [1068, 198, "desktop", 1.3],
  [52, 385, "server", .74], [256, 359, "desktop", .74], [470, 334, "phone", 1],
  [706, 389, "laptop", 1], [990, 345, "laptop", 1], [1227, 315, "phone", 1],
] as const;
const MOBILE = [
  [56, 63], [65, 166], [89, 270], [50, 384], [80, 491], [58, 630],
  [210, 61], [205, 186], [186, 334], [223, 447], [199, 561],
  [348, 42], [333, 141], [322, 267], [351, 387], [337, 531], [323, 642],
] as const;
const ROUTES = [[7, 2, 3, 4, 10], [7, 8, 9, 10], [7, 13, 14, 15, 10]];
const OTHER_EDGES = [
  [0, 1], [0, 6], [1, 2], [1, 7], [2, 8], [3, 8], [4, 5], [4, 9], [5, 10],
  [6, 7], [6, 11], [6, 12], [7, 12], [8, 13], [9, 14], [10, 16], [11, 12], [12, 13], [15, 16],
] as const;
type Point = readonly [number, number, ...unknown[]];

function filament([x, y]: Point, [u, v]: Point, bend: number) {
  const dx = u - x, dy = v - y;
  return `C${x + dx * .45 - dy * bend} ${y + dy * .45 + dx * bend} ${u - dx * .4 + dy * bend} ${v - dy * .4 - dx * bend} ${u} ${v}`;
}

function geometry(mobile: boolean) {
  const points = mobile ? MOBILE : NODES;
  const start = (i: number) => `M${points[i]![0]} ${points[i]![1]}`;
  const edges: { a: number; b: number; path: string; fibers: string }[] = [];
  function connect(a: number, b: number) {
    const bend = ((a + b) % 2 ? 1 : -1) * (.13 + a % 4 * .045);
    const curve = (k: number) => filament(points[a]!, points[b]!, k);
    const segment = curve(bend);
    edges.push({ a, b, path: start(a) + segment, fibers: [bend + .12, bend - .09, -bend * .7].map(k => start(a) + curve(k)).join("") });
    return segment;
  }
  // Weight arrivals by segment length so each display wakes as the stroke reaches it.
  const arrivals: number[] = [];
  const trails = ROUTES.map(route => {
    const distances = [0];
    const segments = route.slice(1).map((b, i) => {
      const a = route[i]!, [x, y] = points[a]!, [u, v] = points[b]!;
      distances.push(distances[i]! + Math.hypot(u - x, v - y));
      return connect(a, b);
    });
    route.forEach((node, i) => { arrivals[node] = distances[i]! / distances.at(-1)!; });
    return start(route[0]!) + segments.join("");
  });
  for (const [a, b] of OTHER_EDGES) connect(a, b);
  // Let the outer strands leave the frame, like a crop of a much larger network.
  const fringe = [0, 6, 11, 5, 10, 16].map((i, index) => {
    const point = points[i]!;
    const end: Point = mobile ? [point[0] + 55, index < 3 ? -70 : 750] : [index < 3 ? -100 : 1420, point[1] - 60];
    return [-.4, -.24, .12, .19, .33].map(k => start(i) + filament(point, end, k)).join("");
  }).join("");
  return { points, edges, trails, fringe, arrivals };
}
const wide = geometry(false), narrow = geometry(true);

function Device({ kind, finish }: { kind: typeof NODES[number][2]; finish: boolean }) {
  if (kind === "server") return <>{[-22, 0, 22].map(y => <g key={y} transform={`translate(0 ${y})`}>
    <path d="M-32 -6L-23 -14H23L32 -6V9H-32Z" />
    <path d="M-32 -6H32M-25 0h15m-15 4h15M13 0v4m5-4v4" />
    <path className="mesh-screen" d="M23 0h3v4h-3z" />
  </g>)}</>;
  const phone = kind === "phone", laptop = kind === "laptop";
  return <>
    {phone ? <>
      <rect x="-16" y="-31" width="32" height="62" rx="6" />
      <rect className="mesh-screen" x="-13" y="-27" width="26" height="54" rx="3" />
      <path d="M-4 -24h8M-4 24h8M-18 -14v5m0 4v5" />
    </> : <>
      <rect x="-36" y="-27" width="72" height="46" rx="4" />
      <rect className="mesh-screen" x="-32" y="-23" width="64" height="37" rx="1" />
      {laptop ? <path d="M-36 19h72l8 9v2H-44v-2ZM-43 27h86M-8 24H8" /> :
        <path d="M-5 19h10l2 11h8v2h-30v-2h8zM-7 30H7M-1 16.5h2" />}
    </>}
    {finish ? <path className="mesh-check" fill="none" strokeWidth="3" d="M-11 -4l7 7L11 -12" /> :
      <path className="mesh-signal" fill="none" d={phone ? "M-8 -4H7M-8 0H2M-8 4H5" :
        "M-25 -11h7m4 0h15M-25 -5h12m4 0h16M-25 1h4m4 0h12M13 1l4 3-4 3m7 0h5"} />}
  </>;
}

export function HomeNetworkMesh() {
  const root = useRef<HTMLDivElement>(null);
  const [mobile, setMobile] = useState(() => typeof matchMedia !== "undefined" && matchMedia("(max-width: 700px)").matches);
  const [hover, setHover] = useState<number>();
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [active, setActive] = useState(false);
  const running = active && !paused && !reduced;
  useEffect(() => {
    const element = root.current!;
    const page = element.closest<HTMLElement>("[data-ambient-running]");
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const compact = matchMedia("(max-width: 700px)");
    let visible = false;
    function sync() {
      setReduced(motion.matches);
      setMobile(compact.matches);
      setActive(visible && !document.hidden && page?.dataset.ambientRunning !== "false");
    }
    const observer = new IntersectionObserver(entries => { visible = entries.some(entry => entry.isIntersecting); sync(); });
    observer.observe(element.querySelector("svg")!);
    const playback = new MutationObserver(sync);
    if (page) playback.observe(page, { attributeFilter: ["data-ambient-running"] });
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    compact.addEventListener("change", sync);
    sync();
    return () => {
      observer.disconnect();
      playback.disconnect();
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
      compact.removeEventListener("change", sync);
    };
  }, []);
  useEffect(() => {
    const element = root.current!;
    if (reduced) {
      element.style.removeProperty("--progress");
      return;
    }
    if (!running) return;
    let frame = 0;
    function update() {
      frame = 0;
      const { top, height } = element.getBoundingClientRect();
      const progress = (.93 * innerHeight - top) / (.33 * innerHeight + .58 * height);
      element.style.setProperty("--progress", String(Math.max(0, Math.min(1, progress))));
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(update);
    }
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [running, reduced, mobile]);

  const { points, edges, trails, fringe, arrivals } = mobile ? narrow : wide;
  const near = (a: number, b: number) => hover === a || hover === b;
  return <div ref={root} className="home-mesh" data-running={running}>
    <div className="home-band-visual">
      <svg viewBox={mobile ? "0 0 410 690" : "0 0 1320 440"} role="img" aria-label="Conceptual peer network. A task splits across phones, laptops, desktops and servers, then rejoins for verification.">
        <g fill="none" className="home-mesh-edges">
          <path className="mesh-fibers" d={fringe} />
          {edges.map(({ a, b, path, fibers }) => <g key={path} data-near={near(a, b)}>
            <path className="mesh-fibers" d={fibers} />
            <path className="mesh-strand" d={path} />
          </g>)}
        </g>
        <g fill="none" className="home-mesh-trails">
          {trails.map((d, i) => <g key={i}>
            <path className="mesh-task" pathLength="1" d={d} />
            <path className="mesh-light" pathLength="1" d={d} />
          </g>)}
        </g>
        {points.map(([x, y], i) => {
          const [, , kind, scale] = NODES[i]!;
          const neighbor = edges.some(({ a, b }) => near(a, b) && (i === a || i === b));
          return <g className="home-mesh-node" key={i} transform={`translate(${x} ${y}) scale(${scale})`}
            data-near={neighbor} data-depth={scale} style={{ ["--arrival" as string]: arrivals[i] ?? 2 }}
            onPointerEnter={event => { if (event.pointerType === "mouse") setHover(i); }} onPointerLeave={() => setHover(undefined)}>
            <Device kind={kind} finish={i === 10} />
          </g>;
        })}
      </svg>
    </div>
    <div className="home-shell home-mesh-footer">
      <ol className="home-band-steps">{["Connect", "Contribute", "Earn Credits"].map((step, i) =>
        <li key={step} style={{ ["--step" as string]: i }}><span>0{i + 1}</span>{step}</li>)}</ol>
      <Text as="small">Network illustration · No live data</Text>
      {!reduced && <Button variant="ghost" className="home-mesh-toggle" aria-label={paused ? "Play network animation" : "Pause network animation"} onClick={() => setPaused(value => !value)}>
        {paused ? <Play size={18} aria-hidden="true" /> : <Pause size={18} aria-hidden="true" />}
      </Button>}
    </div>
  </div>;
}
