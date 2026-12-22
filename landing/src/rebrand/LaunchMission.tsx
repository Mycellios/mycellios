import "./launch-mission.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { PanelRightOpen, Plus, X, ArrowUp, Bell, Search, SkipForward, FileText, ChevronDown, ArrowLeft, Check, Pause, Play, RotateCcw } from "lucide-react";
import { Button, Disclosure, DisclosureSummary, Form, Heading, IconButton, Input, Link, Text } from "../ui/primitives";
import { AGENT_URL } from "./AssemblageAgent";
import { MicoAvatar } from "./AgentHeroDemo";

// Agent workspace rail artwork, kept local to the standalone landing.
const rail = {
  Micos: <>
    <path d="M3.5 12.5C3.5 7.8 7.3 4 12 4s8.5 3.8 8.5 8.5z" fill="currentColor" fillOpacity={0.2} />
    <path d="M9 12.5v4.5a3 3 0 0 0 6 0v-4.5" />
    <circle cx="9" cy="8.5" r="1" fill="currentColor" stroke="none" />
    <circle cx="14.75" cy="8" r="0.75" fill="currentColor" stroke="none" />
  </>,
  Tasks: <>
    <rect x="4" y="3.5" width="16" height="17" rx="4" fill="currentColor" fillOpacity={0.2} />
    <path d="m8.25 9.5 1.75 1.75 3.5-3.5" />
    <path d="M8.5 15.5h7" />
  </>,
  Library: <>
    <rect x="3" y="4" width="18" height="5" rx="2" />
    <path d="M4.5 9h15v8.5a3 3 0 0 1-3 3h-9a3 3 0 0 1-3-3z" fill="currentColor" fillOpacity={0.2} />
    <path d="M10 13h4" />
  </>,
  Memory: <>
    <path d="M12 12 6.5 6.5M12 12l5.5-5.5M12 12v6" />
    <circle cx="12" cy="12" r="3" fill="currentColor" fillOpacity={0.2} />
    <circle cx="5.5" cy="5.5" r="2" />
    <circle cx="18.5" cy="5.5" r="2" />
    <circle cx="12" cy="19.5" r="2" />
  </>,
} as const;
type View = keyof typeof rail;

const goal = "Help 16 of 20 testers find an old note in under 30 seconds.";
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
  { name: "Research", request: "What should we test based on the feedback?", avatar: "research", work: "Reading feedback", status: "Feedback reviewed", finding: "People forget folder names.", detail: feedback, duration: 12, suggestions: [2, 3] },
  { name: "Planning", request: "Plan the test and set a success target.", avatar: "planning", work: "Planning the beta", status: "Schedule ready", finding: "Test Wednesday, review Friday.", detail: plan, duration: 25, suggestions: [0, 3] },
  { name: "Writing", request: "Draft a short invitation for Wednesday’s test.", avatar: "writing", work: "Writing the invite", status: "Draft ready", finding: "Invitation drafted.", detail: invite, duration: 38, suggestions: [1, 2] },
];
const micos = [{ name: "My Mico", avatar: "mico", finding: goal, suggestions: [0, 1] }, ...crew];
type Turn = { question: string; answer: string; fallback: boolean };
const finish = crew[2]!.duration;

export default function LaunchMission() {
  const root = useRef<HTMLElement>(null);
  const [tick, setTick] = useState(finish);
  const [approved, setApproved] = useState(false);
  const [revised, setRevised] = useState(false);
  const [replay, setReplay] = useState(0);
  const [jump, setJump] = useState(0);
  const card = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(false);
  const [view, setView] = useState<View>("Micos");
  const [tools, setTools] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const closeTools = useRef<HTMLButtonElement>(null);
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
  const helper = crew[selected - 1];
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
  function sidebarStatus(member: typeof crew[number]) {
    if (tick < member.duration) return member.work + "…";
    if (member.avatar === "writing") return approved ? "Approved" : revised ? "Draft revised" : member.status;
    return member.status;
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
    if (box) box.scrollTop = done && (turns.length || (selected === 0 && replay > 0)) ? box.scrollHeight : 0;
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
    setView("Micos");
    if (!matchMedia("(min-width: 1200px)").matches) setTools(false);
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

  function openList(next: View) {
    setView(next);
    setQuery("");
    setBrief(false);
    setTools(false);
    setListOpen(matchMedia("(max-width: 760px)").matches);
    requestAnimationFrame(() => list.current?.focus({ preventScroll: true }));
  }

  function showTools(open: boolean) {
    setBrief(false);
    setTools(open);
    requestAnimationFrame(() => (open ? closeTools : toggle).current?.focus({ preventScroll: true }));
  }

  const briefOrigin = useRef<HTMLButtonElement | null>(null);
  function showBrief(open: boolean) {
    if (open) {
      setTick(finish);
      setListOpen(false);
      briefOrigin.current = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    }
    setBrief(open);
    requestAnimationFrame(() => {
      const origin = briefOrigin.current;
      const target = origin?.offsetWidth ? origin : closeTools.current ?? file.current ?? toggle.current;
      (open ? back.current : target)?.focus({ preventScroll: true });
    });
  }

  return <figure ref={root} className="agent-demo-figure mission" data-tools={tools && !brief} data-list={listOpen} data-running={running} data-brief={brief} aria-label="Example launch project">
    <div className="agent-demo-window mission-window" data-ui="agent-product-demo">
      <nav className="mission-rail" aria-label="Workspace">
        {(Object.keys(rail) as View[]).map(name => <IconButton key={name} variant="ghost" title={name}
          aria-label={name} aria-current={view === name ? "page" : undefined}
          onClick={() => { setView(name); setQuery(""); setBrief(false); }}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{rail[name]}</svg>
        </IconButton>)}
      </nav>
      <aside ref={list} className="mission-sidebar" aria-label="Workspace list" tabIndex={-1}
        onKeyDown={event => { if (listOpen && event.key === "Escape") closeList(); }}>
        <IconButton className="mission-back" aria-label="Back to chat" variant="ghost" onClick={() => closeList()}><ArrowLeft size={20} /></IconButton>
        <strong>{view}</strong>
        {view === "Tasks" && <>
          <small>Search beta</small>
          {crew.map((member, index) => <Button key={member.avatar} variant="ghost" onClick={() => choose(index + 1)}>
            <MicoAvatar name={member.avatar} /><span>{member.work}<small>{sidebarStatus(member)}</small></span>
          </Button>)}
          {shortcut}
          <Text>Friday · Review the results with Planning.</Text>
        </>}
        {view === "Library" && <>
          <small>Search beta</small>
          <Button variant="ghost" onClick={() => showBrief(true)}><FileText size={18} />Launch brief.md</Button>
          <Button variant="ghost" onClick={() => choose(3)}><FileText size={18} />Invitation draft</Button>
        </>}
        {view === "Memory" && <div className="mission-memory">
          <strong>Search beta</strong><Text>{feedback}</Text><Text>{goal}</Text>
          <Button variant="ghost" onClick={() => choose(1)}>View research</Button>
        </div>}
        {view === "Micos" && <>
          <div className="mission-search"><Search size={16} /><Input type="search" aria-label="Search Micos" placeholder="Search Micos" value={query} onChange={event => setQuery(event.target.value)} /></div>
          {shortcut}
          <small>Conversations</small>
          {matches.map(mico => {
            const index = micos.indexOf(mico);
            const member = crew[index - 1];
            const preview = member ? sidebarStatus(member) : done ? "Search beta" : "Coordinating…";
            return <Button key={mico.avatar} variant="ghost" aria-label={mico.name} aria-pressed={selected === index} onClick={() => choose(index)}>
              <MicoAvatar name={mico.avatar} /><span><strong>{mico.name}</strong><small>{preview}</small></span>
            </Button>;
          })}
          {!matches.length && <small>No matching Micos.</small>}
        </>}
      </aside>
      <div className="mission-chat">
        <div className="mission-toolbar">
          <IconButton className="mission-back" ref={listButton} aria-label="Choose Mico" variant="ghost" onClick={() => {
            setView("Micos");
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
            <IconButton ref={toggle} variant="ghost" aria-label="Chat tools" aria-expanded={tools && !brief} onClick={() => showTools(!tools || brief)}><PanelRightOpen size={17} /></IconButton>
          </div>
        </div>
        <div ref={messages} className="mission-body" role="log" aria-label="Conversation" tabIndex={0}>
          {!helper ? <>
            <div className="mission-goal">
              <Heading as="h3">Plan a search beta</Heading>
              <Text>{goal}</Text>
            </div>
            <div className="mission-crew" key={replay}>
              {crew.map(member => {
                const ready = tick >= member.duration;
                const detail = member.avatar === "writing" ? invitation : member.detail;
                return <Disclosure key={member.avatar} className="mission-member" data-ready={ready}>
                  <DisclosureSummary>
                    <MicoAvatar name={member.avatar} />
                    <span className="mission-result">
                      <strong>{member.name}{ready && <Check size={15} aria-hidden />}</strong>
                      <small>{progress(member)}</small>
                    </span>
                    <ChevronDown size={15} aria-hidden />
                  </DisclosureSummary>
                  <Text>{ready ? detail : progress(member)}</Text>
                </Disclosure>;
              })}
            </div>
            {done && <>
              <svg className="mission-connectors" viewBox="0 0 600 40" preserveAspectRatio="none" fill="none" stroke="currentColor" aria-hidden>
                <path vectorEffect="non-scaling-stroke" d="M100 0 Q100 20 120 20 H280 Q300 20 300 40 M500 0 Q500 20 480 20 H320 Q300 20 300 40 M300 0 V40" />
              </svg>
              <div ref={card} className="mission-review" role="group" aria-label="Invitation review" tabIndex={-1}
                data-state={approved ? "approved" : revised ? "revised" : "pending"}>
                <div className="mission-review-title"><strong>Beta invitation</strong></div>
                <Text>{invitation}</Text>
                <div role="status">{approved ? "Approved · Nothing was sent" : revised ? "Shorter draft · Needs your approval" : "Needs your approval"}</div>
                <div className="mission-actions">
                  {!approved && <>
                    <Button size="sm" variant="primary" onClick={() => {
                      setApproved(true);
                      card.current?.focus({ preventScroll: true });
                    }}>Approve</Button>
                    {!revised && <Button size="sm" variant="secondary" onClick={() => {
                      setRevised(true);
                      card.current?.focus({ preventScroll: true });
                    }}>Request changes</Button>}
                  </>}
                  <Button ref={file} className="mission-file" size="sm" variant="ghost" aria-label="Open launch brief" aria-expanded={brief} onClick={() => showBrief(!brief)}>
                    <FileText size={15} /><span>Launch brief</span>
                  </Button>
                </div>
              </div>
            </>}
          </> : <>
            <div className="agent-demo-message agent-demo-user">{helper.request}</div>
            <div className="mission-reply">{progress(helper)}</div>
            <div className="mission-reply">{helper.avatar === "writing" ? invitation : helper.detail}</div>
            {helper.avatar === "planning" && <div className="mission-reply">{goal}</div>}
            <Button className="mission-file" variant="secondary" onClick={() => choose(0)}>Return to the beta plan</Button>
          </>}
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
          <IconButton type="button" variant="ghost" aria-label="View project brief" onClick={() => showBrief(true)}><Plus size={18} /></IconButton>
          <Input ref={composer} aria-label="Message Mico" placeholder="Ask a question" value={draft} maxLength={1000}
            onChange={event => setDrafts(previous => ({ ...previous, [selected]: event.target.value }))} />
          <IconButton type="submit" variant="primary" aria-label="Send message" disabled={!draft.trim()}><ArrowUp size={17} /></IconButton>
        </Form>
        <small className="mission-note">Interactive demo · Sample replies</small>
      </div>
      {tools && !brief && <aside className="mission-output mission-tools" aria-label="Project tools"
        onKeyDown={event => { if (event.key === "Escape") showTools(false); }}>
        <header><strong>Search beta</strong><IconButton ref={closeTools} variant="ghost" aria-label="Close tools" onClick={() => showTools(false)}><X size={16} /></IconButton></header>
        <div>
          <Button variant="ghost" onClick={() => openList("Micos")}><Bell size={16} /><span>Conversations<small>{current.name}</small></span></Button>
          <Button variant="ghost" aria-label="Preview project document" onClick={() => showBrief(true)}><FileText size={16} /><span>Library<small>Launch brief.md</small></span></Button>
          <Button variant="ghost" onClick={() => openList("Tasks")}><Check size={16} /><span>Planned review<small>Friday · Search beta</small></span></Button>
        </div>
        <section className="mission-schedule">
          <strong>Launch schedule</strong>
          <ol>
            <li><b>Mon</b> Invite 20 testers</li>
            <li><b>Wed</b> Time each search</li>
            <li><b>Fri</b> Review results</li>
          </ol>
        </section>
      </aside>}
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
