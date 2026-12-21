// A tilted torus of filaments. Points travelling along the coils are decorative.
const tau = Math.PI * 2;
const { sin, cos } = Math;
const strands = Array.from({length: 108}, (_, i) => ({
  phase: i * tau / 108,
  offset: sin(i * 31.71),
  speed: .07 + (i % 7) * .004,
}));

export function mountSpore(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const colors = getComputedStyle(canvas);
  const gold = colors.getPropertyValue("--home-gold").trim();
  const ivory = colors.getPropertyValue("--home-ink").trim();
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let paused = false;
  let time = 0, frame = 0, previous = 0, visible = false;
  let x = 0, y = 0, targetX = 0, targetY = 0;

  function draw(c: CanvasRenderingContext2D) {
    const scale = canvas.width / 680;
    c.setTransform(scale, 0, 0, scale, canvas.width / 2, canvas.height / 2);
    c.clearRect(-340, -340, 680, 680);
    const tilt = .53 + sin(time * .38) * .19 + y * .4;
    const roll = -.54 + sin(time * .21) * .22 + x * .46;
    const ct = cos(tilt), st = sin(tilt);
    c.rotate(roll);
    c.fillStyle = gold;
    for (let i = 0; i < 740; i++) {
      const angle = i * 2.4 + time * (.022 + (i % 5) * .008);
      const r = 160 + (i * 89 % 166);
      c.globalAlpha = (.35 + .28 * sin(i + time)) * (330 - r) / 170;
      const size = i % 9 ? 1.2 : 2.5;
      c.fillRect(r * cos(angle), r * sin(angle), size, size);
    }
    // Project a twisted bundle around the eye. The surface ripples independently
    // of the travelling points so the silhouette keeps changing at rest.
    for (const [i, strand] of strands.entries()) {
      const {phase, offset, speed} = strand;
      const bead = Math.floor(((time * speed + i * .618) % 1) * 144);
      const thread = 68 + offset * 12 + 14 * sin(phase * 3 + time);
      const bright = i % 9 === 0;
      c.strokeStyle = bright ? ivory : gold;
      c.globalAlpha = bright ? .56 : .18 + .1 * offset;
      c.lineWidth = bright ? 1.1 : .85;
      c.beginPath();
      let bx = 0, by = 0, depth = 0;
      for (let j = 0; j <= 144; j++) {
        const a = j * tau / 144;
        const twist = phase + a * 3 - time * .78 + .45 * sin(phase * 5 + a * 2 + time * .5);
        const radius = 190 + thread * cos(twist) + 13 * sin(5 * a - time * .65);
        const z = thread * sin(twist);
        const v = radius * sin(a);
        const distance = v * st + z * ct;
        const perspective = 960 / (960 - distance);
        const px = radius * cos(a) * perspective;
        const py = (v * ct - z * st) * perspective;
        c.lineTo(px, py);
        if (j === bead) { bx = px; by = py; depth = perspective; }
      }
      c.closePath();
      c.stroke();
      c.fillStyle = bright ? ivory : gold;
      c.globalAlpha = .9;
      c.beginPath();
      c.arc(bx, by, depth * (bright ? 3.1 : 1.55), 0, tau);
      c.fill();
      if (bright) {
        c.globalAlpha = .12;
        c.beginPath();
        c.arc(bx, by, 9 * depth, 0, tau);
        c.fill();
      }
    }
    c.rotate(-roll);
    c.strokeStyle = gold;
    c.lineWidth = 1;
    for (let i = 0; i < 3; i++) {
      const pulse = (time / 4 + i / 3) % 1;
      c.globalAlpha = .55 * (1 - pulse);
      c.beginPath();
      c.arc(0, 0, 49 + pulse * 120, 0, tau);
      c.stroke();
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
  const resize = new ResizeObserver(() => {
    const size = Math.min(1300, Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 2)));
    if (!size || (size === canvas.width && size === canvas.height)) return;
    canvas.width = canvas.height = size;
    draw(ctx);
  });
  const observer = new IntersectionObserver(([entry]) => { visible = !!entry?.isIntersecting; sync(); });
  function move(event: PointerEvent) {
    if (event.pointerType === "touch") return;
    targetX = 2 * event.offsetX / canvas.clientWidth - 1;
    targetY = 2 * event.offsetY / canvas.clientHeight - 1;
  }
  function leave() { targetX = targetY = 0; }
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerleave", leave);
  document.addEventListener("visibilitychange", sync);
  motion.addEventListener("change", sync);
  resize.observe(canvas);
  observer.observe(canvas);
  return { setPaused(value: boolean) { paused = value; sync(); }, destroy() {
    cancelAnimationFrame(frame);
    resize.disconnect();
    observer.disconnect();
    canvas.removeEventListener("pointermove", move);
    canvas.removeEventListener("pointerleave", leave);
    document.removeEventListener("visibilitychange", sync);
    motion.removeEventListener("change", sync);
  }};
}
