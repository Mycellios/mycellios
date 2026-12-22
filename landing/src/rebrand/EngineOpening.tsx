import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Pause, Play } from "lucide-react";
import { Button, Heading, Link, Text } from "../ui/primitives";
import { AGENT_API_KEYS_URL } from "../../../src/contracts/agent-account-links";
import { AGENT_URL } from "./AssemblageAgent";
import { mountSwarm } from "./engine-swarm";
import "./engine-opening.css";

function Swarm() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const player = useRef<ReturnType<typeof mountSwarm>>(undefined);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const animation = mountSwarm(canvas.current!);
    player.current = animation;
    return () => animation?.destroy();
  }, []);
  function toggle() {
    player.current?.setPaused(!paused);
    setPaused(!paused);
  }
  return <div className="engine-swarm">
    <canvas ref={canvas} aria-hidden="true" />
    <Button variant="secondary" size="sm" aria-label={paused?"Play network animation":"Pause network animation"} onClick={toggle}>
      {paused?<Play size={14}/>:<Pause size={14}/>}
    </Button>
  </div>;
}

export default function EngineOpening({ prompt }: { prompt: ReactNode }) {
  return <section className="engine-opening home-shell" aria-labelledby="home-title">
    <div className="engine-intro">
      <Heading as="h1" id="home-title">Like a torrent.<br/><span>But for AI.</span></Heading>
      <Text>Torrents let people share files. Mycellios lets people share computing power. Ask AI a question, help power the network with your computer, or do both.</Text>
      <div className="engine-links">
        <Link href={AGENT_URL} variant="primary" size="xl">Start chatting <ArrowUpRight size={17}/></Link>
        <Link href="/network" variant="secondary" size="xl">Explore the network</Link>
      </div>
      {prompt}
    </div>
    <Swarm />
    <nav aria-label="Engine resources">
      <Link href="/docs">Documentation <ArrowUpRight size={16}/></Link>
      <Link href="/pricing">Model pricing <ArrowUpRight size={16}/></Link>
      <Link href={AGENT_API_KEYS_URL}>Get an API key <ArrowUpRight size={16}/></Link>
    </nav>
  </section>;
}
