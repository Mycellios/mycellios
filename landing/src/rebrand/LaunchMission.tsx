import "./launch-mission.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Bell, Search, SkipForward, FileText, ChevronDown, ArrowLeft, Check, Pause, Play, RotateCcw } from "lucide-react";
import { Button, Disclosure, DisclosureSummary, Form, Heading, IconButton, Input, Link, Text } from "../ui/primitives";
import { AGENT_URL } from "./AssemblageAgent";
import { MicoAvatar } from "./AgentHeroDemo";

const goal = "Aim for 16 of 20 testers finding an old note in under 30 seconds.";
const feedback = "People remember a phrase from a note but forget which folder it’s in. Let’s test search without folder hints.";
const plan = "Invite 20 testers on Monday, time their searches on Wednesday and review the results on Friday.";
const invite = "Can you spare five minutes on Wednesday? Try finding a note from last month with our new search and tell us what slowed you down.";
const shorterInvite = "Got five minutes Wednesday? Find an old note with search and tell us what slowed you down.";
const prompts = [
  { label: "Show the plan", match: /\b(plan|schedule|timeline|when|dates?|steps?)\b/i, answer: plan },
  { label: "Draft the invite", match: /\b(invite|invitation|email|copy|draft)\b/i, answer: invite },
  { label: "What did users say?", match: /\b(users?|feedback|research|problem|pain)\b/i, answer: feedback },
  { label: "How do we measure it?", match: /\b(measure|goal|success|target|metrics?|worked|kpi)\b/i, answer: goal },
];
const crew = [
  { name: "Research", avatar: "research", work: "Reading feedback", finding: "Finding old notes takes too long.", detail: feedback, duration: 12, suggestions: [2, 3] },
  { name: "Planning", avatar: "planning", work: "Planning the beta", finding: "Invite 20 testers. Review on Friday.", detail: plan, duration: 25, suggestions: [0, 3] },
  { name: "Writing", avatar: "writing", work: "Writing the invite", finding: "Invitation ready for review.", detail: invite, duration: 38, suggestions: [1, 2] },
];
const micos = [{ name: "My Mico", avatar: "mico", finding: goal, suggestions: [0, 1] }, ...crew];
type Turn = { question: string; answer: string; fallback: boolean };
const finish = crew[2]!.duration;

export default function LaunchMission() {
  const root = useRef<HTMLElement>(null);
  const [tick, setTick] = useState(0);
  const [approved, setApproved] = useState(false);
  const [revised, setRevised] = useState(false);
  const [replay, setReplay] = useState(0);
  const [jump, setJump] = useState(0);
  const card = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(false);
  const [brief, setBrief] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [query, setQuery] = useState("");
  const [listOpen, setListOpen] = useState(false);
  const list = useRef<HTMLElement>(null);
  const listButton = useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState(0);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [history, setHistory] = useState<Record<number, Turn[]>>({});
  const composer = useRef<HTMLInputElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const current = micos[selected]!;
  const draft = drafts[selected] ?? "";
  const turns = history[selected] ?? [];
  const matches = micos.filter(mico => mico.name.toLowerCase().includes(query.trim().toLowerCase()));
  const done = tick >= finish;
  const pending = done && !approved;
  const invitation = revised ? shorterInvite : invite;
  const writingStatus = approved ? "Invitation approved." : revised ? "Shorter invitation ready for review." : crew[2]!.finding;

  function progress(member: typeof crew[number]) {
    if (tick < member.duration) return member.work + "…";
    return member.avatar === "writing" ? writingStatus : member.finding;
  }
  const running = visible && !paused && !done && !reduced;

  useEffect(() => {
    const narrow = matchMedia("(max-width: 760px)");
    const resetList = () => setListOpen(false);
    narrow.addEventListener("change", resetList);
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
      narrow.removeEventListener("change", resetList);
      document.removeEventListener("visibilitychange", sync);
      media.removeEventListener("change", sync);
    };
  }, []);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setTick(value => value + 1), 100);
    return () => window.clearInterval(timer);
  }, [running]);

  useLayoutEffect(() => {
    const box = messages.current;
    if (box) box.scrollTop = done && (turns.length || selected === 0) ? box.scrollHeight : 0;
  }, [selected, turns.length, done, replay]);

  useLayoutEffect(() => {
    if (!jump || !card.current || !messages.current) return;
    const box = messages.current;
    card.current.focus({ preventScroll: true });
    box.scrollTop += card.current.getBoundingClientRect().top - box.getBoundingClientRect().top - 8;
  }, [jump]);

  const shortcut = pending && <Button className="mission-needs" aria-label="Needs you" variant="ghost" onClick={() => {
    choose(0, false);
    setQuery("");
    setJump(value => value + 1);
  }}><Bell size={17} /><span>Needs you<small>Review the invitation</small></span></Button>;

  function closeList(restoreFocus = true) {
    setListOpen(false);
    if (restoreFocus) requestAnimationFrame(() => listButton.current?.focus({ preventScroll: true }));
  }

  function choose(index: number, restoreFocus = true) {
    if (listOpen) closeList(restoreFocus);
    setSelected(index);
    setTick(finish);
    setBrief(false);
  }

  function send(value: string) {
    const question = value.trim();
    if (!question) return;
    const prompt = prompts.find(item => item.match.test(question));
    const answer = prompt?.answer === invite ? invitation : prompt?.answer ?? "This local demo has prepared replies about the beta plan, feedback, invitations and goals. For other questions, try Agent.";
    setHistory(previous => ({ ...previous, [selected]: [...turns, { question, answer, fallback: !prompt }] }));
    setTick(finish);
  }

  function showBrief(open: boolean) {
    setBrief(open);
    requestAnimationFrame(() => (open ? back : file).current?.focus({ preventScroll: true }));
  }

  return <figure ref={root} className="agent-demo-figure mission" data-list={listOpen} data-running={running} data-brief={brief} aria-label="Example launch project">
    <div className="agent-demo-window mission-window" data-ui="agent-product-demo">
      <aside ref={list} className="mission-sidebar" aria-label="Micos" tabIndex={-1}
        onKeyDown={event => { if (listOpen && event.key === "Escape") closeList(); }}>
        <IconButton className="mission-back" aria-label="Back to chat" variant="ghost" onClick={() => closeList()}><ArrowLeft size={20} /></IconButton>
        <strong>Micos</strong>
        <div className="mission-search"><Search size={16} /><Input type="search" aria-label="Search Micos" placeholder="Search Micos" value={query} onChange={event => setQuery(event.target.value)} /></div>
        {shortcut}
        {matches.map(mico => {
          const index = micos.indexOf(mico);
          const member = crew[index - 1];
          const status = member ? progress(member) : done ? goal : "Delegating the beta…";
          const preview = history[index]?.at(-1)?.answer ?? status;
          return <Button key={mico.avatar} variant="ghost" aria-label={mico.name} aria-pressed={selected === index} onClick={() => choose(index)}>
            <MicoAvatar name={mico.avatar} /><span><strong>{mico.name}</strong><small>{preview}</small></span>
          </Button>;
        })}
        {!matches.length && <small>No matching Micos.</small>}
      </aside>
      <div className="mission-chat">
        <div className="mission-toolbar">
          <IconButton className="mission-back" ref={listButton} aria-label="Choose Mico" variant="ghost" onClick={() => {
            setListOpen(true);
            requestAnimationFrame(() => list.current?.focus({ preventScroll: true }));
          }}><ArrowLeft size={20} /></IconButton>
          <div className="mission-title"><MicoAvatar name={current.avatar} /><strong>{current.name}</strong></div>
          {shortcut}
          <div className="mission-playback">
            <IconButton variant="ghost" aria-label={done ? "Replay" : paused ? "Resume" : "Pause"} onClick={() => {
              if (done) {
                choose(0);
                setHistory({});
                setDrafts({});
                setReplay(value => value + 1);
                setApproved(false);
                setRevised(false);
                setJump(0);
                setTick(reduced ? finish : 0);
                setPaused(false);
                setQuery("");
                if (messages.current) messages.current.scrollTop = 0;
              }
              else setPaused(value => !value);
            }}>{done ? <RotateCcw size={17} /> : paused ? <Play size={17} /> : <Pause size={17} />}</IconButton>
            {!done && <IconButton variant="ghost" aria-label="Skip to results" onClick={() => { setTick(finish); composer.current?.focus({ preventScroll: true }); }}><SkipForward size={17} /></IconButton>}
          </div>
        </div>
        <div ref={messages} className="mission-body" role="log" aria-label="Conversation" tabIndex={0}>
          {selected === 0 ? <>
            <div className="agent-demo-message agent-demo-user">Plan next week’s search beta.</div>
            <div className="mission-reply"><span>{done ? "I asked three Micos to prepare the beta." : "I’ll ask Research, Planning and Writing to help…"}</span></div>
            <div className="mission-crew" key={replay}>
              {crew.map(member => {
                const ready = tick >= member.duration;
                const detail = member.avatar === "writing" ? invitation : member.detail;
                return <Disclosure key={member.avatar} className="mission-member" data-ready={ready}>
                  <DisclosureSummary>
                    <MicoAvatar name={member.avatar} />
                    <span><strong>{member.name}</strong>
                      <small>{progress(member)}</small>
                    </span>
                    {ready && <Check size={14} />}<ChevronDown size={15} />
                  </DisclosureSummary>
                  <Text>{ready ? detail : progress(member)}</Text>
                </Disclosure>;
              })}
            </div>
            {done && <>
              <Button ref={file} className="mission-file" variant="secondary" aria-label="Open launch brief" aria-expanded={brief} onClick={() => showBrief(!brief)}>
                <FileText size={20} />Launch brief.md
              </Button>
              <div ref={card} className="mission-review" role="group" aria-label="Invitation review" tabIndex={-1}
                data-state={approved ? "approved" : revised ? "revised" : "pending"}>
                <div className="mission-review-title"><strong>Writing · Invitation</strong></div>
                <Text>{invitation}</Text>
                <div role="status">{approved ? "Approved · Nothing was sent" : revised ? "Shorter draft · Needs your approval" : "Needs your approval"}</div>
                {!approved && <div className="mission-actions">
                  <Button size="sm" variant="primary" onClick={() => {
                    setApproved(true);
                    card.current?.focus({ preventScroll: true });
                  }}>Approve</Button>
                  {!revised && <Button size="sm" variant="secondary" onClick={() => {
                    setRevised(true);
                    card.current?.focus({ preventScroll: true });
                  }}>Request changes</Button>}
                </div>}
              </div>
            </>}
          </> : <div className="mission-reply"><span>{current.avatar === "writing" ? writingStatus : current.finding}</span></div>}
          {done && turns.map((turn, index) => <div className="mission-turn" key={index}>
            <div className="agent-demo-message agent-demo-user">{turn.question}</div>
            <div className="mission-reply"><span>{turn.answer}
              {turn.fallback && <> <Link href={AGENT_URL}>Open Agent</Link></>}
            </span></div>
          </div>)}
        </div>
        <div className="mission-suggestions">
          {current.suggestions.map(index => <Button key={index} variant="secondary" size="sm" onClick={() => send(prompts[index]!.label)}>{prompts[index]!.label}</Button>)}
        </div>
        <Form className="agent-demo-composer" onSubmit={event => {
          event.preventDefault();
          send(draft);
          composer.current?.focus({ preventScroll: true });
          setDrafts(previous => ({ ...previous, [selected]: "" }));
        }}>
          <Input ref={composer} aria-label="Message Mico" placeholder={`Message ${current.name}`} value={draft} maxLength={1000}
            onChange={event => setDrafts(previous => ({ ...previous, [selected]: event.target.value }))} />
          <IconButton type="submit" variant="primary" aria-label="Send message" disabled={!draft.trim()}><ArrowUp size={17} /></IconButton>
        </Form>
        <small className="mission-note">Interactive demo · Sample replies</small>
      </div>
      {brief && <aside className="mission-output" aria-label="Launch brief preview">
        <Button ref={back} variant="ghost" size="sm" onClick={() => showBrief(false)}><ArrowLeft size={14} />Back to team</Button>
        <div className="mission-document">
          <Heading as="h3">Search beta · Launch brief</Heading>
          <Text>Can people find an old note in under 30 seconds?</Text>
          <ol>
            <li><strong>Monday</strong> Invite 20 testers to try search.</li>
            <li><strong>Wednesday</strong> Ask each tester to find a note from last month. Time the search.</li>
            <li><strong>Friday</strong> Expand the beta if at least 16 testers hit the target.</li>
          </ol>
          <Text>“Find any note with just a few words.”</Text>
        </div>
      </aside>}
    </div>
  </figure>;
}
