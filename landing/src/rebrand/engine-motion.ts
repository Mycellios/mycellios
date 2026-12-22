import gsap from "gsap";

// Scroll gives each step the same distance. Playback gives the reply more time.
const stops = [0, 4, 9, 16] as const;

export function prepareEngine(scene: HTMLElement, onStage: (index: number) => void) {
  const stacks = scene.querySelectorAll<SVGGElement>("[data-stack]");
  const words = scene.querySelectorAll("[data-word]");
  const thinking = scene.querySelector("[data-thinking]")!;
  // Keep the same mesh on screen throughout. Convert the flight path from
  // scene coordinates into the local coordinates of each device's screen.
  const destinations = [
    { x: 250, y: 675, scale: .58, startY: 610 },
    { x: 715, y: 690, scale: .46, startY: 866 },
  ];
  function positionStacks(time: number) {
    stacks.forEach((stack, index) => {
      const { x, y, scale, startY } = destinations[index]!;
      const fraction = (time - stops[1] - index * .15) / 2.85;
      const p = .5 - .5 * Math.cos(Math.PI * Math.max(0, Math.min(1, fraction)));
      const dx = (500 - x) * (1 - p);
      const dy = (startY - y) * (1 - p) - Math.sin(p * Math.PI) * (index ? -46 : 38);
      const size = (.96 + (scale - .96) * p) / scale;
      stack.setAttribute("transform", `translate(${dx / scale} ${dy / scale}) scale(${size})`);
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

  const devices = scene.querySelectorAll("[data-device]");
  const cables = scene.querySelectorAll("[data-cables]");
  const peers = scene.querySelectorAll("[data-peers]");
  gsap.set([devices, cables, words], { opacity: 0 });
  gsap.set(peers, { opacity: .4 });
  gsap.set(thinking, { opacity: 1 });
  clock.fromTo(scene.querySelectorAll("[data-stack] circle"), { opacity: .35 },
    { opacity: 1, duration: .6, stagger: { amount: 3.2 } }, 0);
  clock.to(devices, { opacity: 1, duration: 1.4, stagger: .12 }, 5.25)
    .to(peers, { opacity: 1, duration: 1.2 }, 6.1)
    .to(cables, { opacity: 1, duration: .8 }, 6.85)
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
    destroy() { clock.kill(); },
  };
}
