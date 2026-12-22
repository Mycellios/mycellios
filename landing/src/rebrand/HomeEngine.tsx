import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Pause, Play, RotateCcw } from "lucide-react";
import { Button, Heading, Input, Text } from "../ui/primitives";
import SharedModel from "./SharedModel";

const steps = [
  { label: "Ask", title: "You ask on your phone", detail: "Send a sample question and follow it through the network. Try asking about breakfast, lunch or dinner." },
  { label: "Share", title: "The computers share the work", detail: "The network finds computers near and far. Each selected computer runs part of the model and passes the result along." },
  { label: "Reply", title: "You get one reply", detail: "The network sends the answer back to your phone, word by word." },
];
const answers = [
  ["Plan dinner for six.", "Tomato bruschetta, mushroom risotto and lemon sorbet."],
  ["Suggest a picnic lunch.", "Fresh baguettes, hummus, cucumber salad and peaches."],
  ["What’s a quick breakfast?", "Greek yogurt with berries, oats and honey."],
] as const;
// Seconds, shared by playback, scroll scrubbing and the three chapter buttons.
const stops = [0, 6, 28.4, 32] as const;
function sceneProgress(seconds: number) {
  if (seconds < 6) return seconds / 20;
  if (seconds < 21) return .30 + (seconds - 6) * .03 / 15;
  if (seconds < 28.4) return .33 + (seconds - 21) * .49 / 7.4;
  return .82 + (seconds - 28.4) / 20;
}

export function HomeEngine() {
  const root = useRef<HTMLElement>(null);
  const art = useRef<HTMLDivElement>(null);

  const [guide, setGuide] = useState<{ top: number; travel: number }>();
  const [mode, setMode] = useState<"auto" | "play" | "pause">("auto");
  const [seconds, setSeconds] = useState(0);
  const progress = sceneProgress(seconds);
  const [example, setExample] = useState(0);
  const [prompt, setPrompt] = useState<string>(answers[0][0]);
  const [hint, setHint] = useState(false);
  const reply = answers[example]![1];
  function send() {
    const match = [/dinner|supper|cena/i, /picnic|lunch|almuerzo|comida/i, /breakfast|desayuno/i].findIndex(pattern => pattern.test(prompt));
    if (match < 0) { setHint(true); return; }
    setExample(match);
    if (reduced) choose(1);
    else { setSeconds(3.8); play(); }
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
    setSeconds([0, 9, stops[3]][index]!);
  }
  function play() {
    if (seconds >= stops[3]) setSeconds(0);
    setMode("play");
  }
  const node = reduced && stage === 1 ? "Connected computers"
    : seconds >= 10 && seconds < 18 ? "Across the globe"
    : seconds >= 6 && seconds < 21 ? "Connected rooftops"
    : progress < .25 || progress >= .87 ? "Your phone"
    : progress < .39 ? "Finding connected computers"
    : progress < .58 ? "Node 01 · Laptop"
    : progress < .68 ? "Sharing the work"
    : progress < .81 ? "Node 02 · Desktop" : "Returning your answer";
  const words = Math.floor(Math.max(0, (progress - .86) / .135) * reply.split(" ").length);
  return <div id="shared-model" className="engine-walk-track" data-guided={!!guide}
    style={guide && { "--walk-top": guide.top + "px", "--walk-travel": guide.travel + "px" } as React.CSSProperties}>
    <section className="home-shell home-engine" ref={root} id="engine" aria-labelledby="engine-heading">
    <div className="engine-head">
      <Heading as="h2" id="engine-heading">One AI.<br/>Many computers.</Heading>
      <div id="engine-explanation" aria-live={mode === "pause" || reduced ? "polite" : "off"}>
        <Heading as="h3">{steps[stage]!.title}</Heading>
        <Text>{steps[stage]!.detail}</Text>
      </div>
    </div>
    <div className="engine-art" ref={art}>
      <SharedModel progress={progress} flightTime={seconds - stops[1]} visible={visible} reduced={reduced}/>
      <div className="journey-location" data-stage={stage}>{node}</div>
      {stage === 0 && progress < .22 && <div className="journey-message">
        {hint && <span role="status" className="journey-hint">Try dinner, lunch or breakfast.</span>}
        <Input className="journey-input" aria-label="Sample question" value={prompt} maxLength={120}
          onChange={event => { setPrompt(event.target.value); setHint(false); }}
          onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) send(); }}/>
        <Button variant="ghost" className="journey-example" aria-label="Next example" onClick={() => {
          const next = (example + 1) % answers.length;
          setExample(next);
          setPrompt(answers[next]![0]);
          setHint(false);
        }}><RotateCcw size={16}/></Button>
        <Button className="journey-send" aria-label="Send sample question" onClick={send}><ArrowUp size={20}/></Button>
      </div>}
      {stage === 2 && <div className="journey-message journey-answer" aria-label={reply}>
        {reply.split(" ").map((word, i) => <span key={i} data-word="" style={{opacity: i < words ? 1 : 0}}>{word} </span>)}
      </div>}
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
      <Text as="small">Interactive demo · Sample answers only. Nothing is sent.</Text>
    </div>
  </section></div>;
}
