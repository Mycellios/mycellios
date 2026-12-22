import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowDown, ArrowUp, ArrowRight, ArrowUpRight, Check, Copy, Mail, RotateCcw } from "lucide-react";
import { Button, Card, Disclosure, DisclosureSummary, Heading, Link, Text } from "../ui/primitives";
import { MarketingHeader, MarketingFooter } from "./MarketingHeader";
import { AGENT_URL } from "./AssemblageAgent";
import { MicoAvatar } from "./AgentHeroDemo";
import { AgentDownloadAction } from "./AgentDownloadAction";
import { HomeNetworkMesh } from "./HomeNetworkMesh";
import { HomeLiveStats } from "./HomeLiveStats";
import { loadAfterFirstPaint } from "./deferred-agent-motion";
import "./reference-landing.css";
import "./agent-product.css";
import "./home-landing.css";
import "./mico-chat.css";

const TASKS = ["Plan a launch", "Summarize research", "Draft a clear brief", "Organize project notes", "Prepare a weekly wrap-up", "Compare options", "Review a document", "Turn notes into a plan", "Write a morning brief", "Outline a proposal"];

const QUESTIONS = [
  { q: "What is a Mico?", a: "A Mico is an AI agent in Mycellios Agent. Give it a goal, the context you choose to share and a model connection, then review what it prepares before anything moves forward." },
  { q: "Which models can a Mico use?", a: "Your own provider, a compatible model running on your computer, or models served by the Mycellios network. Available models depend on your setup and on network capacity." },
  { q: "What are Credits?", a: "Credits are the internal currency for using AI in Mycellios. Paid top-ups are 1 USD for 1 Credit, and you can also earn Credits for completed, verified work from a device you connect." },
  { q: "Is Spore the same as Credits?", a: "No. Spore is the official Mycellios token. Credits are separate and pay for AI usage inside Mycellios." },
  { q: "Does contributing start on its own?", a: "No. Nothing runs from this page. You start contributing with Play in the browser or the desktop app, and you can pause whenever you need." },
  { q: "Can I build with the API?", a: "Yes. Mycellios offers an OpenAI-compatible endpoint. Create a key in Agent settings, pick an available chat model and point your client at the endpoint." },
] as const;

function Kicker({ children }: { children: string }) {
  return <Text as="span" className="home-kicker">{children}</Text>;
}

const setupGuides = { Agent: "/mico.md", Engine: "/engine.md" };

type SetupProduct = keyof typeof setupGuides;

const loadEngineOpening = () => import("./EngineOpening");
const LazyEngineOpening = lazy(loadEngineOpening);
function preloadEngine() {
  void loadEngineOpening().catch(() => { /* React retries on selection. */ });
}

function SetupPrompt({ product }: { product: SetupProduct }) {
  const [status, setStatus] = useState("");
  const prompt = product === "Engine"
    ? "Connect my app to Mycellios Engine using https://www.mycellios.com/engine.md. Keep my API key private. Test locally and ask before sending data or spending Credits."
    : `Set up Mycellios ${product} for me:\nhttps://www.mycellios.com${setupGuides[product]}`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setStatus("Copied");
    } catch {
      setStatus("manual");
    }
  }
  if (product === "Engine") return <div className="setup-prompt">
    <Text className="engine-prompt-text">{prompt}</Text>
    <Button variant="primary" size="xl" onClick={copy}>
      {status === "Copied" ? <Check size={17} /> : <Copy size={17} />} Copy prompt
    </Button>
    <Link href={setupGuides[product]}>Read the guide</Link>
    <span role="status">{status === "manual" ? "Select the prompt above and copy it manually." : status}</span>
  </div>;
  return <div className="setup-prompt">
    <Button variant="secondary" onClick={copy}>
      {status === "Copied" ? <Check size={15} /> : <Copy size={15} />} Copy {product} prompt
    </Button>
    <span role="status">
      {status === "manual" ? <>Copy manually<code>{prompt}</code></> :
        status ? "Copied. Paste into your AI assistant." : "For Codex or Claude Code"}
    </span>
    {status && <Link href={setupGuides[product]}>Read the guide ↗</Link>}
  </div>;
}

function Forest({ slice = false }: { slice?: boolean }) {
  return <div className="product-forest">
    <svg width="0" height="0" aria-hidden="true"><defs>
      <clipPath id="agent-soil" clipPathUnits="objectBoundingBox"><path d="M0 0H1V.95C.81 .88 .8 1 .65 .99S.46 .9 .33 .93S.14 .99 0 .94Z"/></clipPath>
      <clipPath id="agent-edge" clipPathUnits="objectBoundingBox"><path d="M.3 0H1V1H0C.31 .76 .02 .56 .15 .34S.33 .16 .3 0"/></clipPath>
      <clipPath id="agent-horizon" clipPathUnits="objectBoundingBox"><path d="M0 .13C.28 -.06 .52 .22 .76 .07Q.91 -.02 1 .01V1H0Z"/></clipPath>
    </defs></svg>
    <img src="/assets/landing/mico-studio.webp" alt={slice ? "" : "Three Micos gathered around a laptop in a forest"} fetchPriority="high" />
  </div>;
}

// Only draw the upper cap of the sphere visible below the forest.
function networkPreview() {
  let seed = 13;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const dot = (x: number, y: number, r: number) => <>
    <circle cx={x} cy={y} r={r * 3} fill="var(--brand-land)" opacity=".14"/>
    <circle cx={x} cy={y} r={r} fill="var(--brand-node)"/>
  </>;
  const roots: React.ReactElement[] = [];
  function branch(x: number, y: number, dx: number, dy: number, depth: number) {
    const u = x + dx, v = y + dy;
    const d = `M${x} ${y}C${x + dx * .13} ${y + dy * .73} ${u - dx * .2} ${v - dy * .68} ${u} ${v}`;
    roots.push(<g key={roots.length}>
      <path d={d} stroke="var(--brand-land)" strokeWidth={depth * .4} opacity=".69"/>
      <path className="root-spark" d={d} stroke="var(--brand-node)" strokeWidth="1.6" strokeDasharray="9 170" strokeDashoffset={random() * 170}/>
      {dot(u, v, depth * .59)}
    </g>);
    if (depth > 1) for (const side of [-1, 1]) branch(u, v, dx * .46 + side * (16 + random() * 59), 15 + random() * 36, depth - 1);
  }
  for (const x of [411, 514, 615, 680]) branch(x, 2, random() * 89 - 47, 49 + random() * 18, 4);

  const points: [number, number, number][] = [];
  const mesh = [], lights = [];
  for (let i = 0; i < 425; i++) {
    const z = 1 - 2 * (i + .5) / 425, angle = 2.39996 * i;
    const radius = Math.sqrt(1 - z * z) * (140 + random() * 27);
    const x = radius * Math.cos(angle), y = radius * Math.sin(angle);
    if (y > -40) continue;
    let path = "";
    for (const [u, v, w] of points) {
      if (Math.hypot(u - x, v - y, (w - z) * 150) < 42) path += `M${u} ${v}L${x} ${y}`;
    }
    points.push([x, y, z]);
    mesh.push(<path key={i} d={path} opacity={.24 + .18 * z}/>);
    lights.push(<g key={i}>{dot(x, y, random() ** 5 * 2.3 + .47)}</g>);
  }
  return <>
    <svg className="product-roots" viewBox="0 0 728 200" preserveAspectRatio="none" aria-hidden="true" fill="none">{roots}</svg>
    <svg className="product-orb" viewBox="-200 -200 400 400" aria-hidden="true">
      <g stroke="var(--brand-land)" strokeWidth=".65" fill="none">
        {mesh}
        {Array.from({ length: 17 }, (_, i) => <ellipse key={i} rx={166 + random() * 25} ry={26 + random() * 113} transform={`rotate(${i * 37})`} opacity=".32"/>)}
      </g>
      {lights}
    </svg>
  </>;
}

function HomeHero({ explore }: { explore: () => void }) {
  const [preview] = useState(networkPreview);
  return <section className="agent-opening" id="reference-content" aria-labelledby="home-title">
    <div className="agent-sky">
      <Forest />
      <div className="home-hero-copy">
        <Heading as="h1" id="home-title"><small>Mycellios</small> Agent</Heading>
        <Text className="home-hero-lede">Meet your Mico, a personal AI that works with your files, tools and ideas.</Text>
        <div className="agent-product-actions home-hero-actions">
          <AgentDownloadAction />
          <Link href={AGENT_URL} variant="secondary" size="xl" className="agent-product-browser"><ArrowUpRight size={16} aria-hidden="true" />Open in browser</Link>
        </div>
        <div className="home-hero-note">Free to start · <Link href="/changelog">Latest updates ↗</Link></div>
        <SetupPrompt product="Agent" />
      </div>
    </div>
    <div className="product-depth">{preview}</div>
    <Button className="product-engine" variant="secondary" onPointerEnter={preloadEngine} onFocus={preloadEngine} onClick={explore}>
      Explore Engine <ArrowDown aria-hidden="true" />
    </Button>
  </section>;
}

function ProductStage() {
  return <section className="home-product" id="examples" aria-labelledby="home-product-title">
    <picture>
      <source media="(max-width: 650px)" srcSet="/assets/landing/mission-forest-mobile.webp" />
      <img className="mission-forest" src="/assets/landing/mission-forest.webp" loading="lazy" alt="" />
    </picture>
    <div className="home-shell home-product-head">
      <Heading as="h2" id="home-product-title">Micos at work.</Heading>
    </div>
    <video
      id="agent"
      className="home-product-video"
      aria-label="Mycellios Agent video"
      controls
      playsInline
      preload="none"
      poster="/assets/landing/micos-at-work.webp"
      src="/assets/landing/micos-at-work.mp4"
    />
  </section>;
}

const MICO_TONES = ["planning", "research", "writing", "mico"] as const;

function TaskMarquee() {
  const row = TASKS.map((task, index) => <span key={task} className="home-marquee-item" data-mico={MICO_TONES[index % MICO_TONES.length]}><i />{task}</span>);
  return <section className="home-marquee" aria-label="Examples of work for a Mico">
    <div className="home-marquee-track"><div>{row}</div><div aria-hidden="true">{row}</div></div>
  </section>;
}

const LAUNCH_TEAM = [
  ["research", "Research", "I found the same request in three trail reports. Hikers want maps that work without a signal."],
  ["planning", "Planning", "I put the benefit first, then gave hikers one thing to do before leaving home."],
  ["writing", "Review", "I caught a missing step. Hikers need to tap Download while they’re still online."],
] as const;

function TrailNotes() {
  return <div className="trail-notes" aria-hidden="true">
    <svg className="trail-thread" viewBox="0 0 600 410" aria-hidden="true">
      <path d="M2 349C104 280 2 114 98 164S12 258 43 130S237 67 267 41S260 1 243 21S323 105 464 55S611 111 553 163S545 211 591 238" />
      <path d="M574 239l18 1-4-17M26 100l-12-9m20 2-3-16m13 14 10-9" />
    </svg>
    <div className="trail-feedback">“Lost signal at the ridge. Can I save <mark>offline maps?</mark>”
      <svg viewBox="0 0 130 14"><path d="M2 10 Q55 0 126 5 Q65 5 17 12" /></svg>
    </div>
    <div className="trail-map">
      <svg viewBox="0 0 180 110">
        <path fill="#a8c8a5" stroke="none" d="M0 80Q25 60 32 25T106 0H0ZM180 40Q130 30 110 70T50 110H180Z" />
        {[0, 12, 24, 36].map(y => <path key={y} transform={`translate(0 ${y})`} stroke="#799c77" strokeWidth=".9" d="M-10 65C50 67 34 0 96 4S150 40 196 10" />)}
        <path d="M26 85Q97 90 68 62T139 30" stroke="#a4472c" strokeWidth="3" strokeDasharray="4 6" />
        <circle cx="26" cy="85" r="5" fill="#fff" /><path d="m134 23 12 13m0-13-12 13M79 29l11-17 13 17H79l-12-13-10 13h22" />
      </svg>
    </div>
    <div className="trail-list"><span>✓ &nbsp; Audience</span><span>✓ &nbsp; Subject</span><strong>+ Download!</strong></div>
  </div>;
}

function LaunchDesk() {
  const [role, setRole] = useState(0);
  const [revised, setRevised] = useState(false);
  const [approved, setApproved] = useState(false);
  return <section id="features" className="home-launch" aria-labelledby="home-features-title">
    <div className="home-shell launch-layout">
      <div>
        <Kicker>Three Micos, one project</Kicker>
        <Heading as="h2" id="home-features-title">From scattered notes to a launch email.</Heading>
        <div className="launch-roles" role="group" aria-label="Explore each Mico’s work">
          {LAUNCH_TEAM.map(([name, label], index) => <Button key={name} variant="ghost" aria-pressed={role === index} onClick={() => setRole(index)}>
            <MicoAvatar name={name} /><span>{label}</span>
          </Button>)}
        </div>
        <div aria-live="polite"><Text key={role} className="launch-quote">{(LAUNCH_TEAM[role] ?? LAUNCH_TEAM[0])[2]}</Text></div>
      </div>
      <div className="launch-desk" data-role={role}>
        <TrailNotes />
        <Card className="launch-letter">
          <div className="letter-meta"><Mail size={17} aria-hidden="true" /><span role="status">{approved ? "Approved" : revised ? "Revised draft" : "Launch draft"}</span>
            <Button variant="ghost" onClick={() => { setApproved(false); setRevised(false); setRole(0); }}><RotateCcw size={14} aria-hidden="true" />Reset</Button>
          </div>
          <div key={role + Number(revised) * 3} className="letter-copy">
            <Heading as="h3">{revised ? "Save your map before you hike" : "No signal? Keep hiking."}</Heading>
            <Text>Hi trail friends,</Text>
            <Text>Head beyond cell coverage with <mark>offline maps</mark>. Your trail stays on screen, even on the far side of the ridge.</Text>
            <Text>{revised ? <>Before you go, connect to Wi-Fi, open your trail and <mark>tap Download</mark>. Look for the green check.</> : <>While you’re online, open your trail and <mark>tap Download</mark>.</>}</Text>
          </div>
          <div className="letter-actions">
            <Button variant="primary" aria-disabled={approved} onClick={() => { if (!approved) setApproved(true); }}><Check size={16} aria-hidden="true" />{approved ? "Approved" : "Approve"}</Button>
            <Button variant="secondary" onClick={() => { setApproved(false); setRevised(!revised); }}>{revised ? "Restore original" : "Ask for a change"}</Button>
          </div>
        </Card>
        <small>Interactive example. Nothing is sent.</small>
      </div>
    </div>
  </section>;
}

const DAY = [
  ["09:00", "Morning brief", "Three hikers asked for offline maps. Your Mico puts their questions at the top of your brief."],
  ["12:00", "Desktop to browser", "Open your Desktop draft in the browser and add the steps for downloading a map."],
  ["18:00", "Daily recap", "Your Mico flags one last check for tomorrow. Try the map in airplane mode."],
] as const;

function DayPlaceholder() {
  return <div className="day-dial" aria-hidden="true"><MicoAvatar /></div>;
}

const DayDial = lazy(() => import("./DayLandscape").catch(() => ({ default: DayPlaceholder })));
const ModelArtifact = lazy(() => import("./DayLandscape").then(module => ({ default: module.ModelArtifact }))
  .catch(() => ({ default: () => <span className="choice-art" aria-hidden="true" /> })));

function useSceneStage() {
  const scene = useRef<HTMLElement>(null);
  const [stage, setStage] = useState(0);
  const [manual, setManual] = useState(false);
  useEffect(() => {
    const element = scene.current!;
    const follow = (event: Event) => {
      setManual(false);
      setStage((event as CustomEvent<number>).detail);
    };
    element.addEventListener("home-stage", follow);
    return () => element.removeEventListener("home-stage", follow);
  }, []);
  function select(index: number) {
    scene.current!.dataset.manual = "true";
    setManual(true);
    setStage(index);
  }
  return { scene, stage, select, live: manual ? "polite" as const : "off" as const };
}

function MicoDay() {
  const { scene, stage: slot, select: setSlot, live } = useSceneStage();
  return <section ref={scene} id="mico-day" className="home-day" data-slot={slot} aria-labelledby="home-steps-title">
    <Heading as="h2" id="home-steps-title">A day with your Mico.</Heading>
    <div className="day-scene">
      <Suspense fallback={<DayPlaceholder />}><DayDial time={(DAY[slot] ?? DAY[0])[0]} /></Suspense>
    </div>
    <div className="day-track" role="group" aria-label="Choose a time of day">
      {DAY.map(([time, title], index) => <Button key={time} variant="ghost" aria-pressed={slot === index} onClick={() => setSlot(index)}>
        <time>{time}</time><span>{title}</span>
      </Button>)}
    </div>
    <div aria-live={live}><Text>{(DAY[slot] ?? DAY[0])[2]}</Text></div>
  </section>;
}

const MicoChat = lazy(() => import("./MicoChat"));

const MODEL_ROUTES = [
  ["Your provider", "Connect your own API key to use a model you already pay for.", "M600 0C600 95 200 48 200 180"],
  ["Local model", "Point your Mico at a compatible model running on your computer.", "M600 0C600 65 600 115 600 180"],
  ["Mycellios network", "Use shared computing power without setting up a model on your device.", "M600 0C600 95 1000 48 1000 180"],
] as const;

function ModelChoice() {
  const { scene, stage: route, select: setRoute, live } = useSceneStage();
  const [, detail, thread] = MODEL_ROUTES[route] ?? MODEL_ROUTES[0];
  return <section ref={scene} id="model-choice" className="home-choice" data-route={route} aria-labelledby="home-choice-title">
    <Heading as="h2" id="home-choice-title">Your model, your choice.</Heading>
    <div className="choice-studio">
      <div className="choice-thread" aria-hidden="true">
        <img src="/assets/brand/favicon.png" alt="" width="36" height="36" />
        <svg viewBox="0 0 1200 180" preserveAspectRatio="none" fill="none">
          <path key={route} d={thread} pathLength="1" stroke="currentColor" vectorEffect="non-scaling-stroke" />
        </svg>
      </div>
      <div className="choice-layout" role="group" aria-label="Choose a model connection">
        {MODEL_ROUTES.map(([label], index) => <Button key={label} variant="ghost" aria-pressed={route === index} onClick={() => setRoute(index)}>
          <Suspense fallback={<span className="choice-art" aria-hidden="true" />}><ModelArtifact index={index} /></Suspense>
          <span>{label}</span>
        </Button>)}
      </div>
      <div aria-live={live}><Text>{detail}</Text></div>
    </div>
  </section>;
}

const PeerStream = lazy(() => import("./PeerStream").catch(() => ({ default: () => <></> })));

function EnginePeers() {
  return <section id="mycelium" className="engine-peers" aria-labelledby="peer-heading">
    <div id="network" className="home-shell">
      <Kicker>Share your computing power</Kicker>
      <Heading as="h2" id="peer-heading">Join the network.</Heading>
      <Text>Connect your computer and earn Credits for verified work.</Text>
      <div className="engine-links">
        <Link variant="primary" size="xl" href="/earn">Connect your device <ArrowRight size={16} /></Link>
        <Link href="/network">Explore the network <ArrowUpRight size={16} /></Link>
      </div>
    </div>
    <div className="peer-stage">
      <Suspense fallback={null}><PeerStream /></Suspense>
    </div>
  </section>;
}

const networkSetupPrompt = "Help me set up sharing spare computing power on this device with Mycellios. Start in the browser at https://www.mycellios.com/agent. Let me sign in privately, then open Earn credits and check device compatibility. Never ask for or handle passwords, codes, keys or other secrets. Desktop is optional: if needed, show me https://www.mycellios.com/downloads/desktop and ask before installing anything. Do not spend Credits or incur any charges. Stop before starting contribution. Only I will press Play. Show me how to pause and how to verify Credits for completed, verified work in my wallet.";

function NetworkBand() {
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle");
  async function copySetup() {
    try {
      await navigator.clipboard.writeText(networkSetupPrompt);
      setStatus("copied");
    } catch {
      setStatus("manual");
    }
  }

  return <section className="home-band" id="network" aria-labelledby="home-network-title">
    <span id="join-network" aria-hidden="true" />
    <div className="home-shell home-band-inner">
      <div>
        <Kicker>The Mycellios network</Kicker>
        <Heading as="h2" id="home-network-title">Share your power.<br />Earn AI Credits.</Heading>
      </div>
      <div className="home-band-copy">
        <Text>Share spare computing power for AI tasks. Earn Credits for verified work and spend them with your Micos.</Text>
        <div className="home-band-actions">
          <Button variant="primary" size="xl" onClick={copySetup}>
            {status === "copied" ? <Check size={17} aria-hidden="true" /> : <Copy size={17} aria-hidden="true" />}
            <span aria-live="polite">{status === "copied" ? "Copied" : "Copy setup prompt"}</span>
          </Button>
          <small>Paste into your AI agent. You decide when to start.</small>
          {status === "manual" && <div role="status">
            Select and copy this prompt manually.
            <code>{networkSetupPrompt}</code>
          </div>}
        </div>
      </div>
    </div>
    <HomeNetworkMesh />
  </section>;
}

function Questions() {
  return <section className="home-section home-shell home-faq" id="questions" aria-labelledby="home-faq-title">
    <div className="home-section-head"><Kicker>Questions</Kicker><Heading as="h2" id="home-faq-title">Good to know.</Heading></div>
    <div className="home-faq-list">{QUESTIONS.map(item => <Disclosure key={item.q} className="home-faq-item"><DisclosureSummary>{item.q}<span className="home-faq-sign" aria-hidden="true"><i /><i /></span></DisclosureSummary><div className="home-faq-answer"><Text>{item.a}</Text></div></Disclosure>)}</div>
  </section>;
}

function ClosingCta() {
  return <section className="home-shell home-cta" aria-labelledby="home-cta-title">
    <span className="home-giant" aria-hidden="true">Grow with us.</span>
    <div id="start" className="home-cta-card">
      <div className="home-cta-art">
        <img src="/assets/landing/team-map.webp" width="1200" height="900" loading="lazy" alt="Three Micos studying a map together in a forest at dusk" />
        {/* Trace the fur in the original image coordinates, leaving eyes and parchment clear. */}
        <svg viewBox="0 0 1200 900" aria-hidden="true" fillRule="evenodd">
          <path fill="#2f5fe0" opacity=".36" d="M191 344 C191 280 281 251 316 318 C329 349 358 350 370 319 C397 255 486 274 484 344 Q483 379 444 393 Q410 405 421 447 C435 501 404 515 344 515 C280 516 257 498 266 450 Q276 409 234 398 Q191 385 191 344 Z M322 422 a8.5 8.5 0 0 1 17 0 v19 a8.5 8.5 0 0 1 -17 0 Z M362 422 a8 8 0 0 1 16 0 v19 a8 8 0 0 1 -16 0 Z" />
          <path fill="#ffc400" opacity=".23" d="M491 437 C491 379 541 333 592 324 C628 317 643 319 648 288 C656 244 723 241 737 283 C748 317 724 338 700 339 Q673 342 695 376 C742 441 715 498 660 501 C626 505 572 504 546 500 Q491 493 491 437 Z M584 413 a8.5 8.5 0 0 1 17 0 v20 a8.5 8.5 0 0 1 -17 0 Z M623 413 a8.5 8.5 0 0 1 17 0 v20 a8.5 8.5 0 0 1 -17 0 Z" />
          <path fill="#df3040" opacity=".32" d="M774 446 C777 422 798 383 811 345 C837 282 898 286 933 332 C967 375 1021 399 1021 456 Q1021 496 984 509 Q956 486 932 516 C901 519 829 514 799 502 Q769 488 774 446 Z M864 425 a8.5 8.5 0 0 1 17 0 v19 a8.5 8.5 0 0 1 -17 0 Z M902 426 a8.5 8.5 0 0 1 17 0 v20 a8.5 8.5 0 0 1 -17 0 Z" />
        </svg>
      </div>
      <div className="home-cta-copy">
        <Heading as="h2" id="home-cta-title">Start with a Mico today.</Heading>
        <Text>Download the app or open Agent in your browser. Your projects, your models, your pace.</Text>
        <div className="agent-product-actions"><AgentDownloadAction /><Link href={AGENT_URL} variant="secondary" size="xl" className="agent-product-browser"><ArrowUpRight size={16} aria-hidden="true" />Open in browser</Link></div>
      </div>
    </div>
  </section>;
}

function useScrolled() {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 8);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);
  return scrolled;
}

function engineSelected() {
  return typeof window !== "undefined" && (["#engine-uses", "#engine", "#shared-model", "#build-api", "#engine-models", "#mycelium", "#engine-questions"].includes(location.hash) || new URLSearchParams(location.search).get("product") === "engine");
}

export function HomeLanding() {
  const [engine, setEngine] = useState(engineSelected);
  const [opening, setOpening] = useState<typeof import("./EngineOpening")>();
  const EngineOpening = opening?.default ?? LazyEngineOpening;
  useEffect(() => {
    const sync = () => setEngine(engineSelected());
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  const switching = useRef(false);
  function choose(next: boolean) {
    if (next === engine || switching.current) return;
    const url = new URL(location.href);
    url.hash = "";
    if (next) url.searchParams.set("product", "engine");
    else url.searchParams.delete("product");
    history.pushState(null, "", url);

    const show = (loaded?: typeof opening) => {
      if (engineSelected() !== next) return;
      flushSync(() => {
        if (loaded) setOpening(loaded);
        setEngine(next);
      });
      const target = root.current?.querySelector<HTMLElement>(next ? ".product-agent" : ".product-engine");
      target?.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: "instant" });
      // The browser can finish restoring the focused control on the following frame.
      requestAnimationFrame(() => {
        if (target?.isConnected && target === document.activeElement && !location.hash && window.scrollY < 8) {
          window.scrollTo({ top: 0, behavior: "instant" });
        }
      });
    };
    if (typeof document.startViewTransition !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      show();
      return;
    }
    switching.current = true;
    const html = document.documentElement;
    html.dataset.homeTravel = next ? "down" : "up";
    const transition = document.startViewTransition(async () => {
      // Resolve the first lazy render before the browser captures the next scene.
      const loaded = next && !opening ? await loadEngineOpening().catch(() => undefined) : undefined;
      show(loaded);
    });
    void transition.finished.finally(() => {
      delete html.dataset.homeTravel;
      switching.current = false;
    });
  }
  const root = useRef<HTMLElement>(null);
  const scrolled = useScrolled();
  // On a direct visit the browser looks for the fragment before React mounts.
  useEffect(() => {
    const hash = window.location.hash;
    const id = hash === "#join-network" ? "network" : hash.slice(1);
    if (engine || !["features", "examples", "agent", "network", "mico-day", "mico-chat", "model-choice", "start"].includes(id)) return;
    let observer: MutationObserver | undefined;
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById(id);
      target?.scrollIntoView({ behavior: "instant" });
      // Live stats may mount above the network after the initial anchor jump.
      if (id !== "network" || !target || !root.current || root.current.querySelector(".home-live")) return;
      const anchorY = window.scrollY;
      observer = new MutationObserver(() => {
        if (!root.current?.querySelector(".home-live")) return;
        observer?.disconnect();
        if (window.scrollY === anchorY && location.hash === hash) target.scrollIntoView({ behavior: "instant" });
      });
      observer.observe(root.current, { childList: true });
    });
    return () => { cancelAnimationFrame(frame); observer?.disconnect(); };
  }, [engine]);
  useEffect(() => { void import("../seo").then(module => module.applySeoMetadata("/")); }, []);
  useEffect(() => {
    let active = true, destroy: (() => void) | undefined;
    void loadAfterFirstPaint(() => import("./home-motion")).then(({ animateHome }) => {
      if (active && root.current) destroy = animateHome(root.current);
    }).catch(() => { /* The complete page stays visible without motion. */ });
    return () => { active = false; destroy?.(); };
  }, [engine]);
  return <main ref={root} className={`mycellios-reference home${engine ? " is-engine" : ""}`} id="reference-top" data-ambient-running="true" data-qa="home">
    <Link className="assembly-skip" href="#reference-content">Skip to content</Link>
    <div className="home-header" data-scrolled={scrolled}>{engine ? <MarketingHeader tone="dark" /> : <MarketingHeader />}</div>
    {engine && <div id="reference-content" className="agent-return">
      <Forest slice />
      <Button className="product-agent" variant="secondary" onClick={() => choose(false)}>
        <ArrowUp aria-hidden="true" /> Back to Agent
      </Button>
    </div>}
    {engine ? <Suspense fallback={<div className="opening-loading" aria-busy="true" />}>
      <EngineOpening prompt={<SetupPrompt product="Engine" />}>
        <HomeLiveStats engine />
        <EnginePeers />
      </EngineOpening>
    </Suspense> : <>
      <HomeHero explore={() => choose(true)} />
      <ProductStage />
      <TaskMarquee />
      <LaunchDesk />
      <MicoDay />
      <section id="mico-chat" className="mico-chat" aria-labelledby="mico-chat-title">
        <Heading as="h2" id="mico-chat-title">One chat. Everything in it.</Heading>
        <Text>Pick a Mico to see how it brings your files, apps and the web together.</Text>
        <div className="mc-window">
          <Suspense fallback={<span aria-busy="true">Loading example…</span>}><MicoChat /></Suspense>
        </div>
        <Text as="small">Demo only. No apps are connected.</Text>
      </section>
      <ModelChoice />
      <HomeLiveStats />
      <NetworkBand />
      <Questions />
    </>}
    <div className="home-end">
      <div className="home-end-pull">
        {!engine && <ClosingCta />}
        <MarketingFooter />
        {!engine && <div className="home-undergrowth" aria-hidden="true">
          <MicoAvatar name="research" /><MicoAvatar /><MicoAvatar name="planning" />
          {Array.from({ length: 16 }, (_, i) => <i key={i} />)}
        </div>}
      </div>
    </div>
  </main>;
}
