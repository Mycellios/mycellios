import gsap from "gsap";

/** Reveal the roots only on extra input at the end. Never consume native scrolling. */
export function footerBounce(root: HTMLElement) {
  const sheet = root.querySelector<HTMLElement>(".home-end-pull");
  const scene = root.querySelector<HTMLElement>(".home-undergrowth");
  if (!sheet || !scene) return;
  const micos = scene.querySelectorAll(".mico-avatar");
  const sparks = scene.querySelectorAll("i");
  const burst = () => {
    const reach = Math.min(scene.clientWidth * .46, scene.offsetHeight * 1.3);
    sparks.forEach((spark, i) => {
      const side = i % 2 ? -1 : 1;
      const distance = .26 + ((i * 7) % 16) / 22;
      gsap.fromTo(spark, { x: side * reach * .18, y: 0, opacity: 1, scale: .3 }, {
        x: side * reach * distance, y: -scene.offsetHeight * (.58 - .37 * distance + (i % 3) * .06),
        scale: 1, rotation: side * 100, duration: .85 + i * .027, ease: "power2.out", overwrite: true,
        onComplete: () => { gsap.to(spark, { opacity: 0, duration: .3 }); },
      });
    });
  };
  const events = new AbortController();
  const options = { passive: true, signal: events.signal };
  let lift = 0;
  let lastY: number | undefined;
  let releaseTimer = 0;
  let lastKick = 0;
  const atEnd = () => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;

  function release() {
    window.clearTimeout(releaseTimer);
    if (!lift) return;
    lift = 0;
    gsap.to(sheet, { y: 0, duration: .82, ease: "bounce.out", overwrite: true, clearProps: "transform" });
  }

  const pull = (delta: number, touch: boolean) => {
    if (delta <= 0 || !atEnd()) {
      release();
      return;
    }
    const limit = scene.offsetHeight;
    const now = performance.now();
    const full = lift >= limit;
    const starting = !lift;
    lift = Math.min(limit, lift + Math.min(delta, 180) * (touch ? 1.25 : .56));
    if (!full || now - lastKick > 380) {
      lastKick = now;
      if (starting || full) {
        burst();
        gsap.fromTo(micos, { yPercent: full ? 12 : 65, scaleY: .8 }, {
          yPercent: 0, scaleY: 1, duration: .72, stagger: { each: .07, from: "center" },
          ease: "elastic.out(1,.48)", overwrite: true,
        });
      }
      if (full) {
        gsap.to(sheet, { y: -limit * .91, duration: .16, repeat: 1, yoyo: true, ease: "sine.inOut", overwrite: true });
      } else {
        gsap.to(sheet, { y: -lift, duration: .32, ease: "power2.out", overwrite: true });
      }
    }
    window.clearTimeout(releaseTimer);
    if (!touch) releaseTimer = window.setTimeout(release, 850);
  };

  window.addEventListener("wheel", event => {
    if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1;
    pull(event.deltaY * unit, false);
  }, options);
  window.addEventListener("touchstart", event => {
    lastY = event.touches.length === 1 && atEnd() ? event.touches[0]?.clientY : undefined;
  }, options);
  window.addEventListener("touchmove", event => {
    if (lastY === undefined || event.touches.length !== 1) return;
    const y = event.touches[0]?.clientY;
    if (y === undefined) return;
    pull(lastY - y, true);
    lastY = y;
  }, options);
  window.addEventListener("touchend", release, options);
  window.addEventListener("touchcancel", release, options);
  window.addEventListener("scroll", () => { if (lift && !atEnd()) release(); }, options);
  window.addEventListener("resize", release, options);
  document.addEventListener("visibilitychange", release, options);
  return () => {
    events.abort();
    window.clearTimeout(releaseTimer);
    gsap.killTweensOf(sheet);
    gsap.killTweensOf(micos);
    gsap.killTweensOf(sparks);
    sheet.style.removeProperty("transform");
  };
}
