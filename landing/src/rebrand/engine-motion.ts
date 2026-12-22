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
    const planes = path.map(([cx, cy], layer) => {
      const spacing = [54, 43.2, 36][layer]!;
      return (u: number, v: number): Point => [
        cx + (u - v) * spacing,
        cy + (u + v) * spacing * .41 + (layer === 2 ? 0 : 6 * Math.sin(t * 1.5 + u - v)),
      ];
    });
    path.forEach(([cx, cy], layer) => {
      const n = 2 + layer * 2;
      const at = planes[layer]!;
      const active = layer === stage;
      for (let u = -n; u <= n; u++) {
        for (let v = -n; v <= n; v++) {
          const p = at(u,v);
          const wire = active ? land + "77" : "#a4c6b53d";
          if (u < n) line(p, at(u + 1,v), wire);
          if (v < n) line(p, at(u,v + 1), wire);
          const selected = (u + v * 3) % 5 === 0;
          const group = layer === 2 && Math.abs(Math.abs(u - v) - 6) + Math.abs(u + v) <= 4;
          const hub = group && u + v === 0 && Math.abs(u) === 3;
          const lit = layer === 2 ? group && t >= 6 : active;
          if (lit && hub) dot(p, 32, node + "1a");
          if (lit && layer !== 2 && selected) dot(p, 14 + 5 * Math.sin(t * 4 + u + v), node + "24");
          const color = lit ? node : "#93a89f";
          dot(p, group ? 5 : selected ? 7 : 3, group ? color + "99" : color);
        }
      }
      line([at(n, -n)[0] + 25, cy], [1050,cy], active ? ink : "#53625c");
    });

    const origin = planes[0]!(0, 0);
    const middle = planes[1]!;
    const laptop = planes[2]!(-3, 3);
    const desktop = planes[2]!(3, -3);
    // One continuous route. Only the laptop receives the request from Engine.
    const route = [origin, middle(0, 0), middle(0, 3), middle(-2, 3), laptop, desktop];
    for (let i = 1; i < route.length; i++) {
      const chosen = i === 1 || t >= (i <= 3 ? 4 : 6);
      line(route[i - 1]!, route[i]!, chosen ? land : "#ffffff40", chosen ? 5 : 2);
    }
    route.forEach((p, i) => {
      const chosen = i === 0 || t >= (i <= 3 ? 4 : 6);
      const radius = i === 0 || i >= 4 ? 21 : 13;
      dot(p, radius + 5, background);
      dot(p, radius, chosen ? node : "#93a89f");
      dot(p, radius - 5, background);
      dot(p, radius / 3, chosen ? node : "#93a89f");
    });

    c.textBaseline = "middle";
    c.textAlign = "center";
    const labelScale = Math.min(1.5, Math.max(1, 420 / canvas.clientWidth));
    function label(x: number, name: string, layers: string) {
      c.fillStyle = node;
      c.font = `600 ${40 * labelScale}px "Geist Variable", sans-serif`;
      c.fillText(name, x, 1116 - 28 * (labelScale - 1));
      c.fillStyle = ink + "c2";
      c.font = `500 ${35 * labelScale}px "Geist Variable", sans-serif`;
      c.fillText(layers, x, 1164, 390);
    }
    label(laptop[0], "Laptop", "Layers 0–13");
    label(desktop[0], "Desktop", "Layers 14–27");

    // Sample the same timeline for scrolling, manual selection and playback.
    const times = [0, 4, 5.2, 6, 8, 10, 11.5, 13, 13.4, 14, 15];
    const journey = [...route, ...route.slice(0, -1).reverse()];
    function position(time: number) {
      const i = times.findIndex(end => end > time);
      if (i <= 0) return origin;
      const start = times[i - 1]!;
      return sample([journey[i - 1]!, journey[i]!], (time - start) / (times[i]! - start));
    }
    if (t > 0 && t < 15) {
      for (let i = 6; i > 0; i--) {
        const behind = t - i * .016;
        if (behind > 0) dot(position(behind), 9 - i, node + "99");
      }
      const packet = position(t);
      dot(packet, 24, node + "30");
      dot(packet, 12, node);
      dot(packet, 6, ink);
    }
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
