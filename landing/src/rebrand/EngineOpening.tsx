import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown, ArrowUpRight, BadgeCheck, CalendarDays, Check,
  Monitor, Pause, Play, Square,
} from "lucide-react";
import { Button, Disclosure, DisclosureSummary, Heading, Link, Text } from "../ui/primitives";
import { AGENT_API_KEYS_URL } from "../../../src/contracts/agent-account-links";
import { AGENT_URL } from "./AssemblageAgent";
import ApiQuickStart from "./ApiQuickStart";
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
      <Link href="#build-api">API <ArrowDown size={16}/></Link>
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
          <div className="engine-transcript">
            <i aria-hidden="true"/>
            <q>Maya will send the pricing draft by Friday.</q>
            <i aria-hidden="true"/>
          </div>
          <div className="engine-task">
            <span><Square size={16} aria-hidden="true"/>Send pricing draft</span>
            <span><b aria-hidden="true">M</b>Maya</span>
            <span><CalendarDays size={14} aria-hidden="true"/>Friday</span>
          </div>
        </div>
        <Heading as="h3">Summarize a meeting</Heading>
        <Link href={AGENT_URL}>Start chatting <ArrowUpRight size={16}/></Link>
      </div>
      <div className="engine-use">
        <div className="engine-scene">
          <q className="engine-bubble">I was charged twice this month.</q>
          <div className="engine-labels">
            <span><Check size={15} aria-label="Selected" role="img"/>Billing question</span>
            <span>Bug report</span>
            <span>Feature request</span>
          </div>
        </div>
        <Heading as="h3">Sort support messages</Heading>
        <Link href="#build-api">See code <ArrowDown size={16}/></Link>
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

function ServerSetup({ prompt }: { prompt: ReactNode }) {
  return <section className="home-shell engine-section engine-split" id="build-api" aria-labelledby="api-title">
    <div>
      <Heading as="h2" id="api-title">Call Engine from your server.</Heading>
      <ol>
        <li><Link href={AGENT_API_KEYS_URL}>Create an API key <ArrowUpRight size={15}/></Link> and store it server-side as <code>MYCELLIOS_API_KEY</code>.</li>
        <li>Use a chat model ID from <code>GET /v1/models</code> for <code>MODEL_ID</code>.</li>
        <li>Run the example. Expect the label “Billing question”.</li>
      </ol>
      {prompt}
    </div>
    <ApiQuickStart example="support" />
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
    <ServerSetup prompt={prompt} />
    <Models />
    {children}
    <Questions />
  </>;
}
