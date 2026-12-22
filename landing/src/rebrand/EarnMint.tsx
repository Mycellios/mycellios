import { useEffect, useId, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button } from "../ui/primitives";
import { MicoAvatar } from "./AgentHeroDemo";

const moss = "var(--brand-night)", stone = "var(--brand-stone)", paper = "var(--brand-ivory)", coral = "#ff7156";

// Batch the halftone dots into staggered paths so a frame moves groups, not individual dots.
function halftone(chat: boolean) {
  const paths = Array<string>(12).fill("");
  for (let y = 0; y <= 180; y += 10) {
    for (let x = 0; x <= (chat ? 250 : 210); x += 10) {
      const inside = chat
        ? (Math.hypot(Math.max(0, Math.abs(x - 125) - 55), y - 72) <= 73 &&
          ![75, 125, 175].some(cx => Math.hypot(x - cx, y - 72) < 18)) ||
          (y >= 130 && x >= 45 && x + y <= 230)
        : Math.hypot(Math.max(0, Math.abs(x - 105) - 80), Math.max(0, Math.abs(y - 80) - 55)) <= 26 &&
          (x <= 10 || x >= 200 || y <= 10 || y >= Math.min(60 + Math.abs(x - 65), 85 + Math.abs(x - 150)));
      if (inside) paths[(x / 10 * 7 + y / 10 * 5) % paths.length] += `M${x + (chat ? 120 : 760)} ${y + 110}h.1`;
    }
  }
  return paths;
}
const chatDots = halftone(true), imageDots = halftone(false);
const spores = Array.from({ length: 48 }, (_, i) => {
  const angle = i * Math.PI / 24;
  const radius = 325 + (i * 31) % 75;
  return <circle key={i} cx={560 + Math.cos(angle) * radius} cy={360 + Math.sin(angle) * radius} r={3 + i % 6} />;
});

function progress(t: number, start: number, end: number) {
  const x = Math.max(0, Math.min(1, (t - start) / (end - start)));
  return x * x * (3 - 2 * x);
}

function createPainter(root: HTMLDivElement) {
  const part = (name: string) => root.querySelector<SVGGElement>(`[data-part="${name}"]`)!;
  const coin = part("coin"), play = part("play"), stamp = part("stamp"), burst = part("burst");
  const labels = part("labels"), pulses = part("pulses");
  const mask = part("mask");
  const avatar = root.querySelector<HTMLElement>(".mico-avatar")!;
  const dots = Array.from(root.querySelectorAll<SVGPathElement>("[data-dots]"));
  const tasks = Array.from(pulses.querySelectorAll("circle"));
  const scale = (node: SVGGElement, x: number, y: number, size: number) =>
    node.setAttribute("transform", `translate(${x} ${y}) scale(${size}) translate(${-x} ${-y})`);

  let lastDots = -1;
  return (t: number) => {
    const poster = 1 - progress(t, 1, 2);
    const rise = progress(t, 2.8, 3.8);
    const breathe = Math.sin((t - 9.2) * Math.PI / 2.8) ** 2 * progress(t, 9.2, 9.6);
    const height = poster + rise + .09 * Math.sin(Math.PI * rise);
    avatar.style.transform = `translateY(${(1 - height) * 88 - breathe * 1.5}%) scale(${.7 + .3 * height})`;
    scale(play, 560, 540, (1 - poster - progress(t, 2.65, 2.95)) *
      (1 - .2 * Math.sin(Math.PI * progress(t, 2.2, 2.75))));
    const verify = progress(t, 5.8, 6.4);
    scale(stamp, 803, 342, poster + verify + .22 * Math.sin(Math.PI * verify));
    const reward = progress(t, 6.4, 7.4);
    const radius = poster + reward + .12 * Math.sin(Math.PI * reward);
    scale(coin, 560, 360, radius);
    scale(mask, 560, 360, radius);
    const scatter = progress(t, 6.7, 7.7);
    scale(burst, 560, 360, scatter);
    burst.style.opacity = String(Math.sin(Math.PI * scatter));
    pulses.style.opacity = String(progress(t, 3.8, 4) - progress(t, 5.6, 5.8));
    if (t >= 3.8 && t <= 5.8) tasks.forEach((node, i) => {
      const u = ((t - 3.8) * .85 + Math.floor(i / 2) / 3) % 1;
      node.setAttribute("cx", String(560 + (i % 2 ? 1 : -1) * (275 - 180 * u * u)));
      node.setAttribute("cy", String(480 + 300 * u - 130 * u * u));
    });
    labels.style.opacity = String(1 - progress(t, 1, 1.35) + progress(t, 8.6, 9.2));
    // Only rebuild the particle transforms while retracting or resolving.
    const dotTime = t < 1 || t >= 9.2 ? 0 : t > 2.01 && t < 7.4 ? 3 : t;
    if (dotTime === lastDots) return;
    lastDots = dotTime;
    dots.forEach((path, i) => {
      const delay = (i % 12) * .055;
      const p = 1 - progress(t, 1 + delay / 2, 1.7 + delay / 2) + progress(t, 7.4 + delay, 8.59 + delay);
      const direction = i < 12 ? -1 : 1;
      path.setAttribute("transform", `translate(560 360) rotate(${direction * (1 - p) * (90 + delay * 140)}) scale(${p}) translate(-560 -360)`);
    });
  };
}

export function EarnMint() {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const elapsed = useRef(0);
  const [motion, setMotion] = useState(false);
  const [visible, setVisible] = useState(false);
  const [paused, setPaused] = useState(false);
  const state = !motion ? "static" : paused || !visible ? "paused" : "running";

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let inView = false;
    const updateMotion = () => setMotion(!preference.matches);
    const updateVisibility = () => setVisible(inView && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      inView = !!entry?.isIntersecting;
      updateVisibility();
    });
    observer.observe(root.current!);
    updateMotion();
    preference.addEventListener("change", updateMotion);
    document.addEventListener("visibilitychange", updateVisibility);
    return () => {
      observer.disconnect();
      preference.removeEventListener("change", updateMotion);
      document.removeEventListener("visibilitychange", updateVisibility);
    };
  }, []);

  useEffect(() => {
    if (state === "paused") return;
    const paint = createPainter(root.current!);
    if (state === "static") {
      elapsed.current = 0;
      paint(0);
      return;
    }
    let last: number | undefined, frame: number;
    function tick(now: number) {
      elapsed.current = (elapsed.current + (now - (last ?? now)) / 1000) % 12;
      last = now;
      paint(elapsed.current);
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [state]);

  const Icon = paused ? Play : Pause;
  return <div className="earn-mint" ref={root} data-state={state} role="group" aria-label="Earning Credits example">
    <ol>
      <li>You press Play to share spare power.</li>
      <li>Your computer completes an AI task and the network verifies it.</li>
      <li>You earn Credits to spend on chats and images.</li>
    </ol>
    <div className="earn-art" aria-hidden="true">
      <svg viewBox="0 0 1000 820" fill={paper}>
        <defs>
          <clipPath id={id + "-sun"} data-part="mask"><circle cx="560" cy="360" r="300" /></clipPath>
          <g id={id + "-dots"} stroke="currentColor" strokeWidth="8.6" strokeLinecap="round">
            {[...chatDots, ...imageDots].map((d, i) => <path key={i} data-dots="" d={d} />)}
          </g>
          <path id={id + "-spark"} d="M0-30Q3-3 27 0Q3 3 0 30Q-3 3-27 0Q-3-3 0-30" />
        </defs>
        <use href={"#" + id + "-spark"} x="152" y="382" fill={stone} />
        <use href={"#" + id + "-spark"} x="935" y="536" />
        <use href={"#" + id + "-spark"} transform="translate(198 430) scale(.5)" />
        <use href={"#" + id + "-spark"} transform="translate(910 595) scale(.5)" fill={coral} />
        <g data-part="burst" fill={stone} opacity="0">{spores}</g>
        <g data-part="coin">
          <circle cx="560" cy="360" r="300" fill={stone} />
          <circle cx="560" cy="360" r="280" fill="none" stroke={moss} strokeWidth="2" />
          <text className="earn-credit-label" x="560" y="156" fill={moss}>AI Credits</text>
        </g>
        <use href={"#" + id + "-dots"} color={stone} />
        <use href={"#" + id + "-dots"} color={moss} clipPath={`url(#${id}-sun)`} />
        <g data-part="labels">
          <text x="245" y="84">Chats</text><text x="865" y="84">Images</text>
          <circle cx="907" cy="163" r="23" fill={coral} />
        </g>
        <rect x="250" y="380" width="620" height="335" rx="32" stroke={moss} strokeWidth="3" />
        <rect x="267" y="397" width="586" height="303" rx="19" fill="#8f7bff" />
        <g fill="none" stroke={moss} strokeWidth="3">
          {[-1, 1].map(side => <g key={side} transform={`translate(560 0) scale(${side} 1)`}>
            <path d="M275 480Q275 630 95 650M245 566Q226 542 236 496M203 617Q257 618 270 591M154 639Q225 650 232 668" />
            <g fill={paper}><circle cx="275" cy="480" r="7" /><circle cx="236" cy="496" r="6" /><circle cx="270" cy="591" r="7" /><circle cx="232" cy="668" r="6" /></g>
          </g>)}
        </g>
        <g data-part="pulses" fill={coral} stroke={moss} strokeWidth="3" opacity="0">
          {Array.from({ length: 6 }, (_, i) => <circle key={i} r="13" />)}
        </g>
        <g data-part="play" transform="scale(0)">
          <circle cx="560" cy="540" r="92" fill={moss} />
          <path d="M535 497L605 540L535 583Z" fill={stone} stroke={stone} strokeWidth="12" strokeLinejoin="round" />
        </g>
      </svg>
      <div className="earn-character"><MicoAvatar /></div>
      <svg viewBox="0 0 1000 820" fill={paper}>
        <g data-part="stamp">
          <g transform="translate(803 342) rotate(-10)">
            <rect x="-111" y="-39" width="222" height="78" rx="39" stroke={moss} strokeWidth="5" />
            <circle cx="-68" r="24" fill={moss} />
            <path d="M-80 0l9 9 16-19" fill="none" stroke={paper} strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
            <text x="27" y="12" fill={moss}>Verified</text>
          </g>
        </g>
        <path d="M250 700H870L952 760Q955 780 927 780H193Q165 780 168 760Z" stroke={moss} strokeWidth="4" />
        <path d="M170 762H950" stroke={moss} strokeWidth="3" />
        <g stroke={moss} strokeWidth="7" strokeDasharray="20 5">
          <path d="M254 718h150M238 732h166M222 746h182M716 718h150M716 732h166M716 746h182" />
        </g>
        <text x="560" y="744" fill={moss}>Your computer</text>
      </svg>
    </div>
    {motion && <Button variant="secondary" size="sm" aria-label={paused ? "Resume example" : "Pause example"}
      onClick={() => setPaused(value => !value)}><Icon size={18} fill="currentColor" aria-hidden="true" /></Button>}
  </div>;
}
