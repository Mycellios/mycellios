import { useEffect, useRef, useState } from "react";
import ModelDevices from "./ModelDevices";

type Journey = ReturnType<typeof import("./engine-motion")["createJourney"]>;

export default function SharedModel({ progress, flightTime, visible, reduced }: {
  progress: number; flightTime: number; visible: boolean; reduced: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<Journey | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (visible && !reduced) setMounted(true);
  }, [visible, reduced]);

  useEffect(() => {
    const surface = canvas.current!;
    if (!mounted || reduced || failed) return;
    let disposed = false;
    const fallback = () => { if (!disposed) setFailed(true); };
    surface.addEventListener("webglcontextlost", fallback);
    Promise.all([import("./engine-motion"), import("./engine-flight")]).then(([{ createJourney }, { createFlight }]) => {
      if (disposed) return;
      if (!surface.getContext("webgl2", { alpha: false, antialias: true })) return fallback();
      renderer.current = createJourney(surface, createFlight);
      setReady(true);
    }).catch(fallback);
    return () => {
      disposed = true;
      surface.removeEventListener("webglcontextlost", fallback);
      renderer.current?.destroy();
      renderer.current = undefined;
      setReady(false);
    };
  }, [mounted, reduced, failed]);

  const latest = useRef({ progress, flightTime });
  useEffect(() => {
    latest.current = { progress, flightTime };
    if (ready && visible) {
      try { renderer.current?.draw(progress, flightTime); } catch { setFailed(true); }
    }
  }, [progress, flightTime, visible, ready]);
  useEffect(() => {
    if (!ready || !visible) return;
    const resize = new ResizeObserver(() => {
      try { renderer.current?.draw(latest.current.progress, latest.current.flightTime); } catch { setFailed(true); }
    });
    resize.observe(canvas.current!);
    return () => resize.disconnect();
  }, [ready, visible]);
  return <>
    <canvas ref={canvas} aria-hidden="true" data-ready={ready && !failed}/>
    {(!ready || failed || reduced) && <ModelDevices progress={progress}/>}
  </>;
}
