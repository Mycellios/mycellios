import { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, CalendarDays, Check, FileText, Folder, Globe, Mail, RotateCcw, TrainFront } from "lucide-react";
import { Button, Link } from "../ui/primitives";
import { MicoAvatar } from "./AgentHeroDemo";
import { AGENT_URL } from "./AssemblageAgent";

const chats = [
  {
    name: "Pip", avatar: "planning", topic: "Oak Studio visit", task: "Plan Thursday’s visit to Oak Studio.",
    source: "visit-notes.pdf", app: "Calendar", reply: "These trains get you there before the 11 AM tour.",
    site: "North Rail", route: "London → Brighton", icon: TrainFront,
    options: [["09:10", "Arr. 10:08"], ["09:25", "Arr. 10:23"], ["09:40", "Arr. 10:38"]],
    file: "Visit plan.pdf", detail: "Train & walking directions", action: "Add to Calendar", prefix: "Thu ",
    approve: "Add it", change: "Change time", done: "Added to Calendar",
  },
  {
    name: "Fern", avatar: "research", topic: "Team lunch", task: "Find a lunch spot near Oak Studio for six.",
    source: "team-diets.pdf", app: "Mail", reply: "All three have vegan options. I drafted a note to the team.",
    site: "City guide", route: "Brighton · Lunch", icon: Globe,
    options: [["The Fig", "3 min walk"], ["Olive", "5 min walk"], ["Rye", "8 min walk"]],
    file: "Lunch menu.pdf", detail: "Menu & dietary notes", action: "Email team", prefix: "",
    approve: "Send it", change: "Change spot", done: "Sent to team",
  },
  {
    name: "Dot", avatar: "writing", topic: "Print brief", task: "Prepare a print brief for the studio posters.",
    source: "poster-specs.pdf", app: "Files", reply: "I found three papers in stock. Pick a finish for the brief.",
    site: "Paper Mill", route: "A2 · Paper stock", icon: FileText,
    options: [["Matte", "180 gsm"], ["Satin", "200 gsm"], ["Gloss", "250 gsm"]],
    file: "Print brief.pdf", detail: "A2 poster series", action: "Save to Files", prefix: "",
    approve: "Save it", change: "Change paper", done: "Saved to Files",
  },
] as const;

export default function MicoChat() {
  const [index, setIndex] = useState(0);
  const [choice, setChoice] = useState(0);
  const [approved, setApproved] = useState(false);
  const [play, setPlay] = useState(0);
  const thread = useRef<HTMLDivElement>(null);
  const chat = chats[index] ?? chats[0];
  const selected = (chat.options[choice] ?? chat.options[0])[0];

  useEffect(() => {
    if (!thread.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setPlay(1);
        observer.disconnect();
      }
    });
    observer.observe(thread.current);
    return () => observer.disconnect();
  }, []);

  function choose(next: number) {
    setChoice(next);
    setApproved(false);
  }
  function replay(next: number) {
    setIndex(next);
    choose(0);
    setPlay(value => value + 1);
  }

  return <>
    <aside>
      <div className="mc-lights" aria-hidden="true"><i /><i /><i /></div>
      <div className="mc-pick" role="group" aria-label="Choose a Mico">
        {chats.map(({ name, avatar }, i) => <Button key={name} variant="ghost" aria-pressed={i === index} onClick={() => replay(i)}>
          <MicoAvatar name={avatar} />{name}
        </Button>)}
      </div>
      <div className="mc-history">
        <small>Conversations</small>
        {chats.map(({ name, avatar, topic }, i) => <Button key={name} variant="ghost" aria-pressed={i === index} onClick={() => replay(i)}>
          <MicoAvatar name={avatar} /><span>{name}<small>{topic}</small></span>
        </Button>)}
      </div>
      <div className="mc-apps"><small>Connected apps</small>
        <span><CalendarDays />Calendar</span><span><Mail />Mail</span><span><Folder />Files</span>
      </div>
    </aside>
    <div className="mc-pane" ref={thread}>
      <div className="mc-head">
        <MicoAvatar name={chat.avatar} /><strong>{chat.name}</strong><span>{chat.topic}</span>
        <Button variant="ghost" onClick={() => replay(index)}><RotateCcw size={15} />Replay</Button>
      </div>
      <div className="mc-thread" key={play} data-playing={play > 0}>
        <div className="mc-user">{chat.task}</div>
        <div className="mc-tools"><Check size={16} />Read {chat.source} · Checked {chat.app}</div>
        <div className="mc-reply">{chat.reply}</div>
        <div className="mc-browser">
          <div><Globe size={15} />Browser · {chat.site}</div>
          <strong><chat.icon size={19} />{chat.route}</strong>
          <div className="mc-options" role="group" aria-label={chat.route}>
            {chat.options.map(([label, detail], i) => <Button key={label} variant="ghost" aria-pressed={i === choice} onClick={() => choose(i)}>
              {label}<small>{detail}</small>{i === choice && <Check size={15} />}
            </Button>)}
          </div>
        </div>
        <div className="mc-file"><FileText size={30} /><span>{chat.file}<small>{chat.detail} · {selected}</small></span></div>
        <div className="mc-approval">
          <span role="status">{approved ? <><Check size={16} />{chat.done} in example</> : chat.action} · {chat.prefix}{selected}</span>
          {!approved && <Button variant="primary" onClick={() => setApproved(true)}>{chat.approve}</Button>}
          <Button variant="ghost" onClick={() => choose((choice + 1) % chat.options.length)}>{chat.change}</Button>
        </div>
      </div>
      <Link className="mc-composer" href={AGENT_URL}><ArrowUpRight size={18} />Chat with your own Mico<ArrowRight size={18} /></Link>
    </div>
  </>;
}
