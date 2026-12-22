import { ArrowUp, RotateCcw, BatteryFull, Signal, Wifi } from "lucide-react";
import { Button, Textarea } from "../ui/primitives";
import { MicoAvatar } from "./AgentHeroDemo";
import "./engine-chat.css";

export default function EngineChat({ prompt, reply, words, stage, onNext, onSend }: {
  prompt: string;
  reply: string;
  words: number;
  stage: number;
  onNext: () => void;
  onSend: () => void;
}) {
  return <div className="origin-device">
    <div className="engine-chat">
    <div className="phone-system" aria-hidden="true">
      <span>9:41</span><Signal size={10}/><Wifi size={10}/><BatteryFull size={12}/>
    </div>
    <div className="engine-chat-heading">
      <MicoAvatar /><strong>Mico</strong>
    </div>
    {stage === 0 ? <>
      <Textarea rows={2} className="journey-input" aria-label="Sample question" value={prompt} readOnly
        onKeyDown={event => { if (event.key === "Enter") onSend(); }} />
      <div className="engine-chat-actions">
        <Button variant="ghost" className="journey-example" aria-label="Next example" onClick={onNext}>
          <RotateCcw size={15} />Try another
        </Button>
        <Button className="journey-send" aria-label="Send sample question" onClick={onSend}><ArrowUp size={20} /></Button>
      </div>
    </> : <>
      <div className="engine-chat-question">{prompt}</div>
      {words === 0
        ? <div className="engine-chat-status">{stage === 2 ? "Receiving reply…" : "Thinking…"}</div>
        : <div className="journey-answer" aria-label={reply}>
          {reply.split(" ").map((word, i) => <span key={i} data-word="" style={{ opacity: i < words ? 1 : 0 }}>{word} </span>)}
        </div>}
    </>}
    <small>Your phone</small>
    </div>
  </div>;
}
