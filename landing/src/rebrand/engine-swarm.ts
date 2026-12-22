// A Fibonacci sphere with an uneven surface. Adjacent spiral families form
// local triangles, with longer links crossing between distant peers.
const tau = Math.PI * 2;
const { sin, cos } = Math;
const count = 610;
const peers = Array.from({length: count}, (_, i) => {
  const latitude = 1 - (2 * i + 1) / count;
  const longitude = i * Math.PI * (3 - Math.sqrt(5));
  const radius = 219 + 26 * sin(longitude * 3 + latitude * 6) + 13 * sin(i * 74);
  const ring = radius * Math.sqrt(1 - latitude ** 2);
  return { u: ring * cos(longitude), v: radius * latitude, w: ring * sin(longitude) };
});

export function mountSwarm(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const colors = getComputedStyle(canvas);
  const highlight = colors.getPropertyValue("--brand-node").trim();
  const ink = colors.getPropertyValue("--brand-land").trim();
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const examples = document.getElementById("engine-uses");
  const originalTransform = canvas.style.transform;
  let progress = 0;
  let paused = false;
  let time = 0, frame = 0, previous = 0, visible = false;
  let x = 0, y = 0, targetX = 0, targetY = 0;

  function draw(c: CanvasRenderingContext2D) {
    const scale = canvas.width / 680;
    c.setTransform(scale, 0, 0, scale, canvas.width / 2, canvas.height / 2);
    c.clearRect(-340, -340, 680, 680);
    const mobile = window.innerWidth <= 900;
    if (motion.matches) {
      progress = 0;
      canvas.style.transform = originalTransform;
    } else if (!paused) {
      const scroll = Math.max(0, window.scrollY);
      progress = Math.min(1, scroll / window.innerHeight);
      if (examples) {
        const end = scroll + examples.getBoundingClientRect().top - window.innerHeight * .4;
        const t = Math.min(1, scroll / Math.max(1, end));
        const ease = t * t * (3 - 2 * t);
        const drop = ease * (mobile ? 36 : 90);
        const zoom = 1 + ease * (mobile ? .06 : .12);
        canvas.style.transform = ease ? `translateY(${drop}px) scale(${zoom})` : originalTransform;
      }
    }
    const yaw = time * .085 + x * .58 + progress * (mobile ? .24 : .38);
    const pitch = -.34 + y * .52 + .14 * sin(time * .27);
    const cy = cos(yaw), sy = sin(yaw), cp = cos(pitch), sp = sin(pitch);
    c.rotate(-.36);
    c.fillStyle = highlight;
    for (let i = 0; i < 1120; i++) {
      const a = i * 2.4 + time * .026;
      const r = 194 + (i * 89 % 137);
      c.globalAlpha = (.44 + .25 * sin(i + time)) * (333 - r) / 139;
      const size = i % 9 ? 1.3 : 2.6;
      c.fillRect(r * cos(a), r * sin(a), size, size);
    }
    const projected = peers.map(({u,v,w}, i) => {
      const z = w * cy + u * sy;
      const depth = z * cp + v * sp;
      const scale = 840 / (840 - depth) * (1 + .026 * sin(time + i));
      return { x: (u * cy - w * sy) * scale, y: (v * cp - z * sp) * scale, d: .5 + depth / 530 };
    });
    c.lineCap = "round";
    for (const [i, a] of projected.entries()) {
      for (const step of [21, 34, 55, 177]) {
        const b = projected[i + step];
        if (!b || (step === 177 && i % 4)) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const depth = (a.d + b.d) / 2;
        c.strokeStyle = ink;
        c.globalAlpha = .045 + depth ** 2 * (step === 177 ? .24 : .56);
        c.lineWidth = .55 + depth * .75;
        c.beginPath();
        c.moveTo(a.x, a.y);
        c.lineTo(b.x, b.y);
        c.stroke();
        if ((i + step) % 13) continue;
        const t = (time * (.31 + .06 * (i % 5)) + i * .618) % 1;
        c.globalAlpha = (.32 + .68 * depth) * sin(Math.PI * t);
        c.strokeStyle = highlight;
        c.lineWidth = 1.6 + depth;
        c.beginPath();
        c.moveTo(a.x + dx * t, a.y + dy * t);
        c.lineTo(a.x + dx * Math.min(1,t + .14), a.y + dy * Math.min(1,t + .14));
        c.stroke();
      }
    }
    for (const [i, a] of projected.entries()) {
      const hub = i % 19 === 0;
      const r = (hub ? 4.6 : 1.8) * (.45 + a.d);
      if (hub) {
        c.globalAlpha = .13 + .3 * a.d;
        c.lineWidth = 1;
        c.beginPath();
        c.arc(a.x, a.y, r * (2.2 + .4 * sin(time * 2 + i)), 0, tau);
        c.stroke();
        c.globalAlpha = .13;
        c.fill();
      }
      c.globalAlpha = Math.min(1, .15 + a.d * 1.3);
      c.beginPath();
      c.arc(a.x, a.y, r, 0, tau);
      c.fill();
    }
  }

  function tick(now: number) {
    if (!previous || now - previous >= 1000 / 40) {
      if (previous) time += Math.min(now - previous, 60) / 1000;
      previous = now;
      x += (targetX - x) * .09;
      y += (targetY - y) * .09;
      draw(ctx!);
    }
    frame = requestAnimationFrame(tick);
  }
  function sync() {
    cancelAnimationFrame(frame);
    previous = 0;
    if (visible && !paused && !document.hidden && !motion.matches) frame = requestAnimationFrame(tick);
  }
  function motionChanged() {
    sync();
    if (motion.matches) draw(ctx!);
  }
  const resize = new ResizeObserver(() => {
    const size = Math.min(1300, Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 2)));
    if (!size || (size === canvas.width && size === canvas.height)) return;
    canvas.width = canvas.height = size;
    draw(ctx);
  });
  const observer = new IntersectionObserver(([entry]) => { visible = !!entry?.isIntersecting; sync(); });
  function move(event: PointerEvent) {
    if (event.pointerType === "touch") return;
    const bounds = canvas.getBoundingClientRect();
    targetX = 2 * (event.clientX - bounds.left) / bounds.width - 1;
    targetY = 2 * (event.clientY - bounds.top) / bounds.height - 1;
  }
  function leave() { targetX = targetY = 0; }
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerleave", leave);
  document.addEventListener("visibilitychange", sync);
  motion.addEventListener("change", motionChanged);
  resize.observe(canvas);
  observer.observe(canvas);
  return { setPaused(value: boolean) { paused = value; sync(); }, destroy() {
    cancelAnimationFrame(frame);
    canvas.style.transform = originalTransform;
    resize.disconnect();
    observer.disconnect();
    canvas.removeEventListener("pointermove", move);
    canvas.removeEventListener("pointerleave", leave);
    document.removeEventListener("visibilitychange", sync);
    motion.removeEventListener("change", motionChanged);
  }};
}
