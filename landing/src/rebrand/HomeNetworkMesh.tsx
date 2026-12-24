import { useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button, Text } from "../ui/primitives";
import type { NetworkSnapshot } from "../NetworkPage";
import { parseMuseGpu } from "../../../src/contracts/muse-gpu";
import { useObservation } from "./HomeLiveStats";

async function readMuse(signal: AbortSignal) {
  const response = await fetch("/public/v1/muse-gpu", { cache: "no-store", signal });
  return response.ok ? parseMuseGpu((await response.json()).gpu)?.utilization ?? null : null;
}

export function HomeNetworkMesh({ snapshot, onVisible }: {
  snapshot: NetworkSnapshot | null;
  onVisible: (visible: boolean) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [globe, setGlobe] = useState<typeof import("./contribution-globe")>();
  const surface = useRef<HTMLCanvasElement>(null);
  const clock = useRef(0);
  const view = useRef({x:0,y:0});
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [active, setActive] = useState(false);
  const muse = useObservation(readMuse, active, 4000);
  const activity = useMemo(() => globe?.globeActivity(snapshot, muse), [globe, snapshot, muse]);
  const latest = useRef(activity);
  const repaint = useRef<(() => void) | null>(null);
  useEffect(() => {
    latest.current = activity;
    repaint.current?.();
  }, [activity]);
  const jobs = snapshot?.jobs.filter(job => ["leasing", "running", "streaming"].includes(job.status)).length;
  const running = active && !paused && !reduced;
  useEffect(() => {
    const element = root.current!;
    const page = element.closest<HTMLElement>("[data-ambient-running]");
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let visible = false;
    function sync() {
      setReduced(motion.matches);
      onVisible(visible);
      setActive(visible && !document.hidden && page?.dataset.ambientRunning !== "false");
    }
    const observer = new IntersectionObserver(entries => { visible = entries.some(entry => entry.isIntersecting); sync(); });
    observer.observe(surface.current!);
    const playback = new MutationObserver(sync);
    if (page) playback.observe(page, { attributeFilter: ["data-ambient-running"] });
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    sync();
    return () => {
      observer.disconnect();
      playback.disconnect();
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
    };
  }, [onVisible]);
  useEffect(() => {
    if (!active || globe) return;
    let disposed = false;
    void import("./contribution-globe").then(module => {
      if (!disposed) setGlobe(module);
    }).catch(() => { /* The setup action remains available offline. */ });
    return () => { disposed = true; };
  }, [active, globe]);
  useEffect(() => {
    if (!globe) return;
    const canvas = surface.current!;
    const context = canvas.getContext("2d");
    if (!context) return;
    const ctx = context;
    let frame = 0, last = 0;
    let drag: PointerEvent | undefined;
    const camera = view.current;
    const draw = () => {
      const sample = latest.current;
      if (!sample) return;
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      const scale = Math.min(devicePixelRatio, 2, 3200 / w);
      const width = Math.round(w * scale), height = Math.round(h * scale);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      ctx.setTransform(width / w, 0, 0, height / h, 0, 0);
      ctx.clearRect(0, 0, w, h);
      globe.drawGlobe(ctx, w, h, clock.current, camera.x, camera.y, sample, running);
    };
    function tick(now: number) {
      frame = requestAnimationFrame(tick);
      if (now - last < 32) return;
      if (!drag) {
        clock.current += last ? Math.min(now - last, 100) / 1000 : 0;
        draw();
      }
      last = now;
    }
    function start(event: PointerEvent) {
      if (!event.isPrimary || event.button !== 0) return;
      drag = event;
      canvas.setPointerCapture(event.pointerId);
    }
    function move(event: PointerEvent) {
      if (!drag || drag.pointerId !== event.pointerId) return;
      camera.x += (event.clientX - drag.clientX) * 3 / canvas.clientWidth;
      camera.y = Math.max(-1, Math.min(1, camera.y + (event.clientY - drag.clientY) * 3 / canvas.clientHeight));
      drag = event;
      draw();
    }
    function stop() { drag = undefined; }
    repaint.current = draw;
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(canvas);
    canvas.addEventListener("pointerdown", start);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("lostpointercapture", stop);
    if (running) frame = requestAnimationFrame(tick);
    return () => {
      repaint.current = null;
      cancelAnimationFrame(frame);
      resize.disconnect();
      canvas.removeEventListener("pointerdown", start);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("lostpointercapture", stop);
    };
  }, [running, globe]);

  return <div ref={root} className="home-mesh" data-running={running}>
    <div className="home-band-visual">
      <canvas ref={surface} role="img" aria-label="Connected computers with reported locations. Pulses indicate active tasks or Muse GPU use. Curved lines and traveling lights are illustrative and do not represent actual traffic." />
    </div>
    <div className="home-mesh-footer">
      <div className="home-mesh-readout">
        <Text as="small">{snapshot ? `${snapshot.summary.connected} connected · ${jobs} active ${jobs === 1 ? "task" : "tasks"}` : "Network data unavailable"}</Text>
        <Text as="small">Muse GPU {muse === null ? "—" : `${muse}%`}</Text>
      </div>
      {!reduced && <Button variant="ghost" className="home-mesh-toggle" aria-label={paused ? "Play network animation" : "Pause network animation"} onClick={() => setPaused(value => !value)}>
        {paused ? <Play size={18} aria-hidden="true" /> : <Pause size={18} aria-hidden="true" />}
      </Button>}
    </div>
  </div>;
}
