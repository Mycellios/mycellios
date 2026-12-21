import { useEffect } from "react";
import { Globe2, MonitorDown, Play } from "lucide-react";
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
        <WorldCover src={world("earn")} />
        <div className="earn-copy">
          <Heading as="h1" id="earn-title">Earn AI Credits</Heading>
          <Text>Share spare computing power for AI tasks. Earn Credits for verified work and spend them on your Micos.</Text>
          <div className="earn-actions">
            <Link variant="primary" size="xl" href={MARKETING_AGENT_URL}><Globe2 size={17} aria-hidden="true" />Start in browser</Link>
            <Link variant="secondary" size="xl" href="/downloads/desktop"><MonitorDown size={17} aria-hidden="true" />Download app</Link>
          </div>
          <Text className="earn-instruction">Sign in and press <strong><Play size={12} fill="currentColor" aria-hidden="true" /> Play</strong> next to <strong>Earn credits</strong>. Pause anytime.</Text>
        </div>
      </section>
      <div id="reward-flow" className="earn-terms">
        <Text>In a browser, keep the tab open. Work depends on your device and network demand. Waiting earns no Credits.</Text>
        <Text>Credits are for use in Mycellios. They can’t be exchanged for cash or $SPORE.</Text>
      </div>
    </div>
    <MarketingFooter />
  </main>;
}
