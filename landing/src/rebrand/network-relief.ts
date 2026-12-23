type Anchor = readonly [u: number, depth: number, label?: string];
type Point = { x: number; y: number };
type Mesh = {
  anchors: Anchor[];
  routes: number[][];
  ties: [number, number][];
};

const wide: Mesh = {
  anchors: [
    [.045, .31, "Phone"], [.218, .035, "Laptop"], [.17, .56],
    [.38, .3], [.51, .51, "Desktop"], [.59, .06],
    [.72, .37], [.935, .55], [.918, .075, "Server"],
  ],
  routes: [[0, 1, 5, 8], [0, 3, 6, 8], [0, 2, 4, 7, 8]],
  ties: [[1, 3], [2, 3], [4, 5], [6, 7]],
};
const compact: Mesh = {
  anchors: [
    [.02, .32, "Phone"], [.28, .035, "Laptop"], [.5, .32],
    [.49, .64, "Desktop"], [.975, .14, "Server"],
  ],
  routes: [[0, 1, 4], [0, 2, 4], [0, 3, 4]],
  ties: [[1, 2], [2, 3]],
};

const tau = Math.PI * 2;
const ivory = "#fff4d8";
const amber = "#ffc15b";
const moss = "#0a1510";

function ease(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}

function tint(amount: number): string {
  return `rgb(255,${Math.round(244 - 51 * amount)},${Math.round(216 - 125 * amount)})`;
}

function bell(x: number): number {
  return Math.exp(-x * x);
}

// Sample the same quadratic for the wire and the moving tail.
function along(a: Point, b: Point, lift: number, t: number): Point {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t - 4 * lift * t * (1 - t),
  };
}

export function drawRelief(
  ctx: CanvasRenderingContext2D, w: number, h: number, time: number,
  px: number, py: number, mobile: boolean,
): void {
  if (w <= 0 || h <= 0) return;
  const clock = time % 9;
  const phase = tau * clock / 9;
  const gold = ease((clock - 1.5) / 2) * ease((7.5 - clock) / 1.65);
  const flash = ease((clock - 6) / 1.5) * ease((9 - clock) / 1.5);
  const front = (clock - 1.5) / 3.6;
  const lines = mobile ? 140 : 360;
  const mesh = mobile ? compact : wide;
  const scale = mobile ? .68 : 1;

  // Each rib rolls over its own horizon, then curves toward a common
  // vanishing point below the viewport. Depth zero is the lit rim.
  function rib(u: number) {
    const wave = bell((u - front) * 4) * gold;
    const fold = Math.sin(tau * (1.64 * u - .09) + .13 * Math.sin(phase));
    const ridge = .325 - .137 * fold - .084 * Math.cos(tau * (u - .72))
      + .025 * Math.sin(21 * u + phase) - .087 * wave - .035 * gold
      + .025 * py;
    const bend = scale * (.095 * Math.cos(7 * u + .3 * Math.sin(phase)) + .022 * px);
    const origin = u + .018 * px;
    const focus = .47 - .032 * px;
    const twist = .085 * Math.sin(10 * u + .28 * Math.cos(phase));
    function project(d: number): Point {
      const r = d / 1.32;
      const arch = 4 * r * (1 - r);
      return {
        x: w * (origin + (focus - origin) * r + bend * arch),
        y: h * (ridge + (1.52 - ridge) * r * r * (1.75 - .75 * r)
          + twist * arch * d),
      };
    }
    return { project, wave, fold };
  }

  function dot(p: Point, radius: number, color: string, opacity: number) {
    ctx.fillStyle = color;
    ctx.globalAlpha = opacity;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, tau);
    ctx.fill();
  }

  ctx.save();
  try {
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    // Uneven depth intervals concentrate samples around the lip. Stroke
    // whole spans at once so colour changes never require per-pixel work.
    const depths = [-.34, -.16, -.055, 0, .065, .17, .34, .61, 1.32];
    const light = [.11, .26, .58, 1, .76, .5, .33, .19];
    for (let i = 0; i < lines; i++) {
      const u = -.24 + 1.48 * i / (lines - 1);
      const { project, wave, fold } = rib(u);
      const sheen = .68 + .19 * fold + .11 * Math.cos(28 * u + .3 * Math.sin(phase));
      const grain = i % 5 === 0 ? 1 : .74 + .14 * Math.sin(i * 2.4);
      const warm = gold * (.58 + .36 * Math.sin(15 * u - phase)) + .5 * wave;
      const warmth = ease(warm * 1.45 - (i % 7) * .075);
      const color = tint(warmth);
      const rim = tint(warmth * .38);
      let p = project(depths[0]!);
      for (let band = 0; band < light.length; band++) {
        const start = depths[band]!;
        const span = depths[band + 1]! - start;
        const brightness = light[band]!;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        for (let j = 1; j <= 8; j++) {
          p = project(start + span * j / 8);
          ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = band === 7 ? "#90b29a" : band === 3 ? rim : color;
        ctx.lineWidth = .63 + brightness * .58 + (i % 5 === 0 ? .26 : 0);
        ctx.globalAlpha = Math.min(1, grain * brightness *
          (sheen + .32 * wave + .46 * flash + .28 * warmth));
        ctx.stroke();
      }
    }

    const peers = mesh.anchors.map(([u, d]) => rib(u).project(d));
    function link(a: Point, b: Point, lift: number, active: boolean) {
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo((a.x + b.x) / 2, (a.y + b.y) / 2 - 2 * lift, b.x, b.y);
      ctx.strokeStyle = active ? tint(gold) : ivory;
      ctx.lineWidth = active ? 1.1 : .8;
      ctx.globalAlpha = active ? .54 + .29 * gold : .35;
      ctx.stroke();
    }
    for (const [a, b] of mesh.ties) link(peers[a]!, peers[b]!, .045 * h, false);
    mesh.routes.forEach((route, k) => {
      const progress = ease((clock - 3) / 4.5);
      const position = (progress + (k - 1) * .095 * Math.sin(progress * Math.PI))
        * (route.length - 1);
      const lift = h * (k === 0 ? .085 : k === 1 ? .045 : -.035);
      for (let i = 1; i < route.length; i++) {
        link(peers[route[i - 1]!]!, peers[route[i]!]!, lift, true);
      }
      if (progress <= 0 || progress >= 1) return;
      for (let j = 22; j >= 0; j--) {
        const at = position - j * .012;
        if (at < 0) continue;
        const index = Math.floor(at);
        const p = along(peers[route[index]!]!, peers[route[index + 1]!]!, lift, at - index);
        const intensity = 1 - j / 23;
        dot(p, 2.4 * intensity, amber, intensity * .8);
        if (j === 0) {
          dot(p, 13, amber, .12);
          dot(p, 7, amber, .32);
          dot(p, 3.8, amber, 1);
          dot(p, 2, ivory, 1);
        }
      }
    });

    ctx.font = '500 12px "Geist Variable", Geist, sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    peers.forEach((p, i) => {
      const device = mesh.anchors[i]![2];
      const verified = device === "Server" && clock >= 7.5;
      const label = verified ? "Verified" : device;
      dot(p, 10 + flash * 4, ivory, .13 + flash * .12);
      if (verified) {
        dot(p, 10, amber, 1);
        ctx.strokeStyle = moss;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(p.x - 4, p.y);
        ctx.lineTo(p.x - 1, p.y + 3);
        ctx.lineTo(p.x + 5, p.y - 3);
        ctx.stroke();
      } else {
        dot(p, 5.3, moss, .86);
        dot(p, label ? 3.6 : 2.9, ivory, 1);
      }
      if (!label) return;
      const x = Math.max(32, Math.min(w - 32, p.x));
      const y = Math.max(11, Math.min(h - 11, p.y + (label === "Desktop" ? 20 : -20)));
      ctx.strokeStyle = moss;
      ctx.lineWidth = 3.5;
      ctx.strokeText(label, x, y);
      ctx.fillStyle = ivory;
      ctx.fillText(label, x, y);
    });
  } finally {
    ctx.restore();
  }
}
