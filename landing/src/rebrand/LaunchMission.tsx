import "./launch-mission.css";
import { useEffect, useRef, useState } from "react";
import { ArrowUp, FileText, Plus, ArrowLeft, ArrowRight, Check, Pause, Play, RotateCcw } from "lucide-react";
import { Button, Heading, Link, Text } from "../ui/primitives";
import { AGENT_URL } from "./AssemblageAgent";
import { MicoAvatar } from "./AgentHeroDemo";

const crew = [
  { name: "Research", avatar: "research", work: "Reading feedback", finding: "Finding old notes takes too long.", duration: 5 },
  { name: "Planning", avatar: "planning", work: "Planning the beta", finding: "Invite 20 testers. Review on Friday.", duration: 11 },
  { name: "Writing", avatar: "writing", work: "Writing the invite", finding: "“Find any note with just a few words.”", duration: 17 },
];
const finish = crew[2]!.duration;

export default function LaunchMission() {
  const root = useRef<HTMLElement>(null);
  const [tick, setTick] = useState(finish);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(false);
  const [brief, setBrief] = useState(false);
  const [reduced, setReduced] = useState(false);
  const done = tick >= finish;
  const running = visible && !paused && !done && !reduced;

  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    let inView = false;
    function sync() {
      setVisible(inView && !document.hidden);
      setReduced(media.matches);
      if (media.matches) setTick(finish);
    }
    const observer = new IntersectionObserver(([entry]) => {
      inView = (entry?.intersectionRatio ?? 0) >= .3;
      sync();
    }, { threshold: .3 });
    observer.observe(root.current!);
    sync();
    document.addEventListener("visibilitychange", sync);
    media.addEventListener("change", sync);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      media.removeEventListener("change", sync);
    };
  }, []);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setTick(value => value + 1), 100);
    return () => window.clearInterval(timer);
  }, [running]);

  return <figure ref={root} className="agent-demo-figure mission" data-running={running} data-brief={brief} aria-label="Example launch project">
    <div className="agent-demo-window mission-window" data-ui="agent-product-demo">
      <aside className="mission-sidebar" aria-label="Micos">
        <strong>Micos</strong>
        <div className="mission-current"><MicoAvatar />My Mico</div>
        <small>Launch team</small>
        {crew.map(member => <div key={member.avatar}><MicoAvatar name={member.avatar} />{member.name}</div>)}
      </aside>
      <div className="mission-chat">
        <div className="mission-toolbar">
          <MicoAvatar />
          <div><strong>Search beta</strong><small>Example project</small></div>
          {!reduced && <Button size="sm" variant="ghost" onClick={() => {
            if (done) { setTick(0); setBrief(false); setPaused(false); }
            else setPaused(value => !value);
          }}>{done ? <RotateCcw size={14} /> : paused ? <Play size={14} /> : <Pause size={14} />}
            {done ? "Replay" : paused ? "Resume" : "Pause"}
          </Button>}
        </div>
        <div className="mission-body">
          <div className="agent-demo-message agent-demo-user">Plan next week’s search beta.</div>
          <div className="mission-reply"><MicoAvatar /><span>{done ? "Three Micos worked on your launch." : "Three Micos are preparing your launch…"}</span></div>
          <div className="mission-crew">
            {crew.map(member => {
              const ready = tick >= member.duration;
              return <div key={member.avatar} className="mission-member" data-ready={ready}>
                <MicoAvatar name={member.avatar} />
                <strong>{member.name}<small>{ready ? <><Check size={14} />Done</> : "Working…"}</small></strong>
                <Text>{ready ? member.finding : member.work + "…"}</Text>
              </div>;
            })}
          </div>
          {done && <>
            <div className="agent-demo-message agent-demo-user">How do we know if it worked?</div>
            <div className="mission-reply"><MicoAvatar /><span>Aim for 16 of 20 testers finding an old note in under 30 seconds.</span></div>
          </>}
        </div>
        <Link className="agent-demo-composer" href={AGENT_URL} aria-label="Open Mycellios Agent to send a message">
          <span><Plus size={16} /></span>Message Mico<span className="agent-demo-send"><ArrowUp size={16} /></span>
        </Link>
      </div>
      <aside className="mission-output" aria-label="Launch brief preview">
        {brief ? <div className="mission-document">
          <Heading as="h3">Search beta · Launch brief</Heading>
          <Text>Can people find an old note in under 30 seconds?</Text>
          <ol>
            <li><strong>Monday</strong> Invite 20 testers to try search.</li>
            <li><strong>Wednesday</strong> Ask each tester to find a note from last month. Time the search.</li>
            <li><strong>Friday</strong> Review the results. Expand the beta if at least 16 testers hit the target.</li>
          </ol>
          <Text>“Find any note with just a few words.”</Text>
        </div> : <>
          <img src="/assets/landing/mico-studio.webp" loading="lazy" width="1280" height="1024" alt="" />
          <div className="mission-summary">
            <small aria-live="polite"><FileText size={16} aria-hidden="true" />{done ? "Launch brief.md" : `${crew.filter(m => tick >= m.duration).length} of 3 ready`}</small>
            <strong>Search beta</strong>
            <ol>
              <li><b>Mon</b>Invite 20 testers</li>
              <li><b>Wed</b>Time a search</li>
              <li><b>Fri</b>Review results</li>
            </ol>
          </div>
        </>}
        <Button variant="primary" size="lg" aria-expanded={brief} onClick={() => {
          if (!done) setTick(finish);
          else {
            setBrief(value => !value);
            if (matchMedia("(max-width: 760px)").matches) {
              requestAnimationFrame(() => root.current?.scrollIntoView({ block: "start", behavior: "instant" }));
            }
          }
        }}>{brief && <ArrowLeft size={14} />}{brief ? "Back to team" : done ? "Open launch brief" : "Skip to results"}{!brief && <ArrowRight size={14} />}</Button>
      </aside>
    </div>
  </figure>;
}
