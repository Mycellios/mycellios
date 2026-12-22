import { useEffect, useRef } from "react";
import { createJourney } from "./engine-world";

export default function World({ seconds, visible, fail }: {
  seconds: number; visible: boolean; fail: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<ReturnType<typeof createJourney> | undefined>(undefined);
  const latest = useRef(seconds);
  useEffect(() => {
    const surface = canvas.current!;
    if (!surface.getContext("webgl2", { alpha: true, antialias: true })) return fail();
    try {
      renderer.current = createJourney(surface);
    } catch {
      return fail();
    }
    surface.addEventListener("webglcontextlost", fail);
    return () => {
      surface.removeEventListener("webglcontextlost", fail);
      renderer.current?.destroy();
      renderer.current = undefined;
    };
  }, [fail]);
  useEffect(() => {
    latest.current = seconds;
    if (visible) {
      try { renderer.current?.draw(seconds); } catch { fail(); }
    }
  }, [seconds, visible, fail]);
  useEffect(() => {
    if (!visible) return;
    const resize = new ResizeObserver(() => {
      try { renderer.current?.draw(latest.current); } catch { fail(); }
    });
    resize.observe(canvas.current!);
    return () => resize.disconnect();
  }, [visible, fail]);
  return <canvas ref={canvas} aria-hidden="true" data-ready="true"/>;
}
