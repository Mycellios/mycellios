import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Pause, Play } from "lucide-react";
import { Button, Heading, Link, Text } from "../ui/primitives";
import { AGENT_API_KEYS_URL } from "../../../src/contracts/agent-account-links";
import "./engine-opening.css";

// A conceptual spore print. Each strand curves through the same ring of light.
function Spore() {
  const host = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let inView = false;
    const update = () => setVisible(inView && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      inView = !!entry?.isIntersecting;
      update();
    });
    observer.observe(host.current!);
    document.addEventListener("visibilitychange", update);
    return () => { observer.disconnect(); document.removeEventListener("visibilitychange", update); };
  }, []);
  return <div className="engine-spore" ref={host} data-running={visible && !paused}>
    <svg viewBox="-340 -340 680 680" aria-hidden="true" fill="none">
      <defs>
        <path id="hypha" d="M65 0 C96 -106 236 -159 248 -46 S87 164 65 0" />
        <path id="sparkle" fill="#fff0b3" d="M0 -7 Q1 -1 6 0 Q1 1 0 7 Q-1 1 -6 0 Q-1 -1 0 -7"/>
      </defs>
      {[120,180,259,305].map(r => <circle key={r} r={r} stroke="#8feac5" strokeOpacity=".28" strokeDasharray="1 8" />)}
      {Array.from({length: 210}, (_,i) => <circle key={i} transform={`rotate(${137.5*i})`} cx={80+(i*73)%250} r={i%5===0?1.6:.8} fill={i%3?"#b3ffe2":"#ffdd8f"} opacity={.2+(i%7)/10} />)}
      <g className="spore-ring">
        {Array.from({length: 96}, (_,i) => {
          const wave = Math.sin(i*Math.PI/8);
          return <g key={i} transform={`rotate(${3.75*i}) scale(${.92+.17*wave} ${1-.24*wave})`}>
            <use href="#hypha" stroke={i%4 ? "#60ecc1":"#ffe096"} strokeWidth={i%4 ? .8:1.4} opacity={i%4 ? .34:.64} />
            {i%4===0 && <use href="#hypha" className="spore-trace" stroke="#fff1ba" strokeWidth="3" strokeLinecap="round" strokeDasharray="2 780" style={{animationDelay:`-${i*.41}s`}} />}
            <circle cx="248" cy="-46" r={i%4?1.6:3.2} fill={i%4?"#a0f5cc":"#ffdf98"} />
          </g>;
        })}
      </g>
      <g className="spore-core">
        {Array.from({length: 12}, (_,i) => <g key={i} transform={`rotate(${30*i})`}>
          <path d={i%2?"M0 0 Q14 -19 0 -33":"M0 0 Q-12 -22 0 -46"} stroke="#ffdd93" strokeWidth="3"/>
          <circle cy={i%2?-33:-46} r="5" fill="#fff3bf"/>
          <use href="#sparkle" y={-184-(i*23)%113}/>
        </g>)}
        <circle r="10" fill="#fff4ce" />
      </g>
    </svg>
    <Button variant="secondary" size="sm" aria-label={paused?"Play network animation":"Pause network animation"} onClick={() => setPaused(!paused)}>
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
