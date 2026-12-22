import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Coffee, Leaf, Pause, Play, Soup, CalendarDays, Check, FileText, Folder, Globe, Mail, RotateCcw, TrainFront } from "lucide-react";
import { Button, Link } from "../ui/primitives";
import { MicoAvatar } from "./AgentHeroDemo";
import { AGENT_URL } from "./AssemblageAgent";

const chats = [
  {
    name: "Pip", time: "10:42", avatar: "planning", topic: "Oak Studio visit", task: "Plan Thursday’s visit to Oak Studio.",
    source: "visit-notes.pdf", app: "Calendar", reply: "These trains get you there before the 11 AM tour.",
    site: "North Rail", route: "London → Brighton", icon: TrainFront,
    options: [["09:10", "10:08", "58 min"], ["09:25", "10:23", "58 min"], ["09:40", "10:38", "58 min"]],
    file: "Visit plan.pdf", detail: "Train & walking directions", action: "Add to Calendar", prefix: "Thu ",
    approve: "Add it", change: "Change time", done: "Added to Calendar",
  },
  {
    name: "Fern", time: "10:16", avatar: "research", topic: "Team lunch", task: "Find a lunch spot near Oak Studio for six.",
    source: "team-diets.pdf", app: "Mail", reply: "All three have vegan options. I drafted a note to the team.",
    site: "City guide", route: "Brighton · Lunch", icon: Globe,
    options: [["The Fig", "3 min walk"], ["Olive", "5 min walk"], ["Rye", "8 min walk"]],
    file: "Lunch menu.pdf", detail: "Menu & dietary notes", action: "Email team", prefix: "",
    approve: "Send it", change: "Change spot", done: "Sent to team",
  },
  {
    name: "Dot", time: "09:35", avatar: "writing", topic: "Print brief", task: "Prepare a print brief for the studio posters.",
    source: "poster-specs.pdf", app: "Files", reply: "I found three papers in stock. Pick a finish for the brief.",
    site: "Paper Mill", route: "A2 · Paper stock", icon: FileText,
    options: [["Matte", "180 gsm"], ["Satin", "200 gsm"], ["Gloss", "250 gsm"]],
    file: "Print brief.pdf", detail: "A2 poster series", action: "Save to Files", prefix: "",
    approve: "Save it", change: "Change paper", done: "Saved to Files",
  },
] as const;

const durationMs = 9000;
const completeMs = 5700;
const venueIcons = [Leaf, Soup, Coffee] as const;

export default function MicoChat() {
  const [index, setIndex] = useState(0);
  const [choice, setChoice] = useState(0);
  const [approved, setApproved] = useState(false);
  const [manual, setManual] = useState(false);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [elapsed, setElapsed] = useState(0);
  const clock = useRef(0);
  const thread = useRef<HTMLDivElement>(null);
  const chat = chats[index] ?? chats[0];
  const selected = (chat.options[choice] ?? chat.options[0])[0];
  const time = reduced ? completeMs : elapsed;
  const holding = manual && time >= completeMs;
  const running = visible && !reduced && !paused && !holding;
  const characters = Math.floor(Math.max(0, time - 1600) / 40);
  const playbackLabel = paused || holding ? "Resume demo" : "Pause demo";

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let onscreen = typeof IntersectionObserver === "undefined";
    const update = () => setVisible(onscreen && !document.hidden);
    const onMotion = () => {
      setReduced(motion.matches);
      if (motion.matches && !manual) {
        setIndex(0);
        setChoice(0);
        setApproved(false);
        clock.current = 0;
        setElapsed(0);
      }
    };
    const observer = onscreen ? null : new IntersectionObserver(entries => {
      onscreen = entries.some(entry => entry.isIntersecting);
      update();
    });
    // On phones the selector can enter the viewport before the transcript.
    if (thread.current) observer?.observe(thread.current.closest(".mc-window") ?? thread.current);
    update();
    motion.addEventListener("change", onMotion);
    document.addEventListener("visibilitychange", update);
    return () => {
      observer?.disconnect();
      motion.removeEventListener("change", onMotion);
      document.removeEventListener("visibilitychange", update);
    };
  }, [manual]);

  useEffect(() => {
    if (!running) return;
    let previous = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      clock.current += now - previous;
      previous = now;
      const next = clock.current;
      if (!manual && next >= durationMs) {
        setIndex(current => (current + 1) % chats.length);
        clock.current = 0;
        setChoice(0);
        setApproved(false);
        setElapsed(0);
        window.clearInterval(timer);
      } else {
        if (manual) clock.current = Math.min(next, completeMs);
        setElapsed(clock.current);
      }
    }, 40);
    return () => window.clearInterval(timer);
  }, [running, manual, index]);

  function choose(next: number) {
    setManual(true);
    clock.current = completeMs;
    setElapsed(completeMs);
    setChoice(next);
    setApproved(false);
  }
  function replay(next: number) {
    const pane = thread.current;
    if (pane && pane.getBoundingClientRect().top > window.innerHeight - 160) {
      pane.closest(".mc-window")?.scrollIntoView({ block: "center", behavior: reduced ? "instant" : "smooth" });
    }
    setManual(true);
    setIndex(next);
    setChoice(0);
    setApproved(false);
    setPaused(false);
    clock.current = 0;
    setElapsed(0);
  }
  function togglePlayback() {
    if (holding) {
      setManual(false);
      clock.current = completeMs;
      setElapsed(completeMs);
    }
    setPaused(!paused && !holding);
  }

  return <>
    <aside>
      <div className="mc-brand">
        <span className="mc-lights" aria-hidden="true"><i /><i /><i /></span>
        <strong>Mycellios</strong>
      </div>
      <div className="mc-history" role="group" aria-label="Choose a Mico">
        <small>Conversations</small>
        {chats.map(({ name, avatar, time, reply }, i) => <Button key={name} variant="ghost" aria-pressed={i === index} onClick={() => replay(i)}>
          <MicoAvatar name={avatar} />
          <span className="mc-preview">
            <strong>{name}</strong><time>{time}</time>
            <small>{reply}</small>
          </span>
        </Button>)}
      </div>
      <div className="mc-apps"><small>Connected apps</small>
        <span><CalendarDays />Calendar</span><span><Mail />Mail</span><span><Folder />Files</span>
      </div>
    </aside>
    <div className="mc-pane" ref={thread}>
      <div className="mc-head">
        <MicoAvatar name={chat.avatar} /><strong>{chat.name}</strong><span>{chat.topic}</span>
        {!reduced && <Button variant="ghost" aria-label={playbackLabel} title={playbackLabel} onClick={togglePlayback}>
          {paused || holding ? <Play size={16} /> : <Pause size={16} />}
        </Button>}
        <Button variant="ghost" aria-label="Replay" title="Replay" onClick={() => replay(index)}><RotateCcw size={16} /></Button>
      </div>
      <div className="mc-thread" data-playing={running} data-holding={holding} data-mico={chat.name}>
        <div className="mc-user">{chat.task}</div>
        <div className="mc-tools">
          {time < 1100 ? <FileText size={16} /> : <Check size={16} />}
          {time < 550 ? `Reading ${chat.source}…` : `Read ${chat.source} · ${time < 1100 ? "Checking" : "Checked"} ${chat.app}`}
        </div>
        <div className="mc-reply">
          {characters === 0 ? <span className="mc-typing" aria-label={`${chat.name} is typing`} role="img"><i /><i /><i /></span>
            : chat.reply.slice(0, characters)}
        </div>
        <div className="mc-result" onFocus={() => setManual(true)}>
          <div className="mc-route"><chat.icon size={17} /><strong>{chat.route}</strong><small>{chat.site}</small></div>
          <div className="mc-options" role="group" aria-label={chat.route}>
            {chat.options.map(([label, detail, duration], i) => {
              const Venue = venueIcons[i] ?? Leaf;
              return <div key={label} className="mc-row" data-ready={time >= 4000 + i * 350}>
                <Button variant="ghost" aria-pressed={i === choice} onClick={() => choose(i)}>
                  <span className="mc-radio" aria-hidden="true" />
                  {chat.name === "Fern" && <Venue size={17} aria-hidden="true" />}
                  {chat.name === "Dot" && <span className="mc-swatch" aria-hidden="true" />}
                  {label}
                  {duration && <><span className="mc-track" aria-hidden="true" /><span>{detail}</span></>}
                  <small>{duration ?? detail}</small>
                </Button>
              </div>;
            })}
          </div>
          <div className="mc-file" data-ready={time >= 5150}>
            {chat.name === "Dot" ? <span className="mc-poster" aria-hidden="true">OAK</span>
              : chat.name === "Fern" ? <Mail size={20} /> : <FileText size={20} />}
            <span>{chat.file}<small>{chat.name === "Fern" ? `Draft · Team, lunch at ${selected} at 1?` : `${chat.detail} · ${selected}`}</small></span>
          </div>
          <div className="mc-approval" data-ready={time >= completeMs}>
            <span role="status" aria-live={manual ? "polite" : "off"}>{approved ? <><Check size={16} />{chat.done} in example</> : chat.action} · {chat.prefix}{selected}</span>
            <Button variant="ghost" onClick={() => choose((choice + 1) % chat.options.length)}>{chat.change}</Button>
            {!approved && <Button variant="primary" onClick={() => { setManual(true); setApproved(true); }}>{chat.approve}</Button>}
          </div>
        </div>
      </div>
      <Link className="mc-composer" href={AGENT_URL}>
        Start a chat in Agent<ArrowUpRight size={18} aria-hidden="true" />
      </Link>
    </div>
  </>;
}
