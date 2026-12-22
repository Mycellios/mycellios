import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import gsap from "gsap";
import { Button, Heading, Text } from "../ui/primitives";
import ModelDevices from "./ModelDevices";

const compactQuery = "(max-width: 1000px)";

function animateModel(root: HTMLElement) {
  const blades = Array.from(root.querySelectorAll<SVGElement>("[data-blade]"));
  const words = root.querySelectorAll("[data-word]");
  const timeline = gsap.timeline({ repeat: -1, paused: true });
  function send(wire: string, start: number, duration: number) {
    const pulse = root.querySelector(`[data-pulse="${wire}"]`)!;
    timeline.set(pulse, { opacity: 1, strokeDashoffset: 0 }, start)
      .to(pulse, { strokeDashoffset: -100, duration, ease: "none" }, start)
      .set(pulse, { opacity: 0 }, start + duration);
  }
  function compute(first: number, start: number, duration: number) {
    const half = blades.slice(first, first + 14);
    const stagger = duration / 14;
    timeline.to(half, { fill: "var(--brand-node)", y: -6, opacity: 1, stagger, duration: .08 }, start)
      .to(half, { fill: "var(--brand-land)", y: 0, opacity: .55, stagger, duration: .18 }, start + .09);
  }

  timeline.set(words, { opacity: 0 }).set(blades, { opacity: .28 });
  const thinking = root.querySelector("[data-thinking]")!;
  timeline.set(thinking, { opacity: 1 }, 0)
    .fromTo(thinking.children, { opacity: .25 }, { opacity: 1, duration: .4, stagger: .12, repeat: 7, yoyo: true }, 0)
    .set(thinking, { opacity: 0 }, 5.8);
  send("ask", .6, .8);
  // The question travels once. Each pass contributes another piece of text.
  words.forEach((word, i) => {
    const start = i === 0 ? 1.4 : 5.8 + (i - 1) * 1.6;
    const unit = i === 0 ? 1 : .36;
    compute(0, start, 1.2 * unit);
    send("transfer", start + 1.2 * unit, .6 * unit);
    compute(14, start + 1.8 * unit, 1.2 * unit);
    send("return", start + 3 * unit, .8 * unit);
    send("answer", start + 3.8 * unit, .6 * unit);
    timeline.to(word, { opacity: 1, duration: .2 }, start + 4.4 * unit);
  });
  timeline.to(words, { opacity: 0, duration: .4 }, "+=2.6");
  return timeline;
}

export default function SharedModel() {
  const scene = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(() => matchMedia(compactQuery).matches);
  const [paused, setPaused] = useState(false);
  const [playing, setPlaying] = useState(false);
  const timeline = useRef<gsap.core.Timeline | null>(null);

  useEffect(() => {
    if (location.hash === "#shared-model") scene.current?.parentElement?.scrollIntoView({ behavior: "instant" });
  }, []);

  useEffect(() => {
    const layout = matchMedia(compactQuery);
    const resize = () => setCompact(layout.matches);
    layout.addEventListener("change", resize);
    const element = scene.current!;
    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => {
      timeline.current = animateModel(element);
      let visible = false;
      const update = () => setPlaying(visible && !document.hidden);
      const observer = new IntersectionObserver(([entry]) => {
        visible = !!entry?.isIntersecting;
        update();
      });
      observer.observe(element);
      document.addEventListener("visibilitychange", update);
      return () => {
        observer.disconnect();
        document.removeEventListener("visibilitychange", update);
        timeline.current = null;
        setPlaying(false);
      };
    });
    return () => {
      media.revert();
      layout.removeEventListener("change", resize);
    };
  }, [compact]);

  useEffect(() => {
    timeline.current?.paused(paused || !playing);
  }, [paused, playing, compact]);

  return <section id="shared-model" className="home-shell engine-section model-demo" aria-labelledby="model-demo-title">
    <Heading as="h2" id="model-demo-title">One model. Two computers.</Heading>
    <Text>Ask a question on your phone. A laptop runs the first half of the model and passes its results to a PC. They repeat this until you have an answer.</Text>
    <div ref={scene} className="model-scene" role="img" aria-label="Why do leaves change color? A laptop GPU runs layers 0–13, then the PC’s CPU runs layers 14–27. The phone receives the reply: As chlorophyll fades, other colors appear.">
      <ModelDevices compact={compact} />
    </div>
    <div className="model-caption">
      <Text as="small">Experimental example. No requests are sent.</Text>
      <Button variant="ghost" aria-label={paused ? "Play model animation" : "Pause model animation"}
        onClick={() => setPaused(value => !value)}>
        {paused ? <Play size={16}/> : <Pause size={16}/>}
      </Button>
    </div>
  </section>;
}
