import { useEffect, useRef } from "react";

function surface(pen: CanvasRenderingContext2D, width: number, height: number, time: number, right: boolean) {
  // Both canvases measure x from the outer edge towards the content.
  const span = Math.max(0, width - 12);
  const count = Math.round(24 + 66 * Math.max(0, Math.min(1, (width - 62) / (760 - 62))));
  const wave = (period: number) => Math.sin(2 * Math.PI * time / period);
  const a = wave(97);
  const b = wave(139);
  const c = wave(181);

  // Join corresponding points on two offset curves. Stagger their heights
  // so the lines cross along a fold instead of converging on one point.
  const line = (t: number) => {
    if (right) {
      // A broad fan with a bowed upper edge and a low crossing.
      pen.moveTo(span * (.93 - 1.16 * t * t + .06 * b), height * (-.16 + 1.02 * t + .03 * a));
      pen.lineTo(span * (-.19 + 1.11 * t + .07 * c), height * (.43 + .74 * t + .03 * b));
    } else {
      // Opposing S curves turn through the upper third of the margin.
      const twist = .52 * Math.sin(1.55 * Math.PI * (t - .35));
      pen.moveTo(span * (.41 + twist + .06 * a), height * (-.31 + 1.19 * t + .03 * c));
      pen.lineTo(span * (.41 - twist + .06 * b), height * (.11 + 1.19 * t + .03 * a));
    }
  };

  // Stroke each weight as one path to limit brightness at intersections.
  pen.lineWidth = 1;
  pen.strokeStyle = "#fff";
  for (const accent of [false, true]) {
    pen.beginPath();
    for (let i = 0; i < count; i++) {
      if ((i % 11 === 0) === accent) line(i / (count - 1));
    }
    pen.globalAlpha = accent ? .28 : .10;
    pen.stroke();
  }

  const sweep = time % 48;
  pen.globalAlpha = .60 * Math.min(1, sweep / 6, (48 - sweep) / 6);
  pen.beginPath();
  line(sweep / 48);
  pen.stroke();
  pen.globalAlpha = 1;
}

function NetworkMargin({ right, animate }: { right: boolean; animate: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let visible = typeof IntersectionObserver === "undefined";
    let frame = 0;
    let last = 0;
    let elapsed = 1;
    const draw = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      const pen = canvas.getContext("2d");
      if (!pen) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(width * ratio);
      const h = Math.round(height * ratio);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      pen.setTransform(right ? -ratio : ratio, 0, 0, ratio, right ? w : 0, 0);
      pen.clearRect(0, 0, width, height);
      surface(pen, width, height, elapsed, right);
    };
    const tick = (now: number) => {
      if (now - last >= 1000 / 20 - 1) {
        if (last) elapsed += (now - last) / 1000;
        last = now;
        draw();
      }
      frame = requestAnimationFrame(tick);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      last = 0;
      if (!visible || document.hidden || !canvas.clientWidth) return;
      draw();
      if (animate) frame = requestAnimationFrame(tick);
    };
    const intersection = visible ? null : new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting;
      sync();
    });
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    intersection?.observe(canvas);
    resize?.observe(canvas);
    sync();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("resize", sync);
    return () => {
      cancelAnimationFrame(frame);
      intersection?.disconnect();
      resize?.disconnect();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("resize", sync);
    };
  }, [animate, right]);

  return <div className={right ? "net-margin net-margin-right" : "net-margin net-margin-left"} aria-hidden="true">
    <canvas ref={ref} />
  </div>;
}

export function NetworkMargins({ animate }: { animate: boolean }) {
  return <>
    <NetworkMargin right={false} animate={animate} />
    <NetworkMargin right animate={animate} />
  </>;
}
