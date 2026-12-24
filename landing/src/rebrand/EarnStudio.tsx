import { useEffect } from "react";
import { Cpu, Globe2, MonitorDown, Play, Wallet } from "lucide-react";
import { Heading, Link, Text } from "../ui/primitives";
import { EarnMint } from "./EarnMint";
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
    <section className="earn-intro" id="earn-options" aria-labelledby="earn-title">
      <div className="earn-stage">
        <div className="earn-copy">
          <Heading as="h1" id="earn-title">Earn AI Credits with your computer</Heading>
          <Text>Share spare power. Earn Credits for verified AI tasks. Spend them on chats and images.</Text>
          <div className="earn-actions">
            <Link variant="primary" size="xl" href={MARKETING_AGENT_URL}><Globe2 size={17} aria-hidden="true" />Start in browser</Link>
            <Link variant="secondary" size="xl" href="/downloads/desktop"><MonitorDown size={17} aria-hidden="true" />Download app</Link>
          </div>
        </div>
        <EarnMint />
        <div className="earn-start">
          <Text>Sign in and press <Play size={14} fill="currentColor" aria-hidden="true" /> Play next to Earn credits.</Text>
          <Text>In a browser, keep the tab open. Pause anytime.</Text>
        </div>
      </div>
    </section>
    <div id="reward-flow" className="marketing-shell earn-terms">
      <Text><Cpu aria-hidden="true" />Tasks depend on your device and network demand. Waiting earns no Credits.</Text>
      <Text><Wallet aria-hidden="true" />Credits go to your Mycellios wallet. They can’t be exchanged for cash or $SPORE.</Text>
    </div>
    <MarketingFooter />
  </main>;
}
