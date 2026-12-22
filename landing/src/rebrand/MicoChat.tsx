import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Coffee, Leaf, Pause, Play, Soup, CalendarDays, Check, FileText, Folder, Globe, Mail, RotateCcw, TrainFront } from "lucide-react";
import { Button, Link } from "../ui/primitives";
import { MicoAvatar } from "./AgentHeroDemo";
import { AGENT_URL } from "./AssemblageAgent";

const chats = [
  {
    name: "Pip", time: "10:42", avatar: "planning", topic: "Oak Studio visit", task: "Find a train to Brighton.",
    greeting: "Where are we headed?", question: "When do you need to arrive?", answer: "Before the 11 AM tour.",
    source: "visit-notes.pdf", app: "Calendar", reply: "These trains get you there before the 11 AM tour.",
    site: "North Rail", route: "London → Brighton", icon: TrainFront,
    options: [["09:10", "10:08", "58 min"], ["09:25", "10:23", "58 min"], ["09:40", "10:38", "58 min"]],
    file: "Visit plan.pdf", detail: "Train & walking directions", action: "Add to Calendar", prefix: "Thu ",
    approve: "Add it", change: "Change time", done: "Added to Calendar",
  },
  {
    name: "Fern", time: "10:16", avatar: "research", topic: "Team lunch", task: "Find lunch for six near Oak Studio.",
    greeting: "What can I help you find?", question: "Any dietary needs?", answer: "Two of us are vegan.",
    source: "team-diets.pdf", app: "Mail", reply: "All three have vegan options. I drafted a note to the team.",
    site: "City guide", route: "Brighton · Lunch", icon: Globe,
    options: [["The Fig", "3 min walk"], ["Olive", "5 min walk"], ["Rye", "8 min walk"]],
    file: "Lunch menu.pdf", detail: "Menu & dietary notes", action: "Email team", prefix: "",
    approve: "Send it", change: "Change spot", done: "Sent to team",
  },
  {
    name: "Dot", time: "09:35", avatar: "writing", topic: "Print brief", task: "Draft a poster print brief.",
    greeting: "What are we making?", question: "What paper size?", answer: "A2, please.",
    source: "poster-specs.pdf", app: "Files", reply: "I found three papers in stock. Pick a finish for the brief.",
    site: "Paper Mill", route: "A2 · Paper stock", icon: FileText,
    options: [["Matte", "180 gsm"], ["Satin", "200 gsm"], ["Gloss", "250 gsm"]],
    file: "Print brief.pdf", detail: "A2 poster series", action: "Save to Files", prefix: "",
    approve: "Save it", change: "Change paper", done: "Saved to Files",
  },
] as const;

const firstSendMs = 2600;
const questionMs = 3160;
const answerMs = 4520;
const secondSendMs = 6480;
const replyMs = 7600;
const resultsMs = 9400;
const completeMs = 10800;
const durationMs = completeMs + 3000;

// Fit each line to its turn, lingering a little longer at word boundaries.
function typed(line: string, elapsed: number, duration: number) {
  if (elapsed >= duration) return line;
  const weight = (char: string) => char === " " ? 1.6 : char === "," ? 2.5 : 1;
  let remaining = Array.from(line).reduce((sum, char) => sum + weight(char), 0) * elapsed / duration;
  for (let i = 0; i < line.length; i++) {
    remaining -= weight(line.charAt(i));
    if (remaining <= 0) return line.slice(0, i + 1);
  }
  return line;
}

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
  const draft = time < firstSendMs ? typed(chat.task, time, firstSendMs - 360)
    : time >= answerMs && time < secondSendMs ? typed(chat.answer, time - answerMs, secondSendMs - answerMs - 360)
    : "";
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
        {chats.map(({ name, avatar, time, topic }, i) => <Button key={name} variant="ghost" aria-pressed={i === index} onClick={() => replay(i)}>
          <MicoAvatar name={avatar} />
          <span className="mc-preview">
            <strong>{name}</strong><time>{time}</time>
            <small>{topic}</small>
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
        {time < resultsMs && <div className="mc-welcome">
          <MicoAvatar name={chat.avatar} />
          <strong>{chat.greeting}</strong>
        </div>}
        {time >= firstSendMs && <>
          <div className="mc-user">{chat.task}</div>
          {time < questionMs
            ? <span className="mc-typing" aria-label={`${chat.name} is typing`} role="img"><i /><i /><i /></span>
            : <div className="mc-question">{typed(chat.question, time - questionMs, 960)}</div>}
        </>}
        {time >= secondSendMs && <>
          <div className="mc-user">{chat.answer}</div>
          <div className="mc-tools">
            {time < replyMs ? <FileText size={16} /> : <Check size={16} />}
            {time < secondSendMs + 560 ? `Reading ${chat.source}…` : `Read ${chat.source} · ${time < replyMs ? "Checking" : "Checked"} ${chat.app}`}
          </div>
        </>}
        {time >= replyMs && <div className="mc-reply">{typed(chat.reply, time - replyMs, 1680)}</div>}
        {time >= resultsMs && <div className="mc-result" onFocus={() => setManual(true)}>
          <div className="mc-route"><chat.icon size={17} /><strong>{chat.route}</strong><small>{chat.site}</small></div>
          <div className="mc-options" role="group" aria-label={chat.route}>
            {chat.options.map(([label, detail, duration], i) => {
              const Venue = venueIcons[i] ?? Leaf;
              return <div key={label} className="mc-row" data-ready={time >= resultsMs + i * 280}>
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
          <div className="mc-file" data-ready={time >= resultsMs + 920}>
            {chat.name === "Dot" ? <span className="mc-poster" aria-hidden="true">OAK</span>
              : chat.name === "Fern" ? <Mail size={20} /> : <FileText size={20} />}
            <span>{chat.file}<small>{chat.name === "Fern" ? `Draft · Team, lunch at ${selected} at 1?` : `${chat.detail} · ${selected}`}</small></span>
          </div>
          <div className="mc-approval" data-ready={time >= completeMs}>
            <span role="status" aria-live={manual ? "polite" : "off"}>{approved ? <><Check size={16} />{chat.done} in example</> : chat.action} · {chat.prefix}{selected}</span>
            <Button variant="ghost" onClick={() => choose((choice + 1) % chat.options.length)}>{chat.change}</Button>
            {!approved && <Button variant="primary" onClick={() => { setManual(true); setApproved(true); }}>{chat.approve}</Button>}
          </div>
        </div>}
      </div>
      <div className="mc-composer" data-playing={running}>
        {draft ? <span className="mc-draft" aria-hidden="true">{draft}</span> : <span>Message {chat.name}…</span>}
        <Link className="mc-agent" href={AGENT_URL} aria-label="Start a chat in Agent">
          Agent<ArrowUpRight size={16} aria-hidden="true" />
        </Link>
      </div>
    </div>
  </>;
}
