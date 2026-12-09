import type { SendMotion, SendOrigin } from "../../lib/pending-thread-sends";

export const MESSAGE_ENTRANCE_MS = 500;
const SENT_MESSAGE_FLIGHT_MS = 220;

export function animateMessageEntrance(
  row: Element | null | undefined,
  startedAt = performance.now(),
) {
  const elapsed = performance.now() - startedAt;
  if (!row?.animate || elapsed >= MESSAGE_ENTRANCE_MS || document.hidden ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  return row.animate(
    [
      { opacity: 0.25, transform: "translateY(8px)" },
      { opacity: 1, transform: "translateY(0)" },
    ],
    { duration: MESSAGE_ENTRANCE_MS, delay: -elapsed, easing: "cubic-bezier(.2,.65,.3,1)" },
  );
}

const outgoing = new Map<string, (target: HTMLElement) => void>();
const transform = ({ x, y }: SendOrigin) => `translate3d(${x}px, ${y}px, 0)`;

export function animateSentMessage(bubble: HTMLElement | null | undefined, send: SendMotion) {
  const { nonce, origin, startedAt } = send;
  if (!bubble?.animate || !origin) return;
  const running = outgoing.get(nonce);
  if (running) {
    running(bubble);
    return;
  }
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const deadline = (startedAt ?? performance.now()) + SENT_MESSAGE_FLIGHT_MS;
  if (motion.matches || document.hidden || performance.now() >= deadline) return;

  const bounds = bubble.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const style = getComputedStyle(bubble);
  // Keep the visual above the scroll area so it can start inside the composer.
  const visual = bubble.cloneNode(true) as HTMLElement;
  for (const node of [visual, ...visual.querySelectorAll("[id], [data-testid]")]) {
    node.removeAttribute("id");
    node.removeAttribute("data-testid");
  }
  visual.setAttribute("data-chat-flight", "");
  visual.setAttribute("aria-hidden", "true");
  visual.inert = true;
  // The copy leaves the transcript, so carry over the styles that depend on it.
  Object.assign(visual.style, {
    boxSizing: "border-box",
    width: `${bounds.width}px`,
    backgroundColor: style.backgroundColor,
    color: style.color,
    padding: `${style.paddingTop} ${style.paddingRight} ${style.paddingBottom} ${style.paddingLeft}`,
    borderTopLeftRadius: style.borderTopLeftRadius,
    borderTopRightRadius: style.borderTopRightRadius,
    borderBottomLeftRadius: style.borderBottomLeftRadius,
    borderBottomRightRadius: style.borderBottomRightRadius,
    fontFamily: style.fontFamily,
    fontSize: style.fontSize,
    fontWeight: style.fontWeight,
    lineHeight: style.lineHeight,
  });
  const initial = {
    x: origin.x - (parseFloat(style.paddingLeft) || 0),
    y: origin.y - (parseFloat(style.paddingTop) || 0),
  };
  let frame: number | undefined;
  let animation: Animation | undefined;
  let destination: SendOrigin | undefined;
  let legStart = initial;
  let target = bubble;
  let viewport: Element | null = null;
  const schedule = () => {
    if (frame === undefined) frame = requestAnimationFrame(update);
  };
  const resize = new ResizeObserver(schedule);
  const attach = (next: HTMLElement) => {
    resize.disconnect();
    viewport?.removeEventListener("scroll", schedule);
    target.removeAttribute("data-chat-flight-target");
    target = next;
    target.setAttribute("data-chat-flight-target", "");
    viewport = target.closest('[data-testid="transcript"], [data-testid="pending-conversation"]');
    const stack = target.closest(".rk-transcript-stack");
    resize.observe(target);
    if (stack) resize.observe(stack);
    if (viewport) {
      resize.observe(viewport);
      viewport.addEventListener("scroll", schedule, { passive: true });
    }
    schedule();
  };
  const finish = () => {
    if (outgoing.get(nonce) !== attach) return;
    outgoing.delete(nonce);
    if (frame !== undefined) cancelAnimationFrame(frame);
    animation?.cancel();
    resize.disconnect();
    viewport?.removeEventListener("scroll", schedule);
    window.visualViewport?.removeEventListener("resize", schedule);
    document.removeEventListener("visibilitychange", onPreferenceChange);
    motion.removeEventListener("change", onPreferenceChange);
    target.removeAttribute("data-chat-flight-target");
    visual.remove();
  };
  const onPreferenceChange = () => {
    if (motion.matches || document.hidden) finish();
  };
  function update() {
    frame = undefined;
    const now = performance.now();
    if (!target.isConnected || motion.matches || document.hidden || now >= deadline) {
      finish();
      return;
    }
    const rect = target.getBoundingClientRect();
    const clip = viewport?.getBoundingClientRect();
    if (clip && (rect.bottom <= clip.top || rect.top >= clip.bottom)) {
      finish();
      return;
    }
    if (destination && Math.hypot(destination.x - rect.left, destination.y - rect.top) <= 1) return;

    const correction = destination !== undefined;
    if (destination && animation) {
      // Sample the compositor's progress without forcing layout on the overlay.
      const progress = animation.effect?.getComputedTiming().progress ?? 0;
      legStart = {
        x: legStart.x + (destination.x - legStart.x) * progress,
        y: legStart.y + (destination.y - legStart.y) * progress,
      };
    }
    destination = { x: rect.left, y: rect.top };
    const start = transform(legStart);
    visual.style.transform = start;
    animation?.cancel();
    const active = visual.animate(
      [{ transform: start }, { transform: transform(destination) }],
      { duration: deadline - now, easing: correction ? "linear" : "cubic-bezier(.2,.36,.4,1)", fill: "forwards" },
    );
    animation = active;
    active.onfinish = () => {
      if (animation === active) finish();
    };
  }

  visual.style.transform = transform(initial);
  document.body.append(visual);
  outgoing.set(nonce, attach);
  attach(bubble);
  window.visualViewport?.addEventListener("resize", schedule);
  document.addEventListener("visibilitychange", onPreferenceChange);
  motion.addEventListener("change", onPreferenceChange);
}
