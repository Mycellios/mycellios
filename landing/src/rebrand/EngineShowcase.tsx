import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUpRight, Pause, Play } from "lucide-react";
import { Button, Heading, Link, Text } from "../ui/primitives";
import { AGENT_URL } from "./AssemblageAgent";

const assets = "/assets/landing/showcase-262cd410/";
const styles = ["Synthwave", "Noir", "Pop art", "Galaxy", "Paper", "3D"];
const path = (style: string) => assets + "style-" + style.toLowerCase().replace(" ", "");

function useVisible(element: { current: HTMLElement | null }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let inside = false;
    const update = () => setVisible(inside && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      inside = !!entry?.isIntersecting;
      update();
    });
    observer.observe(element.current!);
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, [element]);
  return visible;
}

function Film() {
  const [style, select] = useState("Synthwave");
  const [paused, pause] = useState(() => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [square, setSquare] = useState(() => typeof matchMedia === "function" && matchMedia("(max-width: 600px)").matches);
  const video = useRef<HTMLVideoElement>(null);
  const visible = useVisible(video);
  const clip = path(style) + (square ? "-1x1.webm" : "-16x9.webm");
  useEffect(() => {
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const mobile = matchMedia("(max-width: 600px)");
    const motion = () => pause(reduced.matches);
    const resize = () => setSquare(mobile.matches);
    reduced.addEventListener("change", motion);
    mobile.addEventListener("change", resize);
    return () => {
      reduced.removeEventListener("change", motion);
      mobile.removeEventListener("change", resize);
    };
  }, []);
  useEffect(() => {
    const player = video.current!;
    let active = true;
    if (player.getAttribute("src") !== clip) {
      player.removeAttribute("src");
      player.load();
    }
    if (visible && !paused) {
      if (!player.hasAttribute("src")) player.src = clip;
      void player.play().catch(() => { if (active) pause(true); });
    }
    return () => { active = false; player.pause(); };
  }, [clip, visible, paused]);
  return <div className="engine-film">
    <div className="engine-frame">
      <video ref={video} muted loop playsInline poster={path(style) + ".webp"} aria-label={style + " lighthouse animation"} />
      <Button onClick={() => pause(!paused)} aria-label={paused ? "Play video" : "Pause video"}>
        {paused ? <Play size={16}/> : <Pause size={16}/>} {style}
      </Button>
    </div>
    <div className="engine-looks" role="group" aria-label="Video style">
      {styles.map(name => <Button key={name} aria-pressed={style === name} aria-label={name} onClick={() => select(name)}>
        <img src={path(name) + ".webp"} loading="lazy" alt="" />
      </Button>)}
    </div>
  </div>;
}

function Voice() {
  const card = useRef<HTMLDivElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const visible = useVisible(card);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => { if (!visible) audio.current?.pause(); }, [visible]);
  function toggle() {
    const player = audio.current!;
    if (!player.paused) return player.pause();
    setError(false);
    void player.play().catch(e => { if (e.name !== "AbortError") setError(true); });
  }
  return <div ref={card} className="engine-voice">
    <img src={path("Paper") + ".webp"} loading="lazy" alt="A sailboat passing a paper lighthouse at sunset" />
    <div>
      <audio ref={audio} src={assets + "voice-natural.mp3"} preload="none"
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
      <Button variant="ghost" onClick={toggle} aria-label={playing ? "Pause Spanish voice" : "Play Spanish voice"}>
        {playing ? <Pause size={16}/> : <Play size={16}/>} {error ? "Retry audio" : "Spanish voice"}
      </Button>
      <Text lang="es">«La luz del faro nos guiaba entre las estrellas.»</Text>
    </div>
  </div>;
}

export function Uses() {
  return <section className="home-shell engine-section" id="engine-uses" aria-labelledby="uses-title">
    <Heading id="uses-title">One scene. Six styles.</Heading>
    <div className="engine-caption">
      <Text>Explore images, video and voice from Agent’s local video studio.</Text>
      <Link href={AGENT_URL}>Open Agent <ArrowUpRight size={16}/></Link>
    </div>
    <div className="engine-mosaic">
      <Film />
      <Voice />
    </div>
    <div className="engine-examples">
      <div><Link href={AGENT_URL}>Try chat <ArrowUpRight size={16}/></Link>
        <Text>“Who’s handling launch?”</Text><strong>Maya ships the homepage Friday.</strong>
      </div>
      <div><Link href="#build-api">See code <ArrowDown size={16}/></Link>
        <code>classify("Charged twice")</code><strong>→ “billing”</strong>
      </div>
    </div>
  </section>;
}
