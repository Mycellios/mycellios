import { useEffect } from "react";
import { ArrowDown, ArrowUpRight, Calculator, ChevronDown, Globe2, MonitorUp } from "lucide-react";
import { Disclosure, DisclosureSummary, Heading, Link, Text } from "../ui/primitives";
import { FieldHero, WorldCard, world } from "./FieldHero";
import { MARKETING_AGENT_URL, MarketingHeader, MarketingFooter } from "./MarketingHeader";
import { ComputeCalculator } from "./ComputeCalculator";
import "./earn-marketing.css";

export function EarnStudio() {
  // Direct links can arrive before this lazy route has mounted.
  useEffect(() => {
    if (window.location.hash === "#earn-options") document.getElementById("earn-options")?.scrollIntoView();
  }, []);

  return <main className="marketing-page earn-marketing" data-qa="earn">
    <MarketingHeader active="earn" />
    <div className="marketing-shell">
      <FieldHero cover={world("earn")}>
        <Heading as="h1">Share your computer. Earn Credits.</Heading>
        <Text>Let Mycellios use spare computing power for AI tasks. Earn Credits for completed, verified work and spend them on your Micos.</Text>
        <Link variant="primary" size="xl" href="#earn-options">See how to start<ArrowDown size={15} /></Link>
      </FieldHero>
      <section className="earn-marketing-options" id="earn-options" aria-labelledby="earn-options-title">
        <Heading as="h2" id="earn-options-title">How do you want to earn Credits?</Heading>
        <Text>Trying it for the first time? Start in your browser. You can pause at any time.</Text>
        <div className="world-grid">
          <WorldCard heading="h3" href={MARKETING_AGENT_URL} icon={Globe2} category="No installation" cover={world("browser")}
            title="Use your browser" action="Open Mycellios"
            description="Sign in and press Play next to Earn credits. Keep the tab open while you share." />
          <WorldCard heading="h3" href="/downloads/desktop" icon={MonitorUp} category="App installation" cover={world("desktop")}
            title="Use the desktop app" action="Get the desktop app"
            description="Prefer a separate app? Download it for your computer, install it and sign in. Press Play next to Earn credits." />
        </div>
      </section>
      <section className="earn-steps" aria-labelledby="earn-steps-title">
        <Heading as="h2" id="earn-steps-title">What happens after you press Play?</Heading>
        <ol>
          <li><strong>Your device waits for work</strong><Text>Tasks depend on device compatibility and network demand. Waiting time earns no Credits.</Text></li>
          <li><strong>Mycellios checks the work</strong><Text>Once your computer completes an AI task, the network verifies the result.</Text></li>
          <li><strong>Credits go to your wallet</strong><Text>Spend them on your Micos. Credits are separate from $SPORE and aren’t cash payments.</Text>
            <Link href="/spore/rewards">Compare Credits and $SPORE<ArrowUpRight size={14} /></Link>
          </li>
        </ol>
      </section>
      <Disclosure className="earn-rental">
        <DisclosureSummary>
          <Calculator size={21} aria-hidden="true" />
          <span>Compare GPU rental costs<small>See what renting a similar GPU would cost. This calculator doesn’t predict your earnings.</small></span>
          <ChevronDown size={18} aria-hidden="true" />
        </DisclosureSummary>
        <ComputeCalculator showConnect={false} />
      </Disclosure>
    </div>
    <MarketingFooter />
  </main>;
}
