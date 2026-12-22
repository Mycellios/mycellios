import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown, ArrowUpRight, BadgeCheck, FileText,
  Monitor, Pause, Play, Search, Volume2,
} from "lucide-react";
import { Button, Disclosure, DisclosureSummary, Heading, Link, Text } from "../ui/primitives";
import { AGENT_URL } from "./AssemblageAgent";
import { HomeEngine } from "./HomeEngine";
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

function Introduction() {
  return <section className="engine-opening home-shell" aria-labelledby="home-title">
    <div className="engine-intro">
      <Heading as="h1" id="home-title">The open <span>distributed AI system.</span></Heading>
      <Text>People share computing power to run AI together. Chat with AI, contribute your computer’s spare power, or do both.</Text>
      <div className="engine-links">
        <Link href={AGENT_URL} variant="primary" size="xl">Start chatting <ArrowUpRight size={17}/></Link>
        <Link href="/network" variant="secondary" size="xl">Explore the network</Link>
      </div>
    </div>
    <Swarm />
    <nav aria-label="On this page">
      <Link href="#engine-uses">Use cases <ArrowDown size={16}/></Link>
      <Link href="#build-api">Setup <ArrowDown size={16}/></Link>
      <Link href="#engine-models">Models <ArrowDown size={16}/></Link>
      <Link href="#mycelium">Contribute <ArrowDown size={16}/></Link>
    </nav>
  </section>;
}

function Uses() {
  return <section className="home-shell engine-section" id="engine-uses" aria-labelledby="uses-title">
    <Heading as="h2" id="uses-title">Engine examples</Heading>
    <div className="engine-examples">
      <div className="engine-use">
        <div className="engine-scene">
          <q className="engine-question">Translate ‘I missed my train’.</q>
          <svg className="engine-signal" viewBox="0 0 240 104" aria-hidden="true" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
            {[4, 8, 14, 6, 12, 28, 44, 32, 18, 24, 12, 6, 4, 10, 22, 48, 70, 52, 34, 58,
              82, 64, 38, 18, 10, 4, 8, 20, 32, 18, 12, 30, 54, 42, 22, 14, 8, 12, 6, 4]
              .map((height, i) => <line key={i} x1={3 + i * 6} x2={3 + i * 6} y1={52 - height / 2} y2={52 + height / 2}/>)}
          </svg>
          <div className="engine-answer"><Volume2 size={19} aria-hidden="true"/><span lang="es">He perdido el tren.</span></div>
        </div>
        <Heading as="h3">Build a voice agent</Heading>
        <Link href="#engine-models">Explore voice models <ArrowDown size={16}/></Link>
      </div>
      <div className="engine-use">
        <div className="engine-scene">
          <div className="engine-question"><Search size={18} aria-hidden="true"/>time off for a new baby</div>
          <svg className="engine-signal" viewBox="0 0 240 104" aria-hidden="true" fill="currentColor">
            <g fill="none" stroke="currentColor">
              <path opacity=".25" d="M12 51 39 21 82 36 120 14 162 28 208 17 228 48 191 71 148 59 120 84 72 66 34 80 12 51 72 66 39 21M82 36 148 59 162 28 191 71M162 28 228 48"/>
              <path d="M120 0V14L82 36 72 66 120 84 148 59 120 14M120 84V104"/>
            </g>
            <g opacity=".55">
              <circle cx="12" cy="51" r="2"/><circle cx="39" cy="21" r="3"/>
              <circle cx="34" cy="80" r="2.5"/><circle cx="162" cy="28" r="3"/>
              <circle cx="208" cy="17" r="2"/><circle cx="228" cy="48" r="2.5"/>
              <circle cx="191" cy="71" r="3"/>
            </g>
            <circle cx="120" cy="14" r="3"/><circle cx="82" cy="36" r="3.5"/>
            <circle cx="72" cy="66" r="3"/><circle cx="148" cy="59" r="4"/>
            <circle cx="120" cy="84" r="4"/>
          </svg>
          <div className="engine-answer engine-document"><FileText size={18} aria-hidden="true"/>Parental leave · p. 12</div>
        </div>
        <Heading as="h3">Search docs by meaning</Heading>
        <Link href="#engine-models">Explore embeddings <ArrowDown size={16}/></Link>
      </div>
      <div className="engine-use">
        <div className="engine-scene">
          <div className="engine-orbit" aria-hidden="true">
            <svg viewBox="0 0 240 176" fill="none">
              <g stroke="var(--home-line)">
                <circle cx="120" cy="88" r="40"/>
                <circle cx="120" cy="88" r="62"/>
                <circle cx="120" cy="88" r="86"/>
              </g>
              <g fill="currentColor">
                <circle cx="40" cy="56" r="3"/>
                <circle cx="83" cy="138" r="4"/>
                <circle cx="120" cy="26" r="3"/>
                <circle cx="153" cy="111" r="2.5"/>
                <circle cx="175" cy="59" r="4"/>
                <circle cx="199" cy="122" r="3"/>
              </g>
            </svg>
            <Monitor size={36} strokeWidth={1.4}/>
          </div>
          <div className="engine-reward"><BadgeCheck size={17} aria-hidden="true"/>Verified work can earn Credits</div>
        </div>
        <Heading as="h3">Share spare power</Heading>
        <Link href="#mycelium">How to join <ArrowDown size={16}/></Link>
      </div>
    </div>
  </section>;
}

function EngineSetup({ prompt }: { prompt: ReactNode }) {
  return <section className="home-shell engine-section" id="build-api" aria-labelledby="api-title">
    <Heading as="h2" id="api-title">Connect your app to Engine.</Heading>
    <Text>Paste this prompt into Codex or Claude Code.</Text>
    {prompt}
  </section>;
}

const models = [
  { mark: "meta", name: "Llama", task: "Chat" },
  { mark: "zai", name: "GLM-4.5-MoE", task: "Chat" },
  { mark: "openai", name: "Whisper Small", task: "Transcription" },
  { mark: null, name: "Kokoro", task: "Voice" },
];

function Models() {
  return <section className="home-shell engine-section" id="engine-models" aria-labelledby="models-title">
    <Heading as="h2" id="models-title">Models</Heading>
    <div className="engine-model-index">
      <div className="engine-qwen">
        <img src="/assets/landing/model-marks/qwen.svg" alt="" width="110" height="110"/>
        <div><span>Qwen3</span> + <span>Qwen3-MoE</span><small>Chat</small></div>
        <div><span>Qwen3 Embedding</span><small>Embeddings</small></div>
      </div>
      {models.map(({ mark, name, task }) => <div key={name}>
        {mark && <img src={`/assets/landing/model-marks/${mark}.svg`} alt="" width="60" height="60"/>}
        <div><span className={mark ? undefined : "engine-wordmark"}>{name}</span><small>{task}</small></div>
      </div>)}
    </div>
    <div className="engine-model-note">
      <Text>Examples only. Availability varies by device. Managed requests may go to external providers.</Text>
      <Link href="/pricing">How pricing works <ArrowUpRight size={16}/></Link>
    </div>
  </section>;
}

const questions = [
  ["Do I need a powerful computer?", "You can chat in a browser or call the API from your server. To contribute computing power, connect a device and check which tasks it supports."],
  ["Who processes my data?", "Depending on the model, third-party computers on the network or an external provider may process your request. Remove personal details, passwords and other sensitive data before sending it."],
  ["Does every request use several computers?", "No. A single computer can run a request. Splitting a model across several computers is experimental and depends on the model and hardware."],
  ["How much does a request cost?", "Paid requests use Credits. The cost depends on the model and how much text you send and receive. Rates for the contributor network have yet to be published."],
  ["Do I have to share my computer to use Engine?", "No. Sharing is optional. You can pause it at any time. Only verified work can earn Credits, and task availability varies."],
];

function Questions() {
  return <section className="home-shell engine-section engine-split" id="engine-questions" aria-labelledby="questions-title">
    <Heading as="h2" id="questions-title">Before you start.</Heading>
    <div className="home-faq-list">
      {questions.map(([question, answer]) => <Disclosure key={question} className="home-faq-item">
        <DisclosureSummary>{question}<span className="home-faq-sign" aria-hidden="true"><i /><i /></span></DisclosureSummary>
        <div className="home-faq-answer"><Text>{answer}</Text></div>
      </Disclosure>)}
    </div>
  </section>;
}

export default function EngineOpening({ prompt, children }: { prompt: ReactNode; children: ReactNode }) {
  // The browser may have looked for the fragment before this lazy view mounted.
  useEffect(() => {
    const target = document.getElementById(location.hash.slice(1));
    if (target?.closest(".home.is-engine")) target.scrollIntoView({ behavior: "instant" });
  }, []);
  return <>
    <Introduction />
    <Uses />
    <HomeEngine />
    <EngineSetup prompt={prompt} />
    <Models />
    {children}
    <Questions />
  </>;
}
