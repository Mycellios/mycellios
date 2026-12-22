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
  if (!root.classList.contains("is-engine")) {
    const seen = new WeakSet<Element>();
    media.add("(prefers-reduced-motion: no-preference)", () => revealChapters(root, seen));
  }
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

// Each entry is a stage. Use stable containers so lazy scene replacements
// inherit the current animation and interactive children keep their transforms.
const chapters = {
  ".home-product": [".home-product-head", ".home-product-video"],
  ".home-launch": [".home-kicker, h2", ".launch-desk", ".launch-roles, [aria-live]"],
  ".home-day": ["h2", ".day-scene", ".day-track, [aria-live]"],
  ".home-choice": ["h2", ".choice-thread", ".choice-layout, [aria-live]"],
  ".home-live": [".home-live-copy", ".home-live-art"],
  ".home-band": [".home-kicker, h2, .home-band-copy > p", ".home-band-visual", ".home-band-actions, .home-band-steps"],
  ".contribution-entry": [".contribution-entry-copy", ".contribution-entry-setup"],
  ".home-faq": [".home-section-head", ".home-faq-list"],
  ".home-cta": [".home-giant", ".home-cta-art, .home-cta-copy > h2, .home-cta-copy > p", ".agent-product-actions"],
};

function revealChapters(root: HTMLElement, seen: WeakSet<Element>) {
  const mobile = window.matchMedia("(max-width: 760px)");
  const active = new Map<Element, gsap.core.Timeline>();
  function finish(section: Element) {
    const timeline = active.get(section);
    active.delete(section);
    timeline?.scrollTrigger?.kill();
    timeline?.revert();
    seen.add(section);
  }
  function protectTargets() {
    for (const section of active.keys()) {
      if (section.matches(":focus-within, :target") || section.querySelector(":target")) finish(section);
    }
  }
  function register(section: Element, stages: string[]) {
    if (seen.has(section) || active.has(section)) return;
    if (section.getBoundingClientRect().top < window.innerHeight ||
        section.matches(":focus-within, :target") || section.querySelector(":target")) {
      seen.add(section);
      return;
    }
    const small = mobile.matches;
    const timeline = gsap.timeline({
      scrollTrigger: { trigger: section, start: small ? "top 92%" : "top 85%", once: true },
      onStart: () => { seen.add(section); },
      onComplete: () => { active.delete(section); },
    });
    active.set(section, timeline);
    stages.forEach((selector, index) => {
      timeline.from(section.querySelectorAll(selector), {
        opacity: 0, y: small ? 18 : 32, duration: small ? .5 : .7, ease: "power3.out",
        clearProps: "opacity,transform",
      }, index * (small ? .06 : .1));
    });
  }
  for (const [selector, stages] of Object.entries(chapters)) {
    const section = root.querySelector(selector);
    if (section) register(section, stages);
  }
  // Only stats can insert a new top-level chapter after the first render.
  const observer = new MutationObserver(() => {
    const stats = root.querySelector(".home-live");
    if (stats) register(stats, chapters[".home-live"]);
    ScrollTrigger.refresh();
  });
  observer.observe(root, { childList: true });
  root.addEventListener("focusin", protectTargets);
  window.addEventListener("hashchange", protectTargets);
  return () => {
    observer.disconnect();
    root.removeEventListener("focusin", protectTargets);
    window.removeEventListener("hashchange", protectTargets);
    for (const timeline of active.values()) {
      timeline.scrollTrigger?.kill();
      timeline.revert();
    }
    active.clear();
  };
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
    if (day) scene.style.setProperty("--journey", String(progress));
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
    if (day) scene.style.removeProperty("--journey");
  };
}
