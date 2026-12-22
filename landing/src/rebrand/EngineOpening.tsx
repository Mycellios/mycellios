import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUpRight, Pause, Play } from "lucide-react";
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
    <Heading as="h2" id="uses-title">What can you do with Engine?</Heading>
    <div className="engine-use">
      <Heading as="h3">Summarize a meeting</Heading>
      <Text>Give your Mico (your AI agent) a sample meeting transcript and ask “What did we decide, and who owns each next step?”</Text>
      <Link href={AGENT_URL}>Start chatting <ArrowUpRight size={16}/></Link>
    </div>
    <div className="engine-use">
      <Heading as="h3">Sort support messages</Heading>
      <Text>Send a message from your app’s server and ask a model to label it as a billing question, a bug report or a feature request.</Text>
      <Link href="#build-api">See code <ArrowDown size={16}/></Link>
    </div>
    <div className="engine-use">
      <Heading as="h3">Share spare power</Heading>
      <Text>Connect an idle computer to help run AI requests. You can earn Credits when the network verifies its work.</Text>
      <Link href="#mycelium">How to join <ArrowDown size={16}/></Link>
    </div>
  </section>;
}

function ServerSetup({ prompt }: { prompt: ReactNode }) {
  return <section className="home-shell engine-section engine-split" id="build-api" aria-labelledby="api-title">
    <div>
      <Heading as="h2" id="api-title">Call Engine from your server.</Heading>
      <ol>
        <li><Link href={AGENT_API_KEYS_URL}>Create an API key <ArrowUpRight size={15}/></Link> and save it on your server as <code>MYCELLIOS_API_KEY</code>.</li>
        <li>Call <code>GET /v1/models</code> with your API key. Replace <code>MODEL_ID</code> with the ID of a chat model from the response.</li>
        <li>Run the example with curl or the OpenAI SDK. To sort support messages, replace the greeting with a sample message and the labels you want.</li>
      </ol>
      {prompt}
    </div>
    <ApiQuickStart />
  </section>;
}

function Models() {
  return <section className="home-shell engine-section engine-split" id="engine-models" aria-labelledby="models-title">
    <Heading as="h2" id="models-title">Where does your model run?</Heading>
    <div>
      <Heading as="h3">Network models</Heading>
      <Text>Computers connected to Mycellios run these models. Availability depends on which devices are online and ready for the work.</Text>
      <Heading as="h3">Managed models</Heading>
      <Text>Mycellios may send your request to an external provider. Model availability and prices can change, so check both before you send a request.</Text>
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
