import "./launch-mission.css";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, FileText, Pause, Play, RotateCcw } from "lucide-react";
import { Button, Heading, Text } from "../ui/primitives";
import { MicoAvatar } from "./AgentHeroDemo";

const crew = [
  { name: "Research", avatar: "research", work: "Reading feedback", finding: "Testers want a faster way to find old notes.", duration: 42 },
  { name: "Planning", avatar: "planning", work: "Mapping the rollout", finding: "Start with 20 testers on Monday. Review on Friday.", duration: 60 },
  { name: "Writing", avatar: "writing", work: "Drafting the invitation", finding: "“Find any note with a few words. Try search today.”", duration: 78 },
];
const finish = crew[2]!.duration;

export default function LaunchMission() {
  const root = useRef<HTMLElement>(null);
  const [tick, setTick] = useState(0);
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
      <div className="mission-toolbar">
        <img src="/assets/brand/favicon.png" alt="" width="24" height="24" />
        <strong>Search beta</strong>
        <span>Example project</span>
        {!reduced && <Button size="sm" variant="ghost" onClick={() => {
          if (done) { setTick(0); setBrief(false); setPaused(false); }
          else setPaused(value => !value);
        }}>{done ? <RotateCcw size={14} /> : paused ? <Play size={14} /> : <Pause size={14} />}
          {done ? "Replay" : paused ? "Resume" : "Pause"}
        </Button>}
      </div>
      <div className="mission-body">
        <div className="agent-demo-message agent-demo-user">Help me launch search in our notes app next week.</div>
        {brief ? <div className="mission-document">
          <Heading as="h3">Search beta · Launch brief</Heading>
          <Text>Can people find an old note in under 30 seconds?</Text>
          <ol>
            <li><strong>Monday</strong> Invite 20 testers to try search.</li>
            <li><strong>Wednesday</strong> Ask each tester to find a note from last month. Time the search.</li>
            <li><strong>Friday</strong> Review the results. Expand the beta if at least 16 testers hit the target.</li>
          </ol>
          <Text>“Find any note with a few words. Try search today.”</Text>
        </div> : <>
          <div className="mission-reply"><MicoAvatar />I’ll bring the team’s work together in one launch brief.</div>
          <div className="mission-crew">
            {crew.map(member => {
              const ready = tick >= member.duration;
              return <div key={member.avatar} className="mission-member" data-ready={ready}>
                <MicoAvatar name={member.avatar} />
                <strong>{member.name}{ready && <Check size={15} aria-label="Complete" />}</strong>
                <Text>{ready ? member.finding : member.work + "…"}</Text>
                <div className="mission-track" aria-hidden="true"><div style={{ transform: `scaleX(${Math.min(1, tick / member.duration)})` }} /></div>
              </div>;
            })}
          </div>
        </>}
        <div className="mission-output">
          <FileText size={20} aria-hidden="true" />
          <span aria-live="polite">{done ? "Launch brief.md" : `${crew.filter(m => tick >= m.duration).length} of 3 ready`}</span>
          <Button variant="primary" size="sm" onClick={() => {
            if (!done) setTick(finish);
            else setBrief(value => !value);
          }}>{brief && <ArrowLeft size={14} />}{brief ? "Back to team" : done ? "Open launch brief" : "Skip to results"}{!brief && <ArrowRight size={14} />}</Button>
        </div>
      </div>
    </div>
  </figure>;
}
