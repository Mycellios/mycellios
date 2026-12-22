import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button, Heading, Text } from "../ui/primitives";
import { stops } from "./engine-route";
const EngineStage = lazy(() => import("./EngineStage"));

const steps = [
  { label: "Ask", title: "You ask on your phone", detail: "A model too large for one device can fit across three. Send a question to follow it through all three." },
  { label: "Share", title: "The computers share the work", detail: "The laptop runs the first layers. The GPU picks up where it left off. A second phone runs the last six." },
  { label: "Reply", title: "You get one reply", detail: "After 36 layers, the model predicts one piece of text. All three devices repeat this until the reply is complete." },
];
const answers = [
  ["Plan dinner for six.", "Tomato bruschetta, mushroom risotto and lemon sorbet."],
  ["Suggest a picnic lunch.", "Fresh baguettes, hummus, cucumber salad and peaches."],
  ["A quick breakfast?", "Greek yogurt with berries, oats and honey."],
] as const;
export function HomeEngine() {
  const root = useRef<HTMLElement>(null);
  const art = useRef<HTMLDivElement>(null);

  const [guide, setGuide] = useState<{ top: number; travel: number }>();
  const [mode, setMode] = useState<"auto" | "play" | "pause">("auto");
  const [seconds, setSeconds] = useState(0);
  const [example, setExample] = useState(0);
  const [prompt, reply] = answers[example]!;
  function send() {
    if (reduced) choose(1);
    else { setSeconds(stops[1]); play(); }
  }
  const stage = seconds < stops[1] ? 0 : seconds < stops[2] ? 1 : 2;
  const running = mode === "play";
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  // Reserve the track before EngineOpening resolves deep links below it.
  useLayoutEffect(() => {
    const section = root.current!;
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const measure = () => {
      const height = window.innerHeight;
      const room = height - section.offsetHeight;
      if (media.matches || room < 84) {
        setGuide(undefined);
        return;
      }
      const top = Math.round((room + 72) / 2);
      const travel = Math.round(Math.min(2260, height * 2.15));
      setGuide(old => old?.top === top && old.travel === travel ? old : { top, travel });
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(section);
    window.addEventListener("resize", measure);
    media.addEventListener("change", measure);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", measure);
      media.removeEventListener("change", measure);
    };
  }, []);
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    let inView = false;
    const update = () => {
      setReduced(media.matches);
      setVisible(inView && !document.hidden);
    };
    const observer = new IntersectionObserver(([entry]) => {
      inView = !!entry?.isIntersecting;
      update();
    });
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
    if (!guide || !visible) return;
    const track = root.current!.parentElement!;
    const { top, travel } = guide;
    const start = track.getBoundingClientRect().top;
    let last = -1;
    function follow() {
      const current = track.getBoundingClientRect().top;
      // Ignore tiny shifts after a manual selection or a pause.
      if (mode !== "auto" && Math.abs(start - current) < 12) return;
      const fraction = (top - current) / travel;
      const progress = Math.min(1, Math.max(0, fraction));
      if (last === progress) return;
      last = progress;
      // Keep the text, split model and moving light on the same clock.
      const position = progress * 3;
      const index = Math.min(2, Math.floor(position));
      const from = stops[index]!;
      setSeconds(from + (stops[index + 1]! - from) * (position - index));
      setMode("auto");
    }
    if (mode === "auto") follow();
    window.addEventListener("scroll", follow, { passive: true });
    return () => window.removeEventListener("scroll", follow);
  }, [guide, visible, mode]);

  useEffect(() => {
    if (!running || !visible || reduced) return;
    let frame = 0, previous = performance.now();
    const tick = (now: number) => {
      const elapsed = Math.max(0, now - previous);
      previous = now;
      setSeconds(p => Math.min(stops[3], p + elapsed / 1000));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [running, visible, reduced]);
  useEffect(() => {
    if (running && (seconds >= stops[3] || reduced)) setMode("pause");
  }, [seconds, reduced, running]);

  function choose(index: number) {
    setMode("pause");
    setSeconds([0, 8, stops[3]][index]!);
  }
  function play() {
    if (seconds >= stops[3]) setSeconds(0);
    setMode("play");
  }
  return <div id="shared-model" className="engine-walk-track" data-guided={!!guide}
    style={guide && { "--walk-top": guide.top + "px", "--walk-travel": guide.travel + "px" } as React.CSSProperties}>
    <section className="home-shell home-engine" ref={root} id="engine" aria-labelledby="engine-heading">
    <div className="engine-head">
      <Heading as="h2" id="engine-heading">One model. <br/>Three devices.</Heading>
      <div id="engine-explanation" aria-live={mode === "pause" || reduced ? "polite" : "off"}>
        <Heading as="h3">{steps[stage]!.title}</Heading>
        <Text>{steps[stage]!.detail}</Text>
      </div>
    </div>
    <div className="engine-art" ref={art}>
      <Suspense fallback={null}>
        <EngineStage {...{ seconds, visible, prompt, reply, stage }} onSend={send}
          onNext={() => setExample((example + 1) % answers.length)}
          onSeek={time => { setMode("pause"); setSeconds(time); }}/>
      </Suspense>
      <div className="journey-progress" style={{transform: `scaleX(${seconds / stops[3]})`}}/>
    </div>
    <div className="engine-story">
      <div className="engine-controls">
        <div className="engine-options" role="group" aria-label="Engine walkthrough">
          {steps.map((step, index) => <Button variant="ghost" key={step.label} aria-controls="engine-explanation" aria-pressed={index === stage} onClick={() => choose(index)}>
            <span>{index + 1}</span>{step.label}
          </Button>)}
        </div>
        {!reduced && <Button variant="ghost" className="engine-play" title={running ? "Pause" : seconds >= stops[3] ? "Replay" : "Play"} aria-label={running ? "Pause Engine walkthrough" : "Play Engine walkthrough"} onClick={() => {
          if (running) setMode("pause"); else play();
        }}>
          {running ? <Pause size={16} /> : <Play size={16} />}
        </Button>}
      </div>
      <Text as="small">Simulated split · No request is sent.</Text>
    </div>
  </section></div>;
}
