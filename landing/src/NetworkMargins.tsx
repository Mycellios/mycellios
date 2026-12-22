import { useEffect, useRef } from "react";

function createMesh(width: number, height: number, right: boolean) {
  let seed = right ? 8171 : 3917;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const columns = width < 140 ? 1 : Math.max(2, Math.round(width / 110));
  const rows = Math.max(4, Math.round(height / 110));
  const peers = Array.from({ length: columns * rows }, (_, i) => {
    const column = i % columns;
    const offset = columns === 1 ? .23 + .36 * (i % 2) + random() * .18 : .16 + random() * .68;
    const left = width * (column + offset) / columns;
    const top = height * (Math.floor(i / columns) + .16 + random() * .68) / rows;
    const phase = random() * 2 * Math.PI;
    const speed = 2 * Math.PI / (60 + random() * 30);
    const fade = 1 - (left / width) ** 2;
    return { left, top, phase, speed, fade, x: left, y: top, links: [] as number[] };
  });

  // Vertical chains with staggered cross-links give each interior peer two or three neighbors.
  const link = (a: number, b: number) => {
    peers[a]!.links.push(b);
    peers[b]!.links.push(a);
  };
  for (let i = columns; i < peers.length; i++) link(i - columns, i);
  for (let row = 0; row < rows; row++) {
    const edge = row === 0 || row === rows - 1;
    for (let col = edge ? 0 : row % 2; col < columns - 1; col += edge ? 1 : 2) {
      const i = row * columns + col;
      link(i, i + 1);
    }
  }

  let cycle = -1;
  const path: number[] = [];
  return (pen: CanvasRenderingContext2D, time: number, animate: boolean) => {
    pen.lineWidth = 1;
    pen.fillStyle = pen.strokeStyle = "#fff";
    for (const peer of peers) {
      const angle = peer.phase + time * peer.speed;
      peer.x = peer.left + 3 * Math.cos(angle);
      peer.y = peer.top + 3 * Math.sin(angle);
    }
    peers.forEach((peer, i) => {
      for (const j of peer.links) {
        if (j < i) continue;
        const other = peers[j]!;
        pen.globalAlpha = .06 * (peer.fade + other.fade) / 2;
        pen.beginPath();
        pen.moveTo(peer.x, peer.y);
        pen.lineTo(other.x, other.y);
        pen.stroke();
      }
      pen.globalAlpha = .18 * peer.fade;
      pen.beginPath();
      pen.arc(peer.x, peer.y, 1.5, 0, 2 * Math.PI);
      pen.fill();
    });

    const clock = time + (right ? 3.5 : 0);
    const progress = (clock % 7) / 1.2;
    if (animate && progress < 3.5) {
      if (cycle !== Math.floor(clock / 7)) {
        cycle = Math.floor(clock / 7);
        const down = random() < .5;
        const start = Math.floor(random() * (rows - 3) * columns);
        path[0] = down ? start : start + 3 * columns;
        for (let i = 0; i < 3; i++) {
          const from = path[i]!;
          const across = peers[from]!.links.filter(j => Math.abs(j - from) < columns && j !== path[i - 1]);
          path[i + 1] = across.length && random() < .45 ? across[0]! : from + (down ? columns : -columns);
        }
      }
      const hop = Math.min(2, Math.floor(progress));
      const a = peers[path[hop]!]!;
      const b = peers[path[hop + 1]!]!;
      const t = Math.min(1, progress - hop);
      pen.globalAlpha = .35 * (a.fade + (b.fade - a.fade) * t) * Math.min(1, progress * 5, (3.5 - progress) * 2);
      pen.beginPath();
      pen.arc(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, 2, 0, 2 * Math.PI);
      pen.fill();
      const arrival = Math.floor(progress);
      const age = (progress - arrival) * 2;
      if (arrival && age < 1) {
        const peer = peers[path[arrival]!]!;
        pen.globalAlpha = .35 * peer.fade * (1 - age);
        pen.beginPath();
        pen.arc(peer.x, peer.y, 2 + 7 * age, 0, 2 * Math.PI);
        pen.stroke();
      }
    }
    pen.globalAlpha = 1;
  };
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
    let mesh: ReturnType<typeof createMesh> | undefined;
    let meshWidth = 0;
    let meshHeight = 0;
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
      if (!mesh || width !== meshWidth || height !== meshHeight) {
        mesh = createMesh(width, height, right);
        meshWidth = width;
        meshHeight = height;
      }
      mesh(pen, elapsed, animate);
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
