import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button, Heading, Text } from "../ui/primitives";

const layers = [
  {
    label: "Request", title: "You ask your Mico",
    detail: "“Why do leaves change color?” Your Mico sends your question to Engine with the name of the model you chose.",
    y: 194,
  },
  {
    label: "Routing", title: "Engine connects two nodes",
    detail: "Engine finds two computers that can run one model together. The laptop runs layers 0–13 and the desktop runs layers 14–27.",
    y: 528,
  },
  {
    label: "Inference", title: "Two nodes build one reply",
    detail: "The laptop passes its results to the desktop for each piece of the reply. Your Mico answers, “As chlorophyll fades, other colors appear.”",
    y: 947,
  },
];

type Player = Awaited<ReturnType<typeof import("./engine-motion")["prepareEngine"]>>;

export function HomeEngine() {
  const root = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  const selected = useRef(0);
  const [guide, setGuide] = useState<{ top: number; travel: number }>();
  const [mode, setMode] = useState<"auto" | "play" | "pause">("auto");
  const [player, setPlayer] = useState<Player>();
  const [stage, setStage] = useState(0);
  const running = mode === "play" || (!guide && mode === "auto");
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(false);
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
      const travel = Math.round(Math.min(960, height * 1.05));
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
    observer.observe(canvas.current!);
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
    if (!visible || player) return;
    let active = true;
    const surface = canvas.current!;
    void import("./engine-motion").then(({ prepareEngine }) => prepareEngine(surface, setStage))
      .then(scene => {
        if (!active) return;
        scene.seek(selected.current);
        setPlayer(scene);
      }).catch(() => { /* Manual steps remain usable. */ });
    return () => { active = false; };
  }, [visible, player]);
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
      // Keep the text, selected layer and moving packet on the same clock.
      const position = progress * 3;
      const index = Math.min(2, Math.floor(position));
      selected.current = index;
      setMode("auto");
      player?.pause();
      // The last third covers seven seconds, including the return to Mico.
      player?.seek(position > 2 ? 2 + (position - 2) * 1.75 : position);
      setStage(index);
    }
    if (mode === "auto") follow();
    window.addEventListener("scroll", follow, { passive: true });
    return () => window.removeEventListener("scroll", follow);
  }, [guide, visible, player, mode]);
  useEffect(() => {
    if (!player || !visible || reduced || !running) return;
    player.play();
    return () => player.pause();
  }, [player, visible, reduced, running]);
  function choose(index: number) {
    selected.current = index;
    player?.pause();
    player?.seek(index);
    setStage(index);
    setMode("pause");
  }
  return <div className="engine-walk-track" data-guided={!!guide}
    style={guide && { "--walk-top": guide.top + "px", "--walk-travel": guide.travel + "px" } as React.CSSProperties}>
    <section className="home-shell home-engine" ref={root} id="engine" aria-labelledby="engine-heading">
    <div className="engine-head">
      <Heading as="h2" id="engine-heading">How a Mico gets an answer.</Heading>
    </div>
    <div className="engine-art">
      {!player && <svg className="engine-paths" viewBox="0 0 1200 1200" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="4">
        <path d="M540 186V505L324 906H756" />
        {layers.map(({label, y}, index) => <g key={label} opacity={stage === index ? 1 : .45} transform={`translate(540 ${y / 1.045})`}>
          <g transform={`scale(${.72 + index * .36})`}>
            <path d="M-300 0 0-120 300 0 0 120Z M-300 0H300 M-150-60 150 60 M-150 60 150-60" />
          </g>
          {(index === 2 ? [-216,216] : [0]).map(x => <circle key={x} cx={x} r="22" fill="currentColor" />)}
        </g>)}
      </svg>}
      <canvas ref={canvas} aria-hidden="true" className="engine-paths" />
      {layers.map((layer, index) => <Button key={layer.label} variant="ghost" className="engine-pin"
        style={{ top: `${layer.y / 12.54}%` }} aria-label={`Show ${layer.label.toLowerCase()} layer`} aria-pressed={index === stage}
        onClick={() => choose(index)}>{index + 1}</Button>)}
      {player && !reduced && <Button variant="ghost" className="engine-play" aria-label={running ? "Pause Engine walkthrough" : "Play Engine walkthrough"} onClick={() => {
        setMode(running ? "pause" : "play");
      }}>
        {running ? <Pause size={16} /> : <Play size={16} />}
      </Button>}
    </div>
    <div className="engine-story">
      <div className="engine-options" role="group" aria-label="Engine walkthrough">
        {layers.map((layer, index) => <Button variant="ghost" key={layer.label} aria-controls="engine-explanation" aria-pressed={index === stage} onClick={() => choose(index)}>
          <span>{index + 1}</span>{layer.label}
        </Button>)}
      </div>
      <div id="engine-explanation" aria-live={mode === "pause" || reduced ? "polite" : "off"}>
        <Heading as="h3">{layers[stage]!.title}</Heading>
        <Text>{layers[stage]!.detail}</Text>
      </div>
      <Text as="small">Experimental two-node example. No requests are sent.</Text>
    </div>
  </section></div>;
}
