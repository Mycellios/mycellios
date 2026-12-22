import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown, ArrowUpRight, BadgeCheck, FileText,
  Monitor, Pause, Play, Search, Volume2,
} from "lucide-react";
import { Button, Disclosure, DisclosureSummary, Heading, Link, Text } from "../ui/primitives";
import { AGENT_URL } from "./AssemblageAgent";
import { HomeEngine } from "./HomeEngine";
import type { mountSwarm } from "./engine-swarm";
import "./engine-opening.css";

const SharedModel = lazy(() => import("./SharedModel").catch(() => ({ default: () => <></> })));

function Swarm() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const player = useRef<ReturnType<typeof mountSwarm>>(undefined);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    let active = true;
    void import("./engine-swarm").then(({ mountSwarm }) => {
      if (!active || !canvas.current) return;
      player.current = mountSwarm(canvas.current);
    }).catch(() => { /* The hero remains usable without the illustration. */ });
    return () => {
      active = false;
      player.current?.destroy();
      player.current = undefined;
    };
  }, []);
  function toggle() {
    if (!player.current) return;
    player.current.setPaused(!paused);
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
      <Text>Chat with AI, share your computer’s spare power, or do both.</Text>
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

function LighthousePrint() {
  const dots = useId();
  return <svg className="engine-print" viewBox="0 0 480 220" aria-hidden="true" fill="currentColor">
    <defs>
      {[0.65, 1.1, 1.65, 2.2].map((r, i) =>
        <pattern key={r} id={dots + i} width="7" height="7" patternUnits="userSpaceOnUse">
          <circle cx="3.5" cy="3.5" r={r}/>
        </pattern>)}
    </defs>
    {[0, 1, 2, 3].map(i => <path key={i} fill={`url(#${dots}${i})`}
      transform={`translate(${i * 49} 0)`} d="M0 28H49L77 191H28Z"/>)}
    <path opacity=".15" d="M130 18 305 55 464 22V98L305 59 130 119Z"/>
    <path d="M126 40 305 55 462 38 305 59Z M154 94 305 57 448 89 305 60Z"/>
    <g stroke="currentColor" fill="none">
      <path opacity=".45" d="M192 19 305 57 452 13M174 111 305 57 461 110M222 51 305 57 430 63"/>
      <path opacity=".6" d="M221 9l-22 27m42-24-13 16m37-9-30 37m48-42-14 17m94-14-23 28m54-37-16 20m52 1-23 28m49-9-35 44m43-13-17 21M206 68l-34 42m77-43-51 63m66-44-28 35m44-35-16 20m100-30-42 52m61-36-14 18m44-28-32 40"/>
    </g>
    <g fill="var(--home-bg)" stroke="currentColor" strokeWidth="2">
      <path d="M284 152 296 73H314L326 152Z"/>
      <path d="M287 64H323V70H287ZM294 64V48H316V64M305 38V26"/>
      <path fill="currentColor" d="M290 48 305 37 320 48ZM290 70 296 76H314L320 70Z"/>
    </g>
    <circle cx="305" cy="56" r="5"/>
    <path d="M296 76H309L311 90 293 97ZM290 112 312 102 314 116 287 129ZM286 140 315 130 317 151H284Z"/>
    <path fill="var(--home-bg)" d="M301 80h4v8h-4zm-2 31h4v8h-4z"/>
    <path d="M205 172 247 148 264 146 278 135 296 143 324 136 351 151 364 148 412 178Z"/>
    <path fill="var(--home-bg)" d="M225 169 262 150 253 161 282 141 270 160 303 146 284 166 321 140 313 154 344 151 336 162 365 153 400 177H225Z"/>
    <path fill="var(--home-bg)" stroke="currentColor" strokeWidth="2" d="M31 172Q91 194 146 146T223 136Q192 128 207 154T299 173Q340 156 379 165T461 141V193H31"/>
    <path d="M42 191Q95 195 154 151Q178 132 201 137Q170 141 191 164T265 186Q191 189 172 154Q122 194 42 191M331 179Q363 160 397 171T467 155Q441 190 397 179T331 179"/>
    <g fill="none" stroke="currentColor" strokeLinecap="round">
      <path d="M86 164Q108 164 152 130T219 126M119 139Q167 102 195 115M176 149Q186 183 240 182M149 181Q180 169 201 186T291 190T380 186T462 175M91 201Q135 202 169 187M189 198Q231 212 313 196T424 194M313 205Q356 195 384 200"/>
      <path strokeWidth="3" d="M133 194l24-7m108 12 26-6m102-7 35 1m-207-51h1m-7-12h1m-14-14h1m24 17h1"/>
    </g>
  </svg>;
}

function MoonSequence() {
  return <svg className="engine-print" viewBox="0 0 480 220" aria-hidden="true" fill="currentColor">
    {[43, 76, 109].map((x, i) =>
      <svg key={x} x={i * 162} y="14" width="156" height="162" viewBox="0 0 156 162" overflow="hidden">
        <rect width="156" height="162" fill="var(--ui-surface)"/>
        <circle cx="78" cy="72" r="46"/>
        <path opacity=".24" fill="var(--home-muted)" d="M39 65Q43 36 75 30L64 39 70 45 58 49 55 61 45 58ZM94 35 114 56 107 68 99 61 88 64 90 54 80 48Z"/>
        <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M16 41h.1M34 18h.1M120 26h.1M138 67h.1M88 12h.1M23 73h.1M145 33h.1"/>
        <path fill="var(--home-bg)" d="M0 74 17 82 26 79 51 97 98 98 136 80 143 82 156 74V162H0Z"/>
        <g stroke="currentColor" fill="none">
          <path opacity=".45" d="M0 100H156M5 109H31M120 108H151M0 119H48M109 117H142M19 129H40M121 132H156M8 145H21M126 150H146"/>
          <path strokeWidth="2" d="M42 103H114M55 107H98M46 111H82M88 111H108M63 116H101M49 121H91M95 121H111M67 126H98M56 132H82M84 132H94M73 138H105M61 144H84M75 151H91"/>
        </g>
        <g transform={`translate(${x} ${i === 1 ? 100 : 105}) rotate(${i * 4 - 5})`} stroke="var(--home-bg)" strokeWidth="1.6" strokeLinejoin="round">
          <path d="M-35-15 0-4 35-15 18 8H-18Z"/>
          <path d="M-18 8 5-31 19 8Z"/>
          <path fill="var(--home-moss)" d="M5-31 2-4 19 8Z"/>
          <path d="M-35-15 18 8H-18ZM35-15 18 8H-18Z"/>
        </g>
      </svg>)}
    <path stroke="currentColor" opacity=".5" d="M0 193H480"/>
    {Array.from({length: 49}, (_, i) =>
      <path key={i} stroke="currentColor" d={`M${i * 10} 193v${i % 8 ? 5 : 12}`}/>)}
  </svg>;
}

function Uses() {
  return <section className="engine-section" id="engine-uses" aria-labelledby="uses-title">
    <Heading as="h2" id="uses-title"><span className="home-shell">Engine examples</span></Heading>
    <div className="home-shell engine-examples">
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
      <div className="engine-use engine-media">
        <LighthousePrint />
        <Heading as="h3">Generate images</Heading>
        <q>A lighthouse in a storm</q>
      </div>
      <div className="engine-use engine-media">
        <MoonSequence />
        <Heading as="h3">Generate video</Heading>
        <q>A paper boat crossing the moon</q>
      </div>
    </div>
    <Text className="home-shell engine-media-note">
      Where available, external providers generate images and videos for Credits.{" "}
      <Link href="/pricing">How pricing works</Link>
    </Text>
  </section>;
}

function ConnectionArt({ app = false }: { app?: boolean }) {
  const dots = useId();
  return <svg className={app ? "engine-app-window" : "engine-devices"} viewBox="0 0 260 220" aria-hidden="true"
    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <defs>
      <pattern id={dots} width="5" height="5" patternUnits="userSpaceOnUse">
        <circle cx="2.5" cy="2.5" r="1" fill="currentColor" stroke="none"/>
      </pattern>
    </defs>
    {app ? <AppWindow dots={dots}/> : <DeviceBranches dots={dots}/>}
  </svg>;
}

function AppWindow({ dots }: { dots: string }) {
  return <>
    <rect x="8" y="58" width="158" height="115" rx="9" fill={`url(#${dots})`}/>
    <rect x="18" y="47" width="158" height="115" rx="9" fill="var(--home-card)"/>
    <path d="M18 69H176M51 69V162"/>
    <path strokeWidth="4" d="M30 58h.1M39 58h.1M48 58h.1"/>
    <path strokeWidth="3" d="M29 84H40M29 94H37M29 104H40M29 147H34"/>
    <rect x="65" y="83" width="97" height="45" rx="4" fill={`url(#${dots})`} stroke="none"/>
    <path fill="var(--home-card)" stroke="none" d="M84 82h59v47H84z"/>
    <path strokeWidth="3" d="m102 97-9 8 9 8m23-16 9 8-9 8m-8-20-7 24"/>
    <path d="M66 139H111M66 146H95"/>
    <rect x="133" y="139" width="28" height="8" rx="4" fill="currentColor"/>
    <path d="M176 110C207 110 212 93 230 105Q237 110 260 110"/>
    <path opacity=".6" strokeWidth="1" d="M176 110C211 110 210 128 236 113L246 110M193 108Q211 96 209 87"/>
    <circle cx="176" cy="110" r="6" fill="var(--home-card)"/>
    <path strokeWidth="5" d="M176 110h.1M215 118h.1M230 105h.1"/>
    <path strokeWidth="3" d="M209 87h.1M200 94h.1M225 127h.1"/>
  </>;
}

function DeviceBranches({ dots }: { dots: string }) {
  return <>
    <path d="M0 110C62 110 59 65 91 65S119 32 156 32M38 102C83 79 85 114 125 105S153 96 185 96M38 102C75 102 67 161 103 161S132 185 159 185"/>
    <g strokeWidth="1" opacity=".7">
      <path d="M9 110C66 110 54 82 96 92S143 96 165 96M60 87Q79 71 77 45M77 54Q74 44 61 40M91 65Q121 65 139 78M114 57Q119 36 109 26"/>
      <path d="M21 109C62 109 56 142 73 164T107 197M88 158C125 177 115 132 143 133M123 158Q134 151 143 159M74 128Q98 134 106 121M45 112Q59 127 43 142"/>
      <path strokeDasharray="1 5" d="M14 101Q51 99 55 69M85 39Q100 48 98 58M119 72Q147 88 171 85M62 163Q67 189 86 195M133 145Q155 143 167 122"/>
    </g>
    <path strokeWidth="5" d="M77 45h.1M139 78h.1M109 26h.1M143 133h.1M73 164h.1M106 121h.1M43 142h.1"/>
    <path strokeWidth="3" d="M61 40h.1M107 197h.1M143 159h.1M90 123h.1M51 58h.1M130 124h.1"/>
    <g fill="var(--home-card)">
      {[[38,102],[91,65],[125,105],[103,161]].map(([x,y]) =>
        <circle key={x} cx={x} cy={y} r="5"/>)}
    </g>
    <path strokeWidth="3" d="M38 102h.1M91 65h.1M125 105h.1M103 161h.1"/>
    <g transform="translate(156 10)">
      <rect width="61" height="40" rx="4"/>
      <path fill={`url(#${dots})`} d="M5 5H56V35H5Z" stroke="none"/>
      <path fill="currentColor" d="M-7 40H68L63 45H-2Z"/>
      <path stroke="var(--home-card)" d="M25 42H36"/>
    </g>
    <g transform="translate(185 73)">
      <rect width="70" height="45" rx="5"/>
      <path fill={`url(#${dots})`} stroke="none" d="M5 5H65V37H5Z"/>
      <path d="M0 38H70M30 45 28 54H42L40 45M20 54H50"/>
      <path strokeWidth="2.6" d="M35 41.5h.1"/>
    </g>
    <g transform="translate(159 158)">
      {[0,18,36].map(y => <g key={y} transform={`translate(0 ${y})`}>
        <rect width="66" height="15" rx="3"/>
        <path strokeWidth="3" d="M8 7.5h.1M15 7.5h.1"/>
        <path strokeWidth="1.3" d="M34 5v5m5-5v5m5-5v5m5-5v5m5-5v5m5-5v5"/>
      </g>)}
    </g>
  </>;
}

function EngineSetup({ prompt }: { prompt: ReactNode }) {
  return <section className="home-shell engine-section" id="build-api" aria-labelledby="api-title">
    <Heading as="h2" id="api-title">Connect your app to Engine.</Heading>
    <Text>Paste this prompt into Codex or Claude Code.</Text>
    <div className="engine-connection">
      <ConnectionArt app />
      {prompt}
      <ConnectionArt />
    </div>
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
  useEffect(() => {
    const root = document.querySelector<HTMLElement>(".home.is-engine");
    if (!root) return;
    let active = true;
    let cleanup: (() => void) | undefined;
    void import("./home-motion").then(({ assembleEngine }) => {
      if (active) cleanup = assembleEngine(root);
    }).catch(() => { /* The static layout is the final frame. */ });
    return () => { active = false; cleanup?.(); };
  }, []);
  // The browser may have looked for the fragment before this lazy view mounted.
  useEffect(() => {
    const target = document.getElementById(location.hash.slice(1));
    if (target?.closest(".home.is-engine")) target.scrollIntoView({ behavior: "instant" });
  }, []);
  return <>
    <Introduction />
    <Uses />
    <HomeEngine />
    <Suspense fallback={<div className="home-shell engine-section model-placeholder" />}>
      <SharedModel />
    </Suspense>
    <EngineSetup prompt={prompt} />
    <Models />
    {children}
    <Questions />
  </>;
}
