import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Pause, Play } from "lucide-react";
import { Button, Heading, Link, Text } from "../ui/primitives";
import { AGENT_API_KEYS_URL } from "../../../src/contracts/agent-account-links";
import { mountSpore } from "./engine-spore";
import "./engine-opening.css";

function Spore() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const player = useRef<ReturnType<typeof mountSpore>>(undefined);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const animation = mountSpore(canvas.current!);
    player.current = animation;
    return () => animation?.destroy();
  }, []);
  function toggle() {
    player.current?.setPaused(!paused);
    setPaused(!paused);
  }
  return <div className="engine-spore">
    <canvas ref={canvas} aria-hidden="true" />
    <svg className="spore-core" viewBox="-55 -55 110 110" aria-hidden="true">
      <defs>
        <filter id="engine-print" colorInterpolationFilters="sRGB">
          <feColorMatrix type="saturate" values="0" />
          <feComponentTransfer>
            <feFuncR type="table" tableValues=".012 .05 .16 .45 .94 .98" />
            <feFuncG type="table" tableValues=".043 .13 .25 .44 .78 .97" />
            <feFuncB type="table" tableValues=".031 .10 .18 .25 .42 .91" />
          </feComponentTransfer>
        </filter>
      </defs>
      {Array.from({length: 12}, (_,i) => <g key={i} transform={`rotate(${30*i})`}>
        <path d={i%2?"M0 0 Q14 -19 0 -33":"M0 0 Q-12 -22 0 -46"} stroke="currentColor" fill="none" strokeWidth="3"/>
        <circle cy={i%2?-33:-46} r="5" fill="currentColor"/>
      </g>)}
      <circle r="10" fill="var(--home-ink)" />
    </svg>
    <Button variant="secondary" size="sm" aria-label={paused?"Play network animation":"Pause network animation"} onClick={toggle}>
      {paused?<Play size={14}/>:<Pause size={14}/>}
    </Button>
  </div>;
}

export default function EngineOpening({ prompt }: { prompt: ReactNode }) {
  return <section className="engine-opening home-shell" aria-labelledby="home-title">
    <div className="engine-intro">
      <span className="home-kicker">Mycellios Engine</span>
      <Heading as="h1" id="home-title">Many models.<br/><span>One API.</span></Heading>
      <Text>Connect your app to AI models on a shared network of computers. Keep the OpenAI-compatible tools you already use.</Text>
      <div className="engine-links">
        <Link href={AGENT_API_KEYS_URL} variant="primary" size="xl">Get an API key <ArrowUpRight size={17}/></Link>
        <Link href="/network" variant="secondary" size="xl">Explore the network</Link>
      </div>
      {prompt}
    </div>
    <Spore />
    <nav aria-label="Engine resources">
      <Link href="/docs">Documentation <ArrowUpRight size={16}/></Link>
      <Link href="/pricing">Model pricing <ArrowUpRight size={16}/></Link>
      <Link href="/earn">Contribute compute <ArrowUpRight size={16}/></Link>
    </nav>
  </section>;
}
