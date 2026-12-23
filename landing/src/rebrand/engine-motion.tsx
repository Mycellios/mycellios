import { useEffect, useRef } from "react";
import { nodes, routeAt } from "./engine-route";
import { createJourney } from "./engine-world";

export default function World({ seconds, visible, fail }: {
  seconds: number; visible: boolean; fail: () => void;
}) {
  const overlay = useRef<SVGSVGElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<ReturnType<typeof createJourney> | undefined>(undefined);
  const latest = useRef(seconds);
  useEffect(() => {
    const surface = canvas.current!;
    if (!surface.getContext("webgl2", { alpha: true, antialias: true })) return fail();
    try {
      renderer.current = createJourney(surface, overlay.current!);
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
  const leg = Math.max(0, routeAt(seconds).index);
  return <>
    <canvas ref={canvas} aria-hidden="true" data-ready="true"/>
    <svg ref={overlay} className="flight-route" aria-hidden="true">
      <path className="flight-track" fill="none" stroke="var(--engine-secondary)" strokeWidth="1" strokeDasharray="4 5"/>
      <path className="flight-progress" fill="none" stroke="var(--brand-land)" strokeWidth="1.5" strokeLinecap="round"/>
      <circle className="flight-packet" r="4" fill="var(--brand-ivory)" stroke="var(--brand-land)" strokeWidth="1"/>
      {[leg, leg + 1].map((stop, i) => {
        const device = nodes[stop - 1];
        return <g key={i} className="flight-pin">
          <circle r="10" fill="#101612" stroke="var(--brand-land)" strokeWidth="1"/>
          {device ? <text y="4">{stop}</text> : <>
            <rect x="-3.5" y="-6" width="7" height="12" rx="1.5" stroke="var(--brand-ivory)" strokeWidth="1" fill="none"/>
            <path d="M-1 4h2" stroke="var(--brand-ivory)"/>
          </>}
          <text className="flight-city" y="29">{device?.city ?? "San Francisco"}</text>
        </g>;
      })}
    </svg>
  </>;
}
