import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowLeft, ArrowRight, ArrowUpRight, Check, CircleCheck, Copy, CalendarClock, Cpu, FileText, Globe2, KeyRound, Laptop, Plug, ShieldCheck, Sparkles } from "lucide-react";
import { Button, Card, Disclosure, DisclosureSummary, Heading, Link, Text } from "../ui/primitives";
import { MarketingHeader, MarketingFooter } from "./MarketingHeader";
import { AGENT_URL } from "./AssemblageAgent";
import { AgentHeroDemo, MicoAvatar } from "./AgentHeroDemo";
import { AgentDownloadAction } from "./AgentDownloadAction";
import { ContributionEntry } from "./ContributionEntry";
import { HomeNetworkMesh } from "./HomeNetworkMesh";
import { HomeLiveStats } from "./HomeLiveStats";
import { loadAfterFirstPaint } from "./deferred-agent-motion";
import "./reference-landing.css";
import "./agent-product.css";
import "./home-landing.css";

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

const ignorePlayback = () => {};

/** Each rotating verb belongs to one Mico and takes its color. */
const VERBS = [["research", "research"], ["plan", "planning"], ["write", "writing"], ["grow", "mico"]] as const;

function useReducedMotionPreference() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return reduced;
}

function VerbRotator() {
  const [index, setIndex] = useState(0);
  const reduced = useReducedMotionPreference();
  useEffect(() => {
    if (reduced) return;
    const timer = window.setInterval(() => { if (!document.hidden) setIndex(value => (value + 1) % VERBS.length); }, 2400);
    return () => window.clearInterval(timer);
  }, [reduced]);
  const [verb, mico] = VERBS[index]!;
  return <span className="home-verb" data-mico={mico} key={verb}><MicoAvatar name={mico} />{verb}</span>;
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

function HomeHero() {
  return <section className="home-hero home-shell" aria-labelledby="home-title">
    <div className="home-hero-copy">
      <Heading as="h1" id="home-title" aria-label="AI agents that plan, research, write and grow with you.">
        <span aria-hidden="true">AI agents that<br /><VerbRotator /> <span className="home-tail">with you.</span></span>
      </Heading>
      <Text className="home-hero-lede">Micos are AI agents that research ideas, review notes and draft briefs. You choose the model and decide what they can access.</Text>
      <div className="agent-product-actions home-hero-actions">
        <AgentDownloadAction />
        <Link href={AGENT_URL} variant="secondary" size="xl" className="agent-product-browser"><ArrowUpRight size={16} aria-hidden="true" />Open in browser</Link>
      </div>
      <div className="home-hero-note">Free to start · <Link href="/changelog">Latest updates ↗</Link></div>
    </div>
    <SetupPrompt product="Agent" />
  </section>;
}


const LaunchMission = lazy(() => import("./LaunchMission"));
const DEMO_TASKS = ["Create a Mico", "Review a project", "Research an idea", "Write a brief"];

function ProductStage() {
  const [selected, setSelected] = useState(-1);
  return <section className="home-product" id="examples" aria-labelledby="home-product-title">
    <picture>
      <source media="(max-width: 650px)" srcSet="/assets/landing/mission-forest-mobile.webp" />
      <img className="mission-forest" src="/assets/landing/mission-forest.webp" loading="lazy" alt="" />
    </picture>
    <div className="home-shell home-product-head">
      <Heading as="h2" id="home-product-title">Micos at work.</Heading>
      <div className="home-examples" role="group" aria-label="Choose an example task">
        <Button variant="ghost" aria-pressed={selected === -1} aria-controls="agent" onClick={() => setSelected(-1)}><Sparkles size={15} aria-hidden="true" />Plan a launch</Button>
        {DEMO_TASKS.map((task, index) => <Button key={task} variant="ghost" aria-pressed={selected === index} aria-controls="agent" onClick={() => setSelected(index)}>{task}</Button>)}
      </div>
    </div>
    <div className="home-stage-wrap">
      <div className="agent-product-stage home-stage" id="agent">
        {selected === -1
          ? <Suspense fallback={<div className="mission-loading" />}><LaunchMission /></Suspense>
          : <AgentHeroDemo selection={{ selected, setSelected }} onPlaybackChange={ignorePlayback} />}
      </div>
    </div>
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
  ["research", "Research", "Spots requests for offline maps in user feedback."],
  ["planning", "Planning", "Outlines a launch email for hikers."],
  ["writing", "Review", "Flags a missing step in the download instructions."],
] as const;

function ProjectTeam() {
  return <div className="home-team" data-reveal>
    <div className="home-section-head">
      <Kicker>Mycellios Agent</Kicker>
      <Heading as="h2" id="home-features-title">One project.<br /> Three Micos.</Heading>
      <Text>For a hiking app launch, three Micos work from the same brief. You decide what to send.</Text>
    </div>
    <img className="home-team-art" src="/assets/landing/team-map.webp" width={1200} height={900}
      alt="Three Micos gathered around a trail map in a forest library" loading="lazy" decoding="async" />
    <ol className="home-team-roles">
      {LAUNCH_TEAM.map(([name, role, example]) => <li key={name}>
        <MicoAvatar name={name} />
        <div><Heading as="h3">{role}</Heading><Text>{example}</Text></div>
      </li>)}
    </ol>
  </div>;
}

function ModelsVisual() {
  return <div className="home-viz home-viz-models" aria-hidden="true">
    <span className="home-models-highlight" />
    {([[KeyRound, "Your provider", "A connection you configure"], [Laptop, "Local model", "A compatible endpoint"], [Globe2, "Mycellios network", "Shared network capacity"]] as const).map(([Icon, title, detail]) => <div key={title} className="home-models-row"><Icon size={16} /><span><strong>{title}</strong><small>{detail}</small></span></div>)}
  </div>;
}

function RoutineVisual() {
  return <div className="home-viz home-viz-routine" aria-hidden="true">
    <div className="home-routine-head"><CalendarClock size={15} /><strong>Morning brief</strong><span>09:00</span></div>
    <div className="home-routine-days">{["Mon", "Tue", "Wed", "Thu", "Fri"].map((day, index) => <span key={day} style={{ ["--i" as string]: index }}><small>{day}</small><i /></span>)}</div>
  </div>;
}

function ApprovalVisual() {
  return <div className="home-viz home-viz-approval" aria-hidden="true">
    <div className="home-approval-card"><span className="home-approval-title"><ShieldCheck size={15} />Read README.md</span><small>Use the notes attached to this project.</small>
      <span className="home-approval-actions"><span>Deny</span><span className="home-approval-allow">Allow once</span></span>
      <span className="home-approval-done"><Check size={13} />Allowed once</span>
    </div>
    <svg className="home-approval-cursor" viewBox="0 0 24 24"><path d="M4 3l7.5 17 2.2-6.8L20.5 11z" /></svg>
  </div>;
}

function SurfacesVisual() {
  return <div className="home-viz home-viz-surfaces" aria-hidden="true">
    <div className="home-surface-window"><span className="home-surface-bar"><i /><i /><i /></span><span className="home-surface-body"><MicoAvatar name="mico" /><span><i /><i /></span></span></div>
    <div className="home-surface-window home-surface-browser"><span className="home-surface-bar"><i /><i /><i /><em>mycellios.com/agent</em></span><span className="home-surface-body"><MicoAvatar name="planning" /><span><i /><i /></span></span></div>
  </div>;
}

function FeatureBento() {
  return <section className="home-section home-shell" id="features" aria-labelledby="home-features-title">
    <ProjectTeam />
    <div className="home-bento">
      <Card className="home-card" data-tone="amber" data-reveal><ModelsVisual /><div className="home-card-copy"><Heading as="h3">Your model, your choice.</Heading><Text>Bring a provider, run a local model or use the network.</Text></div></Card>
      <Card className="home-card" data-tone="moss" data-reveal><ApprovalVisual /><div className="home-card-copy"><Heading as="h3">Approval comes first.</Heading><Text>Review what is shared and allow actions one at a time.</Text></div></Card>
      <Card className="home-card" data-tone="mint" data-reveal><RoutineVisual /><div className="home-card-copy"><Heading as="h3">Routines on your schedule.</Heading><Text>Give recurring work a goal and a time. Come back to a useful starting point.</Text></div></Card>
      <Card className="home-card" data-tone="rose" data-reveal><SurfacesVisual /><div className="home-card-copy"><Heading as="h3">Desktop or browser.</Heading><Text>Use the app on your computer or open Agent in any browser.</Text></div></Card>
    </div>
  </section>;
}


function GoalVisual() {
  return <div className="home-step-viz home-step-goal" aria-hidden="true">
    <div className="home-goal-input"><span className="home-goal-typed">Plan our launch for next month</span><span className="home-goal-send"><ArrowRight size={14} /></span></div>
    <div className="home-goal-reply"><MicoAvatar name="planning" /><span><strong>Here is a first plan.</strong><small>Three milestones, one owner each and a clear next step for Monday.</small></span></div>
  </div>;
}

function ContextVisual() {
  return <div className="home-step-viz home-step-context" aria-hidden="true">
    {["Launch notes.md", "Audience brief.pdf", "Budget.xlsx"].map((file, index) => <span key={file} className="home-context-file" style={{ ["--i" as string]: index }}><FileText size={14} />{file}<Check size={13} /></span>)}
    <span className="home-context-model"><Globe2 size={14} />Model connection<strong>Your choice</strong></span>
  </div>;
}

function ReviewVisual() {
  return <div className="home-step-viz home-step-review" aria-hidden="true">
    <div className="home-collab-doc"><span className="home-collab-file"><FileText size={12} />Launch plan.md</span><strong>Ready for your review.</strong>{["Shape the scope", "Build the full path", "Make room to learn"].map((item, index) => <span key={item} className="home-review-item" style={{ ["--i" as string]: index }}><Check size={13} />{item}</span>)}</div>
  </div>;
}

function HowItWorks() {
  const steps = [
    ["01", "Give it a goal", "Describe the outcome you want. A Mico turns it into a plan with a clear next step.", "lavender", GoalVisual],
    ["02", "Choose the context", "Attach notes and files and pick a model connection. Only what you share is used.", "amber", ContextVisual],
    ["03", "Review the result", "Approve actions as they come up and shape the draft before it moves forward.", "mint", ReviewVisual],
  ] as const;
  return <section className="home-section home-shell home-steps" aria-labelledby="home-steps-title">
    <div className="home-section-head" data-reveal><Kicker>How it works</Kicker><Heading as="h2" id="home-steps-title">From an idea to a plan<br /> you can act on.</Heading></div>
    <ol className="home-stack">{steps.map(([number, title, body, tone, Visual], index) => <li key={number} className="home-stack-card" data-tone={tone} data-home-stack style={{ ["--i" as string]: index }}>
      <div className="home-stack-copy"><span className="home-step-number">{number}</span><Heading as="h3">{title}</Heading><Text>{body}</Text></div>
      <Visual />
    </li>)}</ol>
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

function NetworkBand() {
  return <section className="home-band" id="network" aria-labelledby="home-network-title" data-home-band>
    <svg className="home-dots" aria-hidden="true"><defs><pattern id="home-dot-grid" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.1" /></pattern></defs><rect width="100%" height="100%" fill="url(#home-dot-grid)" /></svg>
    <div className="home-shell home-band-inner">
      <div className="home-band-copy" data-reveal>
        <Kicker>The Mycellios network</Kicker>
        <Heading as="h2" id="home-network-title">Share your power.<br /><span>Use AI for free.</span></Heading>
        <Text>Phones, laptops, desktop PCs and servers can join one shared network. Connect a device, complete verified work and earn Credits to use with your Micos.</Text>
        <div className="home-band-actions"><Link variant="primary" size="xl" href="#join-network">Connect your device<ArrowRight size={16} aria-hidden="true" /></Link><Link className="home-band-link" href="/earn">How earning works<ArrowUpRight size={15} aria-hidden="true" /></Link></div>
      </div>
      <div className="home-band-visual" data-reveal><HomeNetworkMesh /><Text as="small">Conceptual illustration of the network vision, not live network data.</Text></div>
    </div>
    <div className="home-shell home-band-steps">{([[Plug, "Connect a device", "Start from the browser or the desktop app."], [Cpu, "Complete verified work", "Your device serves AI requests the network can verify."], [Sparkles, "Earn Credits", "Credits go to your wallet to use with your Micos."]] as const).map(([Icon, title, body]) => <div key={title} data-reveal><Icon size={18} aria-hidden="true" /><Heading as="h3">{title}</Heading><Text>{body}</Text></div>)}</div>
  </section>;
}

function Questions() {
  return <section className="home-section home-shell home-faq" id="questions" aria-labelledby="home-faq-title">
    <div className="home-section-head" data-reveal><Kicker>Questions</Kicker><Heading as="h2" id="home-faq-title">Good to know.</Heading></div>
    <div className="home-faq-list" data-reveal>{QUESTIONS.map(item => <Disclosure key={item.q} className="home-faq-item"><DisclosureSummary>{item.q}<span className="home-faq-sign" aria-hidden="true"><i /><i /></span></DisclosureSummary><div className="home-faq-answer"><Text>{item.a}</Text></div></Disclosure>)}</div>
  </section>;
}

function ClosingCta() {
  return <section className="home-shell home-cta" aria-labelledby="home-cta-title">
    <span className="home-giant" aria-hidden="true" data-home-giant>Grow with us.</span>
    <div className="home-cta-card" data-reveal>
      <div className="home-cta-micos" aria-hidden="true">{(["research", "mico", "planning", "writing"] as const).map((name, index) => <span key={name} style={{ ["--i" as string]: index }}><MicoAvatar name={name} /></span>)}</div>
      <Heading as="h2" id="home-cta-title">Start with a Mico today.</Heading>
      <Text>Download the app or open Agent in your browser. Your projects, your models, your pace.</Text>
      <div className="agent-product-actions"><AgentDownloadAction /><Link href={AGENT_URL} variant="secondary" size="xl" className="agent-product-browser"><ArrowUpRight size={16} aria-hidden="true" />Open in browser</Link></div>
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
  return typeof window !== "undefined" && (["#engine-uses", "#engine", "#build-api", "#engine-models", "#mycelium", "#engine-questions"].includes(location.hash) || new URLSearchParams(location.search).get("product") === "engine");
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
  function choose(next: boolean) {
    if (next === engine) return;
    const url = new URL(location.href);
    url.hash = "";
    if (next) url.searchParams.set("product", "engine");
    else url.searchParams.delete("product");
    history.pushState(null, "", url);
    if (typeof document.startViewTransition === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      document.startViewTransition(async () => {
        // A first render through React.lazy would capture the Suspense placeholder.
        const loaded = next && !opening ? await loadEngineOpening().catch(() => undefined) : undefined;
        flushSync(() => {
          if (loaded) setOpening(loaded);
          setEngine(engineSelected());
        });
      });
    } else {
      setEngine(next);
    }
  }
  const root = useRef<HTMLElement>(null);
  const scrolled = useScrolled();
  // On a direct visit the browser looks for the fragment before React mounts.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (engine || (id !== "examples" && id !== "network")) return;
    const frame = requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: "instant" }));
    return () => cancelAnimationFrame(frame);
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
    <div className="product-switch" role="group" aria-label="Choose your product" id="reference-content">
      <Button className="product-agent" variant="secondary" aria-pressed={!engine} onClick={() => choose(false)}>
        <MicoAvatar /><span>Agent</span><small>Use AI agents</small>
        {engine ? <ArrowLeft className="product-arrow" aria-hidden="true" /> : <CircleCheck aria-hidden="true" />}
      </Button>
      <Button className="product-engine" onPointerEnter={preloadEngine} onFocus={preloadEngine} variant="secondary" aria-pressed={engine} onClick={() => choose(true)}>
        <Cpu size={30} aria-hidden="true" /><span>Engine</span><small>Explore distributed AI</small>
        {engine ? <CircleCheck aria-hidden="true" /> : <ArrowRight className="product-arrow" aria-hidden="true" />}
      </Button>
    </div>
    {engine ? <Suspense fallback={<div className="opening-loading" aria-busy="true" />}>
      <EngineOpening prompt={<SetupPrompt product="Engine" />}>
        <HomeLiveStats engine />
        <EnginePeers />
      </EngineOpening>
    </Suspense> : <>
      <HomeHero />
      <ProductStage />
      <TaskMarquee />
      <HomeLiveStats />
      <FeatureBento />
      <HowItWorks />
      <NetworkBand />
      <ContributionEntry />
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
