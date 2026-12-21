import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, Check, CalendarClock, Cpu, FileText, Globe2, KeyRound, Laptop, Plug, ShieldCheck, Sparkles } from "lucide-react";
import { Button, Card, Disclosure, DisclosureSummary, Heading, Link, Text } from "../ui/primitives";
import { MarketingHeader, MarketingFooter } from "./MarketingHeader";
import { AGENT_URL } from "./AssemblageAgent";
import { AGENT_API_KEYS_URL } from "../../../src/contracts/agent-account-links";
import { AgentHeroDemo, MicoAvatar } from "./AgentHeroDemo";
import { AgentDownloadAction } from "./AgentDownloadAction";
import { ContributionEntry } from "./ContributionEntry";
import { HomeNetworkMesh } from "./HomeNetworkMesh";
import { HomeArtwork } from "./HomeArtwork";
import { HomeLiveStats } from "./HomeLiveStats";
import { HomeEngine } from "./HomeEngine";
import { loadAfterFirstPaint } from "./deferred-agent-motion";
import "./reference-landing.css";
import "./agent-product.css";
import "./home-landing.css";

const ApiCover = lazy(() => import("./FieldHero").then(module => ({ default: module.WorldCover })));
const ApiQuickStart = lazy(() => import("./ApiQuickStart"));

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

function HomeHero() {
  const print = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("art") === "network";
  return <section className="home-hero home-shell" id="reference-content" aria-labelledby="home-title">
    <div className="home-hero-copy">
      <Link className="home-pill" href="/changelog"><span>New</span>Latest updates<ArrowRight size={13} aria-hidden="true" /></Link>
      <Heading as="h1" id="home-title" aria-label="AI agents that plan, research, write and grow with you.">
        <span aria-hidden="true">AI agents that<br /><VerbRotator /> <span className="home-tail">with you.</span></span>
      </Heading>
      <Text className="home-hero-lede">Micos are AI agents that research ideas, review notes and draft briefs. You choose the model and decide what they can access.</Text>
      <div className="agent-product-actions home-hero-actions">
        <AgentDownloadAction />
        <Link href={AGENT_URL} variant="secondary" size="xl" className="agent-product-browser"><ArrowUpRight size={16} aria-hidden="true" />Open in browser</Link>
      </div>
      <div className="home-hero-note">Desktop app or browser · Free to start</div>
    </div>
    {print ? <div className="home-hero-art">
      <HomeArtwork src="/assets/landing/network-fruiting.webp" width={1774} height={877} label="Concept artwork: computers joined by mycelium, with mushrooms growing from the network" />
      <Text as="small" className="home-hero-art-caption">Concept artwork · Move your cursor to see it in color</Text>
    </div> : <nav className="home-tours" aria-label="Explore Mycellios">
      <Link href="#examples"><MicoAvatar />Meet the Micos<ArrowRight size={16} aria-hidden="true" /></Link>
      <Link href="#engine">
        <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
          <path fill="#194838" d="M1 21 16 13 31 21 16 29Z" />
          <path fill="#459477" d="M1 16 16 8 31 16 16 24Z" />
          <path fill="#a3d2a8" d="M1 11 16 3 31 11 16 19Z" />
        </svg>
        Explore Engine<ArrowRight size={16} aria-hidden="true" /></Link>
    </nav>}
  </section>;
}

function PeekingMico() {
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = root.current;
    if (!element || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    const move = (event: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = element.getBoundingClientRect();
        const dx = event.clientX - (rect.left + rect.width / 2), dy = event.clientY - (rect.top + rect.height / 2);
        const distance = Math.hypot(dx, dy) || 1, reach = Math.min(1, distance / 400);
        element.style.setProperty("--mico-look-x", `${(dx / distance) * 2.6 * reach}px`);
        element.style.setProperty("--mico-look-y", `${(dy / distance) * 2.2 * reach}px`);
      });
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => { cancelAnimationFrame(frame); window.removeEventListener("pointermove", move); };
  }, []);
  return <span ref={root} className="home-peek" aria-hidden="true"><MicoAvatar name="mico" /></span>;
}

const LaunchMission = lazy(() => import("./LaunchMission"));
const DEMO_TASKS = ["Create a Mico", "Review a project", "Research an idea", "Write a brief"];

function ProductStage() {
  const [selected, setSelected] = useState(-1);
  return <section className="home-product" id="examples" aria-labelledby="home-product-title" data-home-band>
    <picture>
      <source media="(max-width: 650px)" srcSet="/assets/landing/mission-forest-mobile.webp" />
      <img className="mission-forest" src="/assets/landing/mission-forest.webp" loading="lazy" alt="" />
    </picture>
    <div className="home-shell home-product-head" data-reveal>
      <Kicker>Mycellios Agent</Kicker>
      <Heading as="h2" id="home-product-title">See the Micos at work.</Heading>
      <div className="home-examples" role="group" aria-label="Choose an example task">
        <Button variant="ghost" aria-pressed={selected === -1} aria-controls="agent" onClick={() => setSelected(-1)}><Sparkles size={15} aria-hidden="true" />Plan a launch</Button>
        {DEMO_TASKS.map((task, index) => <Button key={task} variant="ghost" aria-pressed={selected === index} aria-controls="agent" onClick={() => setSelected(index)}>{task}</Button>)}
      </div>
    </div>
    <div className="home-stage-wrap">
      <div className="agent-product-stage home-stage" id="agent" data-home-stage>
        <PeekingMico />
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

const MyceliumPrint = lazy(() => import("./MyceliumPrint"));

function Mycelium() {
  return <section className="home-shell home-mycelium" id="mycelium" aria-labelledby="mycelium-title">
    <div className="mycelium-intro">
      <div>
        <Kicker>The Mycellios network</Kicker>
        <Heading as="h2" id="mycelium-title">Many devices.<br />One living network.</Heading>
      </div>
      <Text>Like mycelium beneath a forest, Mycellios connects computers so they can share the work of running AI. People who contribute earn Credits for verified tasks.</Text>
    </div>
    <Suspense fallback={<div className="mycelium-space" />}><MyceliumPrint /></Suspense>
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

function DeveloperSection() {
  return <section className="home-section home-shell home-dev" id="build-api" aria-labelledby="home-dev-title">
    <div className="home-dev-copy">
      <Suspense fallback={<div className="home-api-placeholder" />}>
        <ApiCover src="/assets/landing/worlds/api.webp" lazy />
      </Suspense>
      <Kicker>For developers</Kicker>
      <Heading as="h2" id="home-dev-title">Build with<br />the API.</Heading>
      <Text>One OpenAI-compatible endpoint. Keep your tools and clients, backed by an open compute network.</Text>
      <ol className="home-dev-steps">
        <li><span>1</span><div>Choose an available chat model in <Link href="/stats">Stats</Link>.</div></li>
        <li><span>2</span><div>Create a key in <Link href={AGENT_API_KEYS_URL}>API keys</Link>.</div></li>
        <li><span>3</span><div>Add the endpoint to your client and send a request.</div></li>
      </ol>
      <Link className="home-band-link" href="/docs">Read the docs<ArrowUpRight size={15} aria-hidden="true" /></Link>
    </div>
    <div className="home-dev-code"><Suspense fallback={<div className="home-dev-fallback"><Heading as="h3">Your first request</Heading><Link href="/docs">Open the API quickstart</Link></div>}><ApiQuickStart /></Suspense></div>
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

export function HomeLanding() {
  const root = useRef<HTMLElement>(null);
  const scrolled = useScrolled();
  // On a direct visit the browser looks for the fragment before React mounts.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id !== "build-api" && id !== "engine" && id !== "examples" && id !== "mycelium") return;
    const frame = requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: "instant" }));
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => { void import("../seo").then(module => module.applySeoMetadata("/")); }, []);
  useEffect(() => {
    let active = true, destroy: (() => void) | undefined;
    void loadAfterFirstPaint(() => import("./home-motion")).then(({ animateHome }) => {
      if (active && root.current) destroy = animateHome(root.current);
    }).catch(() => { /* The complete page stays visible without motion. */ });
    return () => { active = false; destroy?.(); };
  }, []);
  return <main ref={root} className="mycellios-reference home" id="reference-top" data-ambient-running="true" data-qa="home">
    <Link className="assembly-skip" href="#reference-content">Skip to content</Link>
    <div className="home-header" data-scrolled={scrolled}><MarketingHeader /></div>
    <HomeHero />
    <ProductStage />
    <TaskMarquee />
    <HomeEngine />
    <HomeLiveStats />
    <Mycelium />
    <FeatureBento />
    <HowItWorks />
    <NetworkBand />
    <ContributionEntry />
    <DeveloperSection />
    <Questions />
    <ClosingCta />
    <MarketingFooter />
  </main>;
}
