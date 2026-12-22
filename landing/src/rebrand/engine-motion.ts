import gsap from "gsap";
import { stackAnchors } from "./ModelDevices";

// Scroll gives each step the same distance. Playback gives the reply more time.
const stops = [0, 4, 9, 16] as const;

export function prepareEngine(scene: HTMLElement, onStage: (index: number) => void) {
  const stacks = scene.querySelectorAll<SVGGElement>("[data-stack]");
  const words = scene.querySelectorAll("[data-word]");
  const thinking = scene.querySelector("[data-thinking]")!;
  function positionStacks(time: number) {
    stacks.forEach((stack, index) => {
      const { x, y } = stackAnchors[index]!;
      const fraction = (time - stops[1] - index * .15) / 2.85;
      const p = .5 - .5 * Math.cos(Math.PI * Math.max(0, Math.min(1, fraction)));
      const startY = index ? 402 : 357;
      const dx = 500 + (x - 500) * p;
      const dy = startY + (y - startY) * p - Math.sin(p * Math.PI) * 38;
      const size = .54 + (.38 - .54) * p;
      stack.setAttribute("transform", `translate(${dx} ${dy}) scale(${size})`);
    });
  }
  positionStacks(0);
  let stage = -1;
  const clock = gsap.timeline({
    paused: true, repeat: -1, repeatDelay: 2,
    onUpdate() {
      const t = clock.time();
      positionStacks(t);
      const next = t < stops[1] ? 0 : t < stops[2] ? 1 : 2;
      if (stage !== next) {
        stage = next;
        onStage(stage);
      }
    },
  });

  const cables = scene.querySelectorAll("[data-cables]");
  const planes = scene.querySelectorAll("[data-plane]");
  gsap.set(words, { opacity: 0 });
  gsap.set(cables, { opacity: .28 });
  // Keep the whole network in view, including when scrubbing backwards.
  planes.forEach((plane, index) => {
    gsap.set(plane, { opacity: index === 0 ? 1 : .63 });
    for (const step of [1, 2] as const) {
      clock.to(plane, { opacity: index === step ? 1 : .63, duration: .9, ease: "sine.inOut" }, stops[step] - .45);
    }
  });
  gsap.set(thinking, { opacity: 1 });
  clock.to(cables, { opacity: 1, duration: 1.2 }, 3.6)
    .fromTo(thinking.children, { opacity: .25 }, { opacity: 1, duration: .42, stagger: .12, repeat: 14, yoyo: true }, 0)
    .set(thinking, { opacity: 0 }, 10);

  function send(name: string, start: number, duration: number) {
    const pulse = scene.querySelector(`[data-pulse="${name}"]`)!;
    clock.set(pulse, { opacity: 1, strokeDashoffset: 0 }, start)
      .to(pulse, { strokeDashoffset: -100, duration, ease: "none" }, start)
      .set(pulse, { opacity: 0 }, start + duration);
  }
  send("ask", 7.8, 1.15);
  // A single request, then repeated passes between the nodes. Words are
  // illustrative chunks of the reply, not a model's token boundaries.
  const blades = Array.from(stacks, stack => stack.querySelectorAll("[data-blade]"));
  words.forEach((word, i) => {
    const start = stops[2] + i * 1.1;
    blades.forEach((group, side) => {
      clock.to(group, { opacity: .38, stagger: .012, duration: .09, repeat: 1, yoyo: true }, start + side * .42);
    });
    send("transfer", start + .17, .25);
    send("return", start + .56, .2);
    send("answer", start + .76, .28);
    clock.to(word, { opacity: 1, duration: .14 }, start + 1.04);
  });
  clock.to(scene, { duration: stops[3] - clock.duration() });

  return {
    seek(position: number) {
      const i = Math.min(2, Math.floor(position));
      const start = stops[i]!;
      clock.time(start + (stops[i + 1]! - start) * (position - i), false);
    },
    show(index: number) {
      clock.pause().time([0, 7.7, stops[3]][index]!, false);
    },
    play() {
      if (clock.time() >= stops[3]) clock.restart();
      else clock.play();
    },
    pause() { clock.pause(); },
    destroy() {
      clock.kill();
      positionStacks(stops[3]);
    },
  };
}
