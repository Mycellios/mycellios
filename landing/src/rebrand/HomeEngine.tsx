import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Pause, Play, RotateCcw } from "lucide-react";
import { Button, Heading, Input, Text } from "../ui/primitives";
import { nodes, routeAt, stops } from "./engine-route";
import SharedModel from "./SharedModel";

const steps = [
  { label: "Ask", title: "You ask on your phone", detail: "Send a sample question from San Francisco. Follow it across three devices around the world." },
  { label: "Share", title: "The computers share the work", detail: "The model has 12 layers in this example. Each device runs its layers and passes the result along." },
  { label: "Reply", title: "You get one reply", detail: "The devices repeat these steps for each piece of text. Your phone receives one answer." },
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
  const { index: leg, node, layers, fraction } = routeAt(seconds);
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
  const location = node ? (fraction < 1 ? "To " : "") + node.city
    : leg === 3 && fraction < 1 ? "Returning to San Francisco" : "San Francisco";
  const words = Math.floor(Math.max(0, (seconds - 26) / 3.6) * reply.split(" ").length);
  return <div id="shared-model" className="engine-walk-track" data-guided={!!guide}
    style={guide && { "--walk-top": guide.top + "px", "--walk-travel": guide.travel + "px" } as React.CSSProperties}>
    <section className="home-shell home-engine" ref={root} id="engine" aria-labelledby="engine-heading">
    <div className="engine-head">
      <Heading as="h2" id="engine-heading">How a Mico <br/>gets an answer.</Heading>
      <div id="engine-explanation" aria-live={mode === "pause" || reduced ? "polite" : "off"}>
        <Heading as="h3">{steps[stage]!.title}</Heading>
        <Text>{steps[stage]!.detail}</Text>
      </div>
    </div>
    <div className="engine-art" ref={art}>
      <div className="origin-phone">
        <strong>Your phone</strong>
        <div className="phone-chat">
          {stage === 0 ? <>
            <Input className="journey-input" aria-label="Sample question" value={prompt} readOnly
              onKeyDown={event => { if (event.key === "Enter") send(); }}/>
            <div className="phone-actions">
              <Button variant="ghost" className="journey-example" aria-label="Next example"
                onClick={() => setExample((example + 1) % answers.length)}><RotateCcw size={15}/>Try another</Button>
              <Button className="journey-send" aria-label="Send sample question" onClick={send}><ArrowUp size={20}/></Button>
            </div>
          </> : <>
            <div className="phone-question">{prompt}</div>
            {words === 0 ? <div className="phone-status">{leg === 3 ? "Receiving reply…" : "Thinking…"}</div>
            : <div className="journey-answer" aria-label={reply}>
              {reply.split(" ").map((word, i) => <span key={i} data-word="" style={{opacity: i < words ? 1 : 0}}>{word} </span>)}
            </div>}
          </>}
        </div>
        <small className="phone-layers">{stage === 0 ? "Mycellios Engine" : layers + " / 12 layers"}</small>
      </div>
      <div className="journey-earth">
        <svg className="route-links" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {[50, 23, 50, 77].map((y, i) => {
            const path = i === 0 ? "M0 50 H50" : `M50 50 C82 50 79 ${y} 100 ${y}`;
            const active = i === 0 ? seconds < 4 || leg === 3 : i === leg + 1;
            const pulse = i !== 0 ? fraction : leg === 3 ? 1 - fraction
              : seconds < 3 ? seconds / 6 : seconds - 3;
            return <g key={i} opacity={active ? 1 : .25}>
              <path d={path} strokeWidth=".25"/>
              {active && <path d={path} pathLength="1" strokeWidth=".92" strokeDasharray=".055 1" strokeDashoffset={-pulse}/>}
            </g>;
          })}
        </svg>
        <SharedModel seconds={seconds} visible={visible}/>
        <div className="journey-location" data-stage={stage}>{location}</div>
      </div>
      <div className="journey-nodes" role="group" aria-label="Explore model layers">
        {nodes.map((device, i) => <Button key={device.asset} variant="ghost" className="journey-device"
          aria-pressed={i === leg} data-complete={layers >= device.last}
          onClick={() => { setMode("pause"); setSeconds(device.arrival + 2); }}>
          <img className={i === 0 ? "journey-still" : undefined} alt="" src={`/assets/landing/engine-devices/node-${device.asset}.webp`}/>
          <span className="device-copy">
            <small>{device.city}</small>
            <strong>{device.name}</strong>
            <span>Layers {device.first}–{device.last}</span>
            <span className="device-meter" aria-hidden="true">
              {Array.from({ length: device.last - device.first + 1 }, (_, k) =>
                <i key={k} data-lit={layers >= device.first + k}/>)}
            </span>
          </span>
        </Button>)}
      </div>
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
      <Text as="small">Simulation · Example devices and layers. Nothing is sent.</Text>
    </div>
  </section></div>;
}
