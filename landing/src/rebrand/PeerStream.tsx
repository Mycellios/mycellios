import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { IconButton } from "../ui/primitives";
import "./engine-opening.css";

const tau = 2 * Math.PI;
const frameInterval = 1000 / 60;
const traces = Array.from({ length: 46 }, (_, i) => ({
  strong: i % 9 === 0,
  points: Array.from({ length: 49 }, (_, j) => ({
    x: 25 * j,
    phase: j * .15 + i * .062,
    envelope: j * .12 - i * .04,
    baseline: 120 + 7 * Math.sin(i * 42 + j * .18),
    radius: (j * 7 + i * 13) % 23 === 0 ? (i % 4 ? 2 : 4) : 0,
    pulse: i * .8 + j * .35,
  })),
}));

function height(point: typeof traces[number]["points"][number], time: number) {
  return point.baseline + Math.sin(point.phase - tau * time / 22)
    * (30 + 72 * Math.cos(point.envelope - tau * time / 34));
}

type Points = typeof traces[number]["points"];
type Curve = Pick<CanvasRenderingContext2D, "moveTo" | "bezierCurveTo">;

function traceCurve(path: Curve, points: Points, ys: Float64Array) {
  // Uniform Catmull–Rom tangents, with one-sided differences at the ends.
  path.moveTo(0, ys[0]!);
  for (let i = 1; i < points.length; i++) {
    const x0 = points[i - 1]!.x, x1 = points[i]!.x;
    const y0 = ys[i - 1]!, y1 = ys[i]!;
    const dx = (x1 - x0) / 3;
    const before = ys[i - 2] ?? 2 * y0 - y1;
    const after = ys[i + 1] ?? 2 * y1 - y0;
    path.bezierCurveTo(x0 + dx, y0 + (y1 - before) / 6, x1 - dx, y1 - (after - y0) / 6, x1, y1);
  }
}

function staticPath(points: Points) {
  let d = "";
  traceCurve({
    moveTo(x, y) { d += `M${x} ${y}`; },
    bezierCurveTo(...args) { d += `C${args.join(" ")}`; },
  }, points, Float64Array.from(points, p => height(p, 0)));
  return d;
}

function StaticStream() {
  return <svg className="peer-stream" viewBox="0 0 1200 240" fill="none" aria-hidden="true">
    {traces.map(({ strong, points }, i) => <g key={i}>
      <path d={staticPath(points)} stroke="currentColor" opacity={strong ? .55 : .18}
        vectorEffect="non-scaling-stroke" strokeWidth="clamp(.75px, .083333vw, 1.4px)" />
      {points.map(p => p.radius > 0 && <circle key={p.x} cx={p.x} cy={height(p, 0)} r={p.radius} fill="currentColor" />)}
    </g>)}
  </svg>;
}

function paint(ctx: CanvasRenderingContext2D, elapsed: number, mobile: boolean, color: string) {
  // Integrate the two-second speed ramp so position and speed stay continuous.
  const ease = Math.min(1, elapsed / 2);
  const time = elapsed < 2 ? elapsed * ease / 2 : elapsed - 1;
  const nodes = new Path2D();
  const ys = new Float64Array(traces[0]!.points.length);
  ctx.clearRect(0, 0, 1200, 240);
  ctx.strokeStyle = ctx.fillStyle = color;
  for (const strong of [false, true]) {
    ctx.beginPath();
    for (const trace of traces) {
      if (trace.strong !== strong) continue;
      for (let i = 0; i < trace.points.length; i++) {
        const point = trace.points[i]!;
        const y = height(point, time);
        ys[i] = y;
        if (point.radius) {
          const radius = (mobile ? 4 : point.radius) * (1 + .2 * ease * Math.sin(tau * time / 7 + point.pulse));
          nodes.moveTo(point.x + radius, y);
          nodes.arc(point.x, y, radius, 0, tau);
        }
      }
      traceCurve(ctx, trace.points, ys);
    }
    ctx.globalAlpha = strong ? .55 : .18;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.fill(nodes);
}

function contextFor(canvas: HTMLCanvasElement) {
  try { return canvas.getContext("2d"); } catch { return null; }
}

export default function PeerStream() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const elapsed = useRef(0);
  const [failed, setFailed] = useState(false);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(true);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const fail = () => setFailed(true);
    const ctx = contextFor(element);
    if (!ctx || typeof matchMedia === "undefined" || typeof Path2D === "undefined" || typeof ResizeObserver === "undefined"
      || typeof IntersectionObserver === "undefined") return fail();

    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const mobile = matchMedia("(max-width: 760px)");
    let visible = false, frame = 0, previous = 0, nextDraw = 0;
    let color = getComputedStyle(element).color;
    const draw = () => paint(ctx, motion.matches ? 0 : elapsed.current, mobile.matches, color);
    function tick(now: number) {
      if (!previous) previous = now;
      if (now + .5 >= nextDraw) {
        elapsed.current += Math.min(now - previous, 50) / 1000;
        previous = now;
        // Keep the frame deadline independent of display refresh jitter.
        nextDraw = (now - nextDraw >= frameInterval ? now : nextDraw) + frameInterval;
        draw();
      }
      frame = requestAnimationFrame(tick);
    }
    function sync() {
      cancelAnimationFrame(frame);
      previous = nextDraw = 0;
      if (visible && !document.hidden && !paused && !motion.matches) frame = requestAnimationFrame(tick);
    }
    const resize = () => {
      const cssWidth = element.clientWidth;
      const width = Math.min(3200, Math.round(cssWidth * Math.min(devicePixelRatio, 2)));
      if (!width) return;
      element.width = width;
      element.height = Math.round(width / 5);
      ctx.setTransform(width / 1200, 0, 0, element.height / 240, 0, 0);
      const scale = cssWidth / 1200;
      ctx.lineWidth = Math.min(1.4, Math.max(.75, scale)) / scale;
      color = getComputedStyle(element).color;
      draw();
    };
    const preference = () => {
      setReduced(motion.matches);
      draw();
      sync();
    };
    const size = new ResizeObserver(resize);
    const viewport = new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting;
      sync();
    });
    setReduced(motion.matches);
    resize();
    size.observe(element);
    viewport.observe(element);
    element.addEventListener("contextlost", fail);
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", preference);
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      viewport.disconnect();
      element.removeEventListener("contextlost", fail);
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", preference);
    };
  }, [failed, paused]);

  if (failed) return <StaticStream />;
  return <>
    <canvas ref={canvas} className="peer-stream" aria-hidden="true" />
    {!reduced && <IconButton variant="secondary" aria-label={paused ? "Play peer animation" : "Pause peer animation"}
      onClick={() => setPaused(value => !value)}>
      {paused ? <Play size={16} aria-hidden="true" /> : <Pause size={16} aria-hidden="true" />}
    </IconButton>}
  </>;
}
