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

// Paths follow the luminous threads in the square artwork, in its original coordinates.
const signals = [
  ["M492 331 L624 412 Q630 454 624 535", "M524 351 L584 397 Q597 461 536 465 L479 493"],
  ["M624 535 L624 644 Q607 734 543 777 L465 846", "M624 535 L624 644 Q651 741 754 794 L810 887", "M624 535 L624 826 L624 883"],
  ["M329 982 L440 879 L598 840 Q623 805 624 635 L624 414 L514 363", "M940 923 L810 887 L669 838 Q627 770 624 635 L624 414 L480 348"],
];

export function HomeEngine() {
  const root = useRef<HTMLElement>(null);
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
    observer.observe(root.current!);
    update();
    document.addEventListener("visibilitychange", update);
    media.addEventListener("change", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
      media.removeEventListener("change", update);
    };
  }, []);
  const running = visible && !reduced && !paused;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setStage(current => (current + 1) % layers.length), 6000);
    return () => window.clearInterval(timer);
  }, [running]);
  function choose(index: number) {
    setStage(index);
    setPaused(true);
  }
  return <section className="home-shell home-engine" ref={root} id="engine" aria-labelledby="engine-heading">
    <div className="engine-head">
      <Text as="span" className="home-kicker">Mycellios Engine</Text>
      <Heading as="h2" id="engine-heading">How a Mico gets an answer.</Heading>
    </div>
    <div className="engine-art">
      <img src="/assets/landing/engine-layers.webp" alt="A Mico, the coordinator and a network of computers linked by golden threads" width="1200" height="1200" loading="lazy" />
      <svg className="engine-paths" viewBox="0 0 1254 1254" aria-hidden="true">
        {layers.map((layer, index) => <path key={layer.label} d={layer.wire} stroke={index === stage ? "#ffe19b" : "#fff8dc88"} strokeWidth="3" fill="none" />)}
        {running && signals[stage]!.map((path, i) => <g key={path}>
          <circle r="28" fill="#ffcb4444" /><circle r="13" fill="#ffce50" /><circle r="8" fill="#fffef1" />
          <animateMotion path={path} begin={`-${i * .55}s`} dur="1.95s" repeatCount="indefinite" />
        </g>)}
      </svg>
      {layers.map((layer, index) => <Button key={layer.label} variant="ghost" className="engine-pin"
        style={{ top: `${layer.y / 12.54}%` }} aria-label={`Show ${layer.label.toLowerCase()} layer`} aria-pressed={index === stage}
        onClick={() => choose(index)}>{index + 1}</Button>)}
      {!reduced && <Button variant="ghost" className="engine-play" aria-label={paused ? "Play Engine walkthrough" : "Pause Engine walkthrough"} onClick={() => setPaused(value => !value)}>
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
