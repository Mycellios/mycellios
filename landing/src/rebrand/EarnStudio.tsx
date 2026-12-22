import { useEffect } from "react";
import { Globe2, MonitorDown, Play, Cpu, Wallet } from "lucide-react";
import { Heading, Link, Text } from "../ui/primitives";
import { WorldCover } from "./FieldHero";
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
        <WorldCover src="/assets/landing/mycelium-bridge.webp" />
        <div className="earn-copy">
          <Heading as="h1" id="earn-title">Earn AI Credits with your computer</Heading>
          <Text>Let Mycellios use your computer’s spare power for AI tasks. Once the work is verified, you get Credits to spend on AI chats and image generation.</Text>
          <div className="earn-actions">
            <Link variant="primary" size="xl" href={MARKETING_AGENT_URL}><Globe2 size={17} aria-hidden="true" />Start in browser</Link>
            <Link variant="secondary" size="xl" href="/downloads/desktop"><MonitorDown size={17} aria-hidden="true" />Download app</Link>
          </div>
          <div className="earn-start">
            <Text>Sign in and press <Play size={14} fill="currentColor" aria-hidden="true" /> Play next to Earn credits.</Text>
            <Text>In a browser, keep the tab open. Pause anytime.</Text>
          </div>
        </div>
      </section>
      <div id="reward-flow" className="earn-terms">
        <Text><Cpu aria-hidden="true" />Tasks depend on your device and network demand. Waiting earns no Credits.</Text>
        <Text><Wallet aria-hidden="true" />Credits go to your Mycellios wallet. They can’t be exchanged for cash or $SPORE.</Text>
      </div>
    </div>
    <MarketingFooter />
  </main>;
}
