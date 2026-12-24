import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button, Heading, Text } from "../ui/primitives";
import { stops } from "./engine-route";
const EngineStage = lazy(() => import("./EngineStage"));

const steps = [
  { label: "Ask", title: "You ask on your phone", detail: "Your phone sends a question. The model is too big for one device, so three devices each hold part of it." },
  { label: "Share", title: "The computers share the work", detail: "Follow the gold pulse. Each device runs its layers and sends the result to the next device." },
  { label: "Reply", title: "You get one reply", detail: "After 36 layers, the model predicts one piece of text. All three devices repeat this until the reply is complete." },
];
const answers = [
  ["Plan dinner for six.", "Tomato bruschetta, mushroom risotto and lemon sorbet."],
  ["Suggest a picnic lunch.", "Fresh baguettes, hummus, cucumber salad and peaches."],
  ["A quick breakfast?", "Greek yogurt with berries, oats and honey."],
] as const;
export function HomeEngine() {
  const track = useRef<HTMLDivElement>(null);
  const art = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const wrapper = track.current!;
    const section = wrapper.querySelector<HTMLElement>("#engine")!;
    // The grid grows past its viewport minimum when text or controls need more room.
    const measure = () => {
      const available = parseFloat(getComputedStyle(section).minHeight);
      wrapper.toggleAttribute("data-fits", section.offsetHeight <= Math.round(available));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(section);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const [running, setRunning] = useState(true);
  const [seconds, setSeconds] = useState(0);
  const [example, setExample] = useState(0);
  const [prompt, reply] = answers[example]!;
  function send() {
    if (reduced) choose(1);
    else { setSeconds(stops[1]); play(); }
  }
  const stage = seconds < stops[1] ? 0 : seconds < stops[2] ? 1 : 2;
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    let inView = false;
    const update = () => {
      setReduced(media.matches);
      setVisible(inView && !document.hidden);
    };
    const observer = new IntersectionObserver(([entry]) => {
      inView = (entry?.intersectionRatio ?? 0) >= .45;
      update();
    }, { threshold: .45 });
    observer.observe(art.current!);
    update();
    document.addEventListener("visibilitychange", update);
    media.addEventListener("change", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
      media.removeEventListener("change", update);
    };
  }, []);
  useEffect(() => {
    if (!running || !visible || reduced) return;
    let frame = 0, previous = performance.now();
    const tick = (now: number) => {
      const elapsed = Math.max(0, now - previous);
      previous = now;
      // Play the shared 30-second timeline in 15s, then hold the reply for 2s.
      setSeconds(p => p >= stops[3] + 4 ? 0 : p + 2 * elapsed / 1000);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [running, visible, reduced]);

  function choose(index: number) {
    setRunning(false);
    setSeconds([0, 8, stops[3]][index]!);
  }
  function play() {
    if (seconds >= stops[3]) setSeconds(0);
    setRunning(true);
  }
  return <div ref={track} id="shared-model" className="engine-walk-track">
    <section className="home-shell home-engine" id="engine" aria-labelledby="engine-heading">
    <div className="engine-head">
      <Heading as="h2" id="engine-heading">One model. <br/>Three devices.</Heading>
      <div id="engine-explanation" aria-live={!running || reduced ? "polite" : "off"}>
        <Heading as="h3">{steps[stage]!.title}</Heading>
        <Text>{steps[stage]!.detail}</Text>
      </div>
    </div>
    <div className="engine-art" ref={art}>
      <Suspense fallback={null}>
        <EngineStage {...{ seconds, visible, prompt, reply, stage }} onSend={send}
          onNext={() => { setSeconds(0); setExample((example + 1) % answers.length); }}
          onSeek={time => { setRunning(false); setSeconds(time); }}/>
      </Suspense>
      <div className="journey-progress" style={{transform: `scaleX(${Math.min(1, seconds / stops[3])})`}}/>
    </div>
    <div className="engine-story">
      <div className="engine-controls">
        <div className="engine-options" role="group" aria-label="Engine walkthrough">
          {steps.map((step, index) => <Button variant="ghost" key={step.label} aria-controls="engine-explanation" aria-pressed={index === stage} onClick={() => choose(index)}>
            <span>{index + 1}</span>{step.label}
          </Button>)}
        </div>
        {!reduced && <Button variant="ghost" className="engine-play" title={running ? "Pause" : seconds >= stops[3] ? "Replay" : "Play"} aria-label={running ? "Pause Engine walkthrough" : "Play Engine walkthrough"} onClick={() => {
          if (running) setRunning(false); else play();
        }}>
          {running ? <Pause size={16} /> : <Play size={16} />}
        </Button>}
      </div>
      <Text as="small">Simulated split · No request is sent.</Text>
    </div>
  </section></div>;
}
