import { useEffect, useRef } from "react";

const cells = 12;
const dx = 12;
const dy = dx / Math.sqrt(3);
const radius = cells * dx;
const faint = "rgba(255,255,255,.13)";
const mid = "rgba(255,255,255,.32)";
const bright = "rgba(255,255,255,.74)";

type Pen = CanvasRenderingContext2D;

// Coordinates are relative to the centre of the top face, in CSS pixels.
function plate(pen: Pen, unit: number, depth: number, rear: boolean) {
  const w = unit * cells;
  const h = w / Math.sqrt(3);
  pen.beginPath();
  pen.moveTo(-w, 0);
  pen.lineTo(0, -h);
  pen.lineTo(w, 0);
  pen.lineTo(w, depth);
  pen.lineTo(0, h + depth);
  pen.lineTo(-w, depth);
  pen.closePath();
  pen.fillStyle = "#000";
  pen.fill();
  pen.strokeStyle = rear ? faint : mid;
  pen.stroke();
  pen.beginPath();
  pen.moveTo(-w, 0);
  pen.lineTo(0, h);
  pen.lineTo(w, 0);
  pen.moveTo(0, h);
  pen.lineTo(0, h + depth);
  pen.strokeStyle = rear ? mid : bright;
  pen.stroke();
}

function matrix(pen: Pen, layer: number, progress: number, rear: boolean) {
  plate(pen, dx, 7, rear);
  pen.strokeStyle = faint;
  pen.beginPath();
  for (let i = 1; i < cells; i++) {
    for (const side of [-1, 1]) {
      pen.moveTo(side * dx * i, (i - cells) * dy);
      pen.lineTo(side * dx * (i - cells), i * dy);
    }
  }
  pen.stroke();

  if (progress < 0 || progress > 1) return;
  // A diagonal sweep through contiguous 2 × 2 blocks. The pattern is
  // illustrative and independent of the live job counts.
  for (let row = 0; row < cells; row += 2) {
    for (let col = 0; col < cells; col += 2) {
      const distance = Math.abs(progress * 16 - 3 - (row + col) / 2);
      if (distance >= 3 || (row + col * 2 + layer) % 5 === 0) continue;
      pen.globalAlpha = (1 - distance / 3) * (rear ? .25 : .72);
      pen.fillStyle = "#fff";
      pen.beginPath();
      const x = (col - row) * dx;
      const y = (col + row - cells + 2) * dy;
      pen.moveTo(x - 2 * dx, y);
      pen.lineTo(x, y - 2 * dy);
      pen.lineTo(x + 2 * dx, y);
      pen.lineTo(x, y + 2 * dy);
      pen.closePath();
      pen.fill();
    }
  }
  pen.globalAlpha = 1;
}

function beam(pen: Pen, reach: number, pulse: number, rear: boolean) {
  // Turn at the cube onto the perpendicular axis of the isometric plane.
  const turn = Math.min(88, reach * .56);
  const height = (x: number) => (turn - Math.abs(x - turn)) / Math.sqrt(3);
  const segment = (start: number, end: number) => {
    pen.beginPath();
    pen.moveTo(start, height(start));
    if (start < turn && end > turn) pen.lineTo(turn, height(turn));
    pen.lineTo(end, height(end));
    pen.stroke();
  };
  pen.strokeStyle = rear ? faint : mid;
  segment(0, reach);
  if (pulse >= 0 && pulse <= 1) {
    pen.strokeStyle = bright;
    const head = pulse * (reach + 20);
    segment(Math.max(0, head - 20), Math.min(head, reach));
  }
  for (const x of [turn, reach]) {
    pen.save();
    pen.translate(x, height(x) - 4);
    plate(pen, 7 / cells, 8, rear);
    pen.restore();
  }
}

function tower(pen: Pen, width: number, height: number, time: number, right: boolean, rear: boolean) {
  const centre = rear ? Math.min(485, width - radius - 6) : Math.min(150, width - 178);
  const pitch = rear ? 158 : 128;
  const offset = (right ? 97 : 32) + (rear ? 67 : 0);
  const clock = time + (right ? 5.6 : 0) + (rear ? 8 : 0);
  // Paint bottom to top so the front lips occlude the next layer.
  for (let i = Math.ceil(height / pitch) + 1; i >= -2; i--) {
    const y = offset + i * pitch + 6 * Math.sin(clock * Math.PI / 9 + i * .85);
    if (y < -220 || y > height + 220) continue;
    const phase = (6 - i % 6) % 6;
    const cycle = clock % 15;
    pen.save();
    pen.translate(centre, y);
    matrix(pen, i, cycle / 2 - phase, rear);
    if (phase % 2 === 1) {
      if (rear) pen.scale(-1, 1);
      const start = radius - 3 * dx;
      const reach = (rear ? centre : width - centre) - start - 12;
      pen.translate(start, 3 * dy + 4);
      beam(pen, reach, phase === 5 ? (cycle - 12) / 3 : -1, rear);
    }
    pen.restore();
  }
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
      if (width >= 450) tower(pen, width, height, elapsed, right, true);
      tower(pen, width, height, elapsed, right, false);
    };
    const tick = (now: number) => {
      if (now - last >= 1000 / 30 - 1) {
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
