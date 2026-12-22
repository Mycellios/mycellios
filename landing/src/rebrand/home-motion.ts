import { footerBounce } from "./footer-bounce";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

gsap.registerPlugin(ScrollTrigger);

/**
 * Optional scroll choreography for the home page. Every element is fully visible
 * without it; this module only hides content it is about to reveal, and it does
 * nothing when the visitor prefers reduced motion.
 */
export function animateHome(root: HTMLElement): () => void {
  const media = gsap.matchMedia();
  media.add("(prefers-reduced-motion: no-preference)", () => {

    const reveals = gsap.utils.toArray<HTMLElement>("[data-reveal]", root);
    if (reveals.length) gsap.set(reveals, { autoAlpha: 0, y: 28 });
    ScrollTrigger.batch(reveals, {
      start: "top 88%",
      once: true,
      onEnter: batch => gsap.to(batch, { autoAlpha: 1, y: 0, duration: .8, ease: "power3.out", stagger: .08, overwrite: true }),
    });

    const desk = root.querySelector<HTMLElement>(".launch-desk");
    if (desk) {
      const entrance = gsap.timeline({ scrollTrigger: { trigger: desk, start: "top 85%", once: true } });
      entrance.from(desk.querySelectorAll(".trail-notes"), { y: 68, rotation: -6, duration: .8, ease: "power3.out" })
        .from(desk.querySelectorAll(".launch-letter"), { y: 36, rotation: 4, duration: .7, ease: "power3.out" }, .12);
    }

    for (const band of gsap.utils.toArray<HTMLElement>("[data-home-band]", root)) {
      gsap.fromTo(band, { clipPath: "inset(4% 3% 0% 3% round 40px)" }, {
        clipPath: "inset(0% 0% 0% 0% round 32px)", ease: "none",
        scrollTrigger: { trigger: band, start: "top 95%", end: "top 30%", scrub: .5 },
      });
    }

    const giant = root.querySelector<HTMLElement>("[data-home-giant]");
    if (giant) {
      gsap.fromTo(giant, { backgroundPosition: "0% 30%", scale: .9 }, {
        backgroundPosition: "100% 70%", scale: 1, ease: "none",
        scrollTrigger: { trigger: giant, start: "top bottom", end: "bottom top", scrub: .6 },
      });
    }
  });

  media.add("(prefers-reduced-motion: no-preference)", () => footerBounce(root));
  media.add("(prefers-reduced-motion: no-preference)", () => {
    const cleanups = Array.from(root.querySelectorAll<HTMLElement>(".home-day, .home-choice"), followScene);
    return () => cleanups.forEach(cleanup => cleanup());
  });
  // Pointer-only polish: magnetic calls to action.
  media.add("(prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine)", () => {
    const cleanups: Array<() => void> = [];
    for (const target of gsap.utils.toArray<HTMLElement>(".home .agent-product-actions > *, .home-band-actions > .ui-link[data-variant]", root)) {
      const x = gsap.quickTo(target, "x", { duration: .4, ease: "power3.out" });
      const y = gsap.quickTo(target, "y", { duration: .4, ease: "power3.out" });
      const move = (event: PointerEvent) => {
        const rect = target.getBoundingClientRect();
        x((event.clientX - rect.left - rect.width / 2) * .18);
        y((event.clientY - rect.top - rect.height / 2) * .3);
      };
      const leave = () => { x(0); y(0); };
      target.addEventListener("pointermove", move);
      target.addEventListener("pointerleave", leave);
      cleanups.push(() => { target.removeEventListener("pointermove", move); target.removeEventListener("pointerleave", leave); });
    }
    return () => cleanups.forEach(cleanup => cleanup());
  });
  // Lazy images and the demo change heights after the first layout.
  const refresh = window.setTimeout(() => ScrollTrigger.refresh(), 1200);
  return () => { window.clearTimeout(refresh); media.revert(); };
}

/** Bind to the mounted Engine view, which can load after the home animations. */
export function assembleEngine(root: HTMLElement) {
  const media = gsap.matchMedia();
  media.add({
    desktop: "(min-width: 901px)",
    motion: "(prefers-reduced-motion: no-preference)",
  }, context => {
    if (!context.conditions?.motion) return;
    const wide = context.conditions.desktop;
    const enter = (selector: string, sides: number[], rise = 0) => {
      gsap.utils.toArray<HTMLElement | SVGSVGElement>(selector, root).forEach((item, index) => {
        const offset = wide ? index * 2 : 0;
        gsap.from(item, {
          x: (sides[index] ?? 0) * (wide ? 75 : 26),
          y: wide ? rise : rise / 2, scale: .93, opacity: .7, ease: "sine.inOut",
          scrollTrigger: {
            trigger: item, start: `top ${94 - offset}%`, end: `center ${52 - offset}%`,
            scrub: .4, invalidateOnRefresh: true,
          },
        });
      });
    };

    // Keep copy and interactive controls in place, including those inside scenes.
    enter(".engine-signal, .engine-orbit", [-1, 0, 1]);
    enter(".engine-print", [-1, 1], 22);
    enter(".engine-connection > svg", [-1, 1], 20);
    enter(".engine-model-index img", [0, 0, 0, 0], 12);
  });
  return () => media.revert();
}

function followScene(scene: HTMLElement) {
  const day = scene.classList.contains("home-day");
  let visible = false;
  let frame = 0;
  let stage = -1;

  function update() {
    frame = 0;
    if (!visible || document.hidden || scene.dataset.manual) return;
    const rect = scene.getBoundingClientRect();
    const center = (rect.top + rect.height / 2) / window.innerHeight;
    const progress = Math.max(0, Math.min(1, 1.5 - 2 * center));
    if (day) {
      scene.style.setProperty("--journey", String(progress));
      scene.style.setProperty("--altitude", (24 * (progress - .5) ** 2) + "%");
      scene.style.setProperty("--step", (-4 * Math.abs(Math.sin(progress * Math.PI * 12))) + "px");
    }
    // Keep the current stop through small reversals at a boundary.
    const first = 1 / 3 + (stage < 0 ? 0 : stage === 0 ? .02 : -.02);
    const last = 2 / 3 + (stage < 0 ? 0 : stage === 2 ? -.02 : .02);
    const next = progress < first ? 0 : progress < last ? 1 : 2;
    if (stage !== next) {
      stage = next;
      scene.dispatchEvent(new CustomEvent("home-stage", { detail: stage }));
    }
  }

  function schedule() {
    if (visible && !document.hidden && !scene.dataset.manual && !frame) frame = requestAnimationFrame(update);
  }
  function visibility() {
    scene.toggleAttribute("data-moving", visible && !document.hidden);
    schedule();
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      visible = entry.isIntersecting;
      if (!visible) {
        delete scene.dataset.manual;
        stage = -1;
      }
    }
    visibility();
  });
  observer.observe(scene);
  window.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule);
  document.addEventListener("visibilitychange", visibility);
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    window.removeEventListener("scroll", schedule);
    window.removeEventListener("resize", schedule);
    document.removeEventListener("visibilitychange", visibility);
    scene.removeAttribute("data-moving");
    for (const key of ["--journey", "--altitude", "--step"]) scene.style.removeProperty(key);
  };
}
