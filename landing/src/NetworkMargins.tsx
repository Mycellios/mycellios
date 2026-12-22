import { useEffect, useRef } from "react";

const turn = 2 * Math.PI;
const far = { radius: 1, alpha: .20, link: .06, drift: 2 };
const mid = { radius: 2, alpha: .42, link: .12, drift: 4 };
const near = { radius: 3.2, alpha: .78, link: .20, drift: 7 };

function createMesh(width: number, height: number, right: boolean) {
  let seed = right ? 8171 : 3917;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const jitter = () => (random() - .5) * .64;
  const columns = Math.max(2, Math.round(width / 92));
  const rows = Math.max(5, Math.round(height / 92));
  const ring = Math.min(11, width * .16);
  const arc = Math.min(18, width * .25);
  const inset = (value: number, size: number, padding: number) =>
    Math.max(padding, Math.min(size - padding, value));
  const peers = Array.from({ length: columns * rows }, (_, i) => {
    const column = i % columns;
    const row = Math.floor(i / columns);
    const depth = random();
    const tier = depth < .45 ? far : depth < .85 ? mid : near;
    const padding = tier.radius + tier.drift + 1;
    const left = inset(width * (column + .5 + jitter()) / columns, width, padding);
    const top = inset(height * (row + (column % 2 ? .65 : .35) + jitter()) / rows, height, padding);
    const phase = random() * turn;
    const speed = turn / (60 + random() * 30);
    return { i, left, top, phase, speed, tier, x: left, y: top, fade: 1,
      anchor: false, separation: Infinity, links: new Set<number>() };
  });
  type Peer = typeof peers[number];
  const distance = (a: Peer, b: Peer) => (a.left - b.left) ** 2 + (a.top - b.top) ** 2;

  // Spread the anchors across the margin before measuring the final links.
  const anchors: Peer[] = [];
  const count = Math.max(2, Math.round(peers.length / 9));
  let next = peers[Math.floor(random() * peers.length)]!;
  while (anchors.length < count) {
    const anchor = next;
    anchor.anchor = true;
    anchors.push(anchor);
    const padding = arc + anchor.tier.drift + 1;
    anchor.left = inset(anchor.left, width, padding);
    anchor.top = inset(anchor.top, height, padding);
    let best = -1;
    for (const peer of peers) {
      if (peer.anchor) continue;
      peer.separation = Math.min(peer.separation, distance(peer, anchor));
      if (peer.separation > best) {
        best = peer.separation;
        next = peer;
      }
    }
  }

  const edges: { a: Peer; b: Peer; alpha: number }[] = [];
  const groups = peers.map(peer => peer.i);
  const link = (a: Peer, b: Peer) => {
    if (a.links.has(b.i)) return;
    a.links.add(b.i);
    b.links.add(a.i);
    edges.push({ a, b, alpha: Math.max(a.tier.link, b.tier.link) });
    const from = groups[b.i];
    const to = groups[a.i]!;
    if (from !== to) groups.forEach((group, i) => {
      if (group === from) groups[i] = to;
    });
  };
  const nearest = peers.map(a => peers.filter(b => b !== a).sort((b, c) => distance(a, b) - distance(a, c)));
  for (const peer of peers) {
    for (const neighbor of nearest[peer.i]!.slice(0, 3)) link(peer, neighbor);
  }
  // Bridge only disconnected clusters, using their shortest available edge.
  while (groups.some(group => group !== groups[0])) {
    let bridge: [Peer, Peer] | undefined;
    let shortest = Infinity;
    for (const a of peers) {
      const b = nearest[a.i]!.find(other => groups[a.i] !== groups[other.i]);
      if (b && distance(a, b) < shortest) {
        shortest = distance(a, b);
        bridge = [a, b];
      }
    }
    if (!bridge) break;
    link(...bridge);
  }

  const events = anchors.map(anchor => {
    const targets = nearest[anchor.i]!.slice(0, 3);
    const pairs = targets.flatMap((a, i) => targets.slice(i + 1).map(b => ({ a, b })));
    pairs.sort((p, q) => distance(p.a, p.b) - distance(q.a, q.b));
    const faces = pairs.filter(({ a, b }) => a.links.has(b.i)).slice(0, 2);
    if (!faces.length) {
      const pair = pairs[0]!;
      link(pair.a, pair.b);
      faces.push(pair);
    }
    return { anchor, targets, faces };
  });

  return (pen: CanvasRenderingContext2D, time: number, animate: boolean) => {
    pen.lineWidth = 1;
    pen.fillStyle = pen.strokeStyle = "#fff";
    const clock = animate ? time + (right ? 4.5 : 0) : 0;
    const age = clock % 9;
    const { anchor, targets, faces } = events[Math.floor(clock / 9) % events.length]!;
    for (const peer of peers) {
      const angle = peer.phase + (animate ? time * peer.speed : 0);
      peer.x = peer.left + peer.tier.drift * Math.cos(angle);
      peer.y = peer.top + peer.tier.drift * Math.sin(angle);
      peer.fade = 1 - .85 * Math.max(0, (peer.x / width - .65) / .35);
    }

    const light = animate ? Math.sin(Math.PI * (age - 2.4) / 1.8) : 1;
    if (!animate || (age > 2.4 && age < 4.2)) {
      for (const { a, b } of faces) {
        pen.globalAlpha = .055 * light * (anchor.fade + a.fade + b.fade) / 3;
        pen.beginPath();
        pen.moveTo(anchor.x, anchor.y);
        pen.lineTo(a.x, a.y);
        pen.lineTo(b.x, b.y);
        pen.closePath();
        pen.fill();
        if (!animate) break;
      }
    }
    for (const { a, b, alpha } of edges) {
      pen.globalAlpha = alpha * (a.fade + b.fade) / 2;
      pen.beginPath();
      pen.moveTo(a.x, a.y);
      pen.lineTo(b.x, b.y);
      pen.stroke();
    }
    for (const peer of peers) {
      pen.globalAlpha = (peer.anchor ? 1 : peer.tier.alpha) * peer.fade;
      pen.beginPath();
      pen.arc(peer.x, peer.y, peer.anchor ? 4 : peer.tier.radius, 0, turn);
      pen.fill();
      if (!peer.anchor) continue;
      pen.globalAlpha = .45 * peer.fade;
      pen.beginPath();
      pen.arc(peer.x, peer.y, ring, 0, turn);
      pen.stroke();
      const start = peer.phase + turn * clock / 48;
      pen.globalAlpha = .28 * peer.fade;
      pen.beginPath();
      pen.arc(peer.x, peer.y, arc, start, start + turn * 100 / 360);
      pen.stroke();
    }
    if (animate && (age < 2.4 || (age >= 4.2 && age < 6.6))) {
      const t = age < 2.4 ? age / 2.4 : (6.6 - age) / 2.4;
      for (const target of targets) {
        pen.globalAlpha = (anchor.fade + (target.fade - anchor.fade) * t) * Math.min(1, t * 8, (1 - t) * 8);
        pen.beginPath();
        pen.arc(anchor.x + (target.x - anchor.x) * t, anchor.y + (target.y - anchor.y) * t, 2, 0, turn);
        pen.fill();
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
