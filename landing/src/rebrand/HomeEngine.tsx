import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Laptop, Monitor, Pause, Play, Smartphone } from "lucide-react";
import { Button, Heading, Text } from "../ui/primitives";

function StaticRoute() {
  return <svg viewBox="0 0 400 400" aria-hidden="true" color="var(--brand-node)" width="100%">
    <path d="M200 143V198H96V235M154 285H246" stroke="currentColor" fill="none" strokeWidth="2"/>
    <Smartphone x={144} y={32} size={112} strokeWidth={1}/>
    <Laptop x={36} y={226} size={120} strokeWidth={1}/>
    <Monitor x={248} y={233} size={108} strokeWidth={1}/>
  </svg>;
}

const SharedModel = lazy(() => import("./SharedModel").catch(() => ({ default: StaticRoute })));

const layers = [
  {
    label: "Ask", title: "You ask a question",
    detail: "Your Mico sends your question to Engine. It looks for computers with enough memory to run your chosen model together.",
  },
  {
    label: "Distribute", title: "The computers share one model",
    detail: "A model can span several computers. In this example, a laptop runs the first set of layers and a PC runs the rest.",
  },
  {
    label: "Reply", title: "One answer comes back",
    detail: "The laptop passes its results to the PC. They repeat this for each piece of the answer, and your Mico shows it as it arrives.",
  },
];

type Player = Awaited<ReturnType<typeof import("./engine-motion")["prepareEngine"]>>;

export function HomeEngine() {
  const root = useRef<HTMLElement>(null);
  const art = useRef<HTMLDivElement>(null);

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
      const travel = Math.round(Math.min(1350, height * 1.3));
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
  useLayoutEffect(() => {
    player?.show(selected.current);
  }, [player, reduced]);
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
      player?.seek(position);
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
    player?.show(index);
    setStage(index);
    setMode("pause");
  }
  return <div id="shared-model" className="engine-walk-track" data-guided={!!guide}
    style={guide && { "--walk-top": guide.top + "px", "--walk-travel": guide.travel + "px" } as React.CSSProperties}>
    <section className="home-shell home-engine" ref={root} id="engine" aria-labelledby="engine-heading">
    <div className="engine-head">
      <Heading as="h2" id="engine-heading">One model.<br/>Many machines.</Heading>
    </div>
    <div className="engine-art" ref={art}>
      <Suspense fallback={<StaticRoute />}>
        <SharedModel onReady={setPlayer} onStage={setStage} />
      </Suspense>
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
      <Text as="small">Experimental example. No requests are sent.</Text>
    </div>
  </section></div>;
}
