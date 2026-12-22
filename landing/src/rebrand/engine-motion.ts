type Point = [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
function sample(points: Point[], progress: number): Point {
  const position = Math.max(0, Math.min(1, progress)) * (points.length - 1);
  const i = Math.min(Math.floor(position), points.length - 2);
  const [x, y] = points[i]!, [u, v] = points[i + 1]!;
  return [mix(x, u, position - i), mix(y, v, position - i)];
}

export function prepareEngine(canvas: HTMLCanvasElement, onStage: (index: number) => void) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");

  const colors = getComputedStyle(canvas);
  const node = colors.getPropertyValue("--brand-node").trim();
  const land = colors.getPropertyValue("--brand-land").trim();
  const ink = colors.getPropertyValue("--brand-ivory").trim();
  const background = colors.getPropertyValue("--brand-night").trim();
  const clock = { time: 0, last: 0, frame: 0, stage: -1 };
  const size = Math.min(1200, Math.max(640, Math.ceil(canvas.clientWidth * Math.min(devicePixelRatio, 2))));
  canvas.width = canvas.height = size;

  function paint(c: CanvasRenderingContext2D, t: number) {
    const stage = t < 4 ? 0 : t < 8 ? 1 : 2;
    if (stage !== clock.stage) { clock.stage = stage; onStage(stage); }
    const reply = t >= 10;
    const leg = reply ? "reply" : t >= 8 ? "compute" : "request";
    if (canvas.dataset.leg !== leg) canvas.dataset.leg = leg;
    const path: Point[] = [[540,186], [540,505], [540,906]];
    c.setTransform(size / 1200, 0, 0, size / 1200, 0, 0);
    c.fillStyle = background;
    c.fillRect(0, 0, 1200, 1200);
    c.lineCap = "round";
    const line = (a: Point, b: Point, color: string, width = 2) => {
      c.beginPath(); c.moveTo(...a); c.lineTo(...b);
      c.strokeStyle = color; c.lineWidth = width; c.stroke();
    };
    const dot = (p: Point, radius: number, color: string) => {
      c.beginPath(); c.arc(...p, radius, 0, Math.PI * 2);
      c.fillStyle = color; c.fill();
    };
    // Three isometric lattices widen as the request fans out to compute.
    path.forEach(([cx, cy], layer) => {
      const n = 2 + layer * 2;
      const spacing = [54, 41, 36][layer]!;
      const active = layer === stage;
      const at = (u: number, v: number): Point => [
        cx + (u - v) * spacing,
        cy + (u + v) * spacing * .41 + 6 * Math.sin(t * 1.5 + u - v),
      ];
      for (let u = -n; u <= n; u++) {
        for (let v = -n; v <= n; v++) {
          const p = at(u,v);
          const wire = active ? land + "77" : "#a4c6b53d";
          if (u < n) line(p, at(u + 1,v), wire);
          if (v < n) line(p, at(u,v + 1), wire);
          const selected = (u + v * 3) % 5 === 0;
          if (active && selected) dot(p, 14 + 5 * Math.sin(t * 4 + u + v), node + "24");
          dot(p, selected ? 7 : 3, active ? node : "#93a89f");
        }
      }
      line([cx + 2 * n * spacing + 25, cy], [1050,cy], active ? ink : "#53625c");
      if (layer) {
        for (const offset of [-2,-1,1,2]) {
          line([cx + offset * spacing, cy], [cx, path[layer - 1]![1]], "#ffffff40");
        }
      }
    });
    const progress = reply ? 1 - Math.min(1, (t - 10) / 5) : Math.min(1, t / 8);
    const packet = sample(path, progress);
    line(path[0]!, path[2]!, "#ffffffaa", 3);
    for (let i = 12; i > 0; i--) {
      dot(sample(path, progress + (reply ? 1 : -1) * i * .009), 13 - i, node + "99");
    }
    dot(packet, 38 + 7 * Math.sin(t * 5), node + "30");
    dot(packet, 20, node);
    const [x,y] = packet;
    // Keep the moving caption clear of the wider lower lattices.
    c.fillStyle = background;
    c.fillRect(50, y - 26, 226, 52);
    line([276,y], [x - 48,y], "#ffffff88");
    c.fillStyle = ink;
    c.font = "32px monospace";
    c.textBaseline = "middle";
    c.fillText(reply ? "↑ REPLY" : stage === 2 ? "COMPUTE" : "↓ REQUEST", 72, y);
  }

  function tick(now: number) {
    if (clock.last && now - clock.last < 30) {
      clock.frame = requestAnimationFrame(tick);
      return;
    }
    if (clock.last) clock.time = (clock.time + Math.min(now - clock.last, 100) / 1000) % 16;
    clock.last = now;
    paint(ctx!, clock.time);
    clock.frame = requestAnimationFrame(tick);
  }
  return {
    play() { if (!clock.frame) clock.frame = requestAnimationFrame(tick); },
    pause() { cancelAnimationFrame(clock.frame); clock.frame = clock.last = 0; },
    seek(index: number) { clock.time = index * 4; paint(ctx, clock.time); },
  };
}
