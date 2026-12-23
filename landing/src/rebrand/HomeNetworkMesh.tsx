import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button, Text } from "../ui/primitives";
import { drawRelief } from "./network-relief";

export function HomeNetworkMesh() {
  const root = useRef<HTMLDivElement>(null);
  const [mobile, setMobile] = useState(() => typeof matchMedia !== "undefined" && matchMedia("(max-width: 700px)").matches);
  const surface = useRef<HTMLCanvasElement>(null);
  const clock = useRef(0);
  const view = useRef({x:0,y:0});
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
    observer.observe(surface.current!);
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
    const canvas = surface.current!;
    const context = canvas.getContext("2d");
    if (!context) return;
    const ctx = context;
    let frame = 0, last = 0, x = 0, y = 0;
    const camera = view.current;
    const draw = () => {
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
      const t = reduced ? 5 : clock.current;
      drawRelief(ctx, w, h, t, reduced ? 0 : camera.x, reduced ? 0 : camera.y, mobile);
      root.current!.style.setProperty("--progress", reduced ? "1" : String(Math.min(1, t % 9 / 7.5)));
    };
    function tick(now: number) {
      frame = requestAnimationFrame(tick);
      if (now - last < 32) return;
      clock.current += last ? Math.min(now - last, 100) / 1000 : 0;
      last = now;
      camera.x += (x - camera.x) * .12;
      camera.y += (y - camera.y) * .12;
      draw();
    }
    function point(event: PointerEvent) {
      if (event.pointerType !== "mouse") return;
      x = 2 * event.offsetX / canvas.clientWidth - 1;
      y = 2 * event.offsetY / canvas.clientHeight - 1;
    }
    function reset() { x = y = 0; }
    const resize = new ResizeObserver(draw);
    resize.observe(canvas);
    if (running) {
      canvas.addEventListener("pointermove", point);
      canvas.addEventListener("pointerleave", reset);
      frame = requestAnimationFrame(tick);
    }
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      canvas.removeEventListener("pointermove", point);
      canvas.removeEventListener("pointerleave", reset);
    };
  }, [running, reduced, mobile]);

  return <div ref={root} className="home-mesh" data-running={running}>
    <div className="home-band-visual">
      <canvas ref={surface} role="img" aria-label="Network illustration. An AI task splits across phones, laptops, desktops and servers, then rejoins for verification." />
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
