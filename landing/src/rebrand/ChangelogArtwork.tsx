import { memo, useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { IconButton } from "../ui/primitives";
import { Spores, world } from "./FieldHero";

export const ChangelogArtwork = memo(function ChangelogArtwork() {
  const root = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const art = root.current;
    if (!art) return;

    let inView = typeof IntersectionObserver === "undefined";
    const sync = () => setVisible(inView && !document.hidden);
    const observer = inView ? null : new IntersectionObserver(([entry]) => {
      inView = !!entry?.isIntersecting;
      sync();
    });
    observer?.observe(art);
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  return <div className="changelog-art" ref={root} data-playing={visible && !paused}>
    <div className="world-scene" aria-hidden="true">
      <img className="changelog-glade" src={world("glade")} alt="" />
      <img data-layer="center" src={world("parasol")} alt="" />
      <img data-layer="right" src={world("trumpet")} alt="" />
      <img data-layer="left" src={world("bell")} alt="" />
      <img className="changelog-ferns" src={world("ferns")} alt="" />
      <Spores />
    </div>
    <IconButton className="changelog-motion" variant="ghost" aria-label={paused ? "Play mushroom animation" : "Pause mushroom animation"}
      onClick={() => setPaused(value => !value)}>
      {paused ? <Play size={16} /> : <Pause size={16} />}
    </IconButton>
  </div>;
});
