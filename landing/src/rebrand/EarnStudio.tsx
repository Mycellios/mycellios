import { useEffect } from "react";
import { Globe2, MonitorDown, Play, Cpu, Wallet, MousePointerClick } from "lucide-react";
import { Heading, Link, Text } from "../ui/primitives";
import { WorldCover, world } from "./FieldHero";
import { MARKETING_AGENT_URL, MarketingHeader, MarketingFooter } from "./MarketingHeader";
import "./earn-marketing.css";

export function EarnStudio() {
  // Keep existing bookmarks usable when this lazy route mounts.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id === "earn-options" || id === "reward-flow") document.getElementById(id)?.scrollIntoView();
  }, []);

  return <main className="marketing-page earn-marketing" data-qa="earn">
    <MarketingHeader active="earn" />
    <div className="marketing-shell">
      <section className="earn-intro" id="earn-options" aria-labelledby="earn-title">
        <div className="earn-landscape" aria-hidden="true">
          <WorldCover src={world("earn")} />
          <svg viewBox="0 0 100 100" className="earn-stars" fill="currentColor">
            <path d="M25 12Q26 30 41 32Q26 34 25 52Q24 34 9 32Q24 30 25 12M58 5Q59 14 66 15Q59 16 58 25Q57 16 50 15Q57 14 58 5" />
          </svg>
        </div>
        <div className="earn-copy">
          <Heading as="h1" id="earn-title">Earn AI <span>Credits</span></Heading>
          <Text>Put your computer’s spare power to work on AI tasks. Spend the Credits you earn on your Micos.</Text>
          <div className="earn-actions">
            <Link variant="primary" size="xl" href={MARKETING_AGENT_URL}><Globe2 size={17} aria-hidden="true" />Start in browser</Link>
            <Link variant="secondary" size="xl" href="/downloads/desktop"><MonitorDown size={17} aria-hidden="true" />Download app</Link>
          </div>
        </div>
      </section>
      <div id="reward-flow" className="earn-terms">
        <div>
          <MousePointerClick aria-hidden="true" />
          <Heading as="h2">You’re in control</Heading>
          <Text>Sign in and press <Play size={12} fill="currentColor" aria-hidden="true" /> Play next to Earn credits. In a browser, keep the tab open. Pause anytime.</Text>
        </div>
        <div>
          <Cpu aria-hidden="true" />
          <Heading as="h2">Only verified work counts</Heading>
          <Text>Tasks depend on your device and network demand. Waiting earns no Credits.</Text>
        </div>
        <div>
          <Wallet aria-hidden="true" />
          <Heading as="h2">Credits go to your wallet</Heading>
          <Text>Use them in Mycellios. They can’t be exchanged for cash or $SPORE.</Text>
        </div>
      </div>
    </div>
    <MarketingFooter />
  </main>;
}
