import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button, Heading, Text } from "../ui/primitives";

const layers = [
  {
    label: "Request", title: "Your Mico sends a question",
    detail: "You ask “Why do leaves change color?” Your Mico sends the question and your choice of network model to Engine.",
    wire: "M950 285 H1070 V194 H1120", y: 194,
  },
  {
    label: "Routing", title: "Engine finds a route",
    detail: "The coordinator checks which nodes can serve the model and routes the request to available compute.",
    wire: "M1014 608 H1070 V528 H1120", y: 528,
  },
  {
    label: "Inference", title: "The model generates a reply",
    detail: "The model generates text on the selected hardware. Engine sends it back to your Mico. “As chlorophyll breaks down, yellow and orange pigments show through.”",
    wire: "M1083 947 H1120", y: 947,
  },
];

type Player = Awaited<ReturnType<typeof import("./engine-motion")["prepareEngine"]>>;

export function HomeEngine() {
  const root = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const artwork = useRef<HTMLImageElement>(null);
  const selected = useRef(0);
  const [player, setPlayer] = useState<Player>();
  const [stage, setStage] = useState(0);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(false);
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
    observer.observe(artwork.current!);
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
    if (!visible || reduced || player) return;
    let active = true;
    const surface = canvas.current!, image = artwork.current!;
    void import("./engine-motion").then(({ prepareEngine }) => prepareEngine(surface, image, setStage))
      .then(scene => {
        if (!active) return;
        scene.seek(selected.current);
        setPlayer(scene);
      }).catch(() => { /* The original illustration and manual steps remain usable. */ });
    return () => { active = false; };
  }, [visible, reduced, player]);
  useEffect(() => {
    if (!player || !visible || reduced || paused) return;
    player.play();
    return () => player.pause();
  }, [player, visible, reduced, paused]);
  function choose(index: number) {
    selected.current = index;
    player?.pause();
    player?.seek(index);
    setStage(index);
    setPaused(true);
  }
  return <section className="home-shell home-engine" ref={root} id="engine" aria-labelledby="engine-heading">
    <div className="engine-head">
      <Text as="span" className="home-kicker">Mycellios Engine</Text>
      <Heading as="h2" id="engine-heading">How a Mico gets an answer.</Heading>
    </div>
    <div className="engine-art">
      <img ref={artwork} src="/assets/landing/engine-layers.webp" alt="A Mico, the coordinator and a network of computers linked by golden threads" width="1200" height="1200" loading="lazy" />
      <canvas ref={canvas} aria-hidden="true" className="engine-paths" hidden={!player || reduced} />
      {(!player || reduced) && <svg className="engine-paths" viewBox="0 0 1254 1254" aria-hidden="true">
        {layers.map((layer, index) => <path key={layer.label} d={layer.wire} stroke={index === stage ? "#ffe19b" : "#fff8dc88"} strokeWidth="3" fill="none" />)}
      </svg>}
      {layers.map((layer, index) => <Button key={layer.label} variant="ghost" className="engine-pin"
        style={{ top: `${layer.y / 12.54}%` }} aria-label={`Show ${layer.label.toLowerCase()} layer`} aria-pressed={index === stage}
        onClick={() => choose(index)}>{index + 1}</Button>)}
      {player && !reduced && <Button variant="ghost" className="engine-play" aria-label={paused ? "Play Engine walkthrough" : "Pause Engine walkthrough"} onClick={() => setPaused(value => !value)}>
        {paused ? <Play size={16} /> : <Pause size={16} />}
      </Button>}
    </div>
    <div className="engine-story">
      <div className="engine-options" role="group" aria-label="Engine walkthrough">
        {layers.map((layer, index) => <Button variant="ghost" key={layer.label} aria-controls="engine-explanation" aria-pressed={index === stage} onClick={() => choose(index)}>
          <span>{index + 1}</span>{layer.label}
        </Button>)}
      </div>
      <div id="engine-explanation" aria-live={paused || reduced ? "polite" : "off"}>
        <Heading as="h3">{layers[stage]!.title}</Heading>
        <Text>{layers[stage]!.detail}</Text>
      </div>
      <Text as="small">Illustrated example · No live requests</Text>
    </div>
  </section>;
}
