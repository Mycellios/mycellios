import { FieldHero, WorldCard, world } from "./FieldHero";
import { AppWindow, ArrowDown, ArrowUpRight, MonitorUp } from "lucide-react";
import { Heading, Link, Text } from "../ui/primitives";
import { MARKETING_AGENT_URL, MarketingHeader, MarketingFooter } from "./MarketingHeader";
import { ComputeCalculator } from "./ComputeCalculator";
import "./earn-marketing.css";

export function EarnStudio() {
  return <main className="marketing-page earn-marketing" data-qa="earn">
    <MarketingHeader active="earn" />
    <div className="marketing-shell">
      <FieldHero cover={world("earn")}>
        <Heading as="h1">Your GPU.<br />Shared power.</Heading>
        <Text>Put spare capacity to useful work. Choose when you contribute, set your resource limits and explore the economics before you begin.</Text>
        <Link variant="primary" size="xl" href="#earn-options">Choose how to connect<ArrowDown size={15} /></Link>
      </FieldHero>
      <section className="earn-marketing-options" id="earn-options" aria-labelledby="earn-options-title">
        <Heading as="h2" id="earn-options-title">Choose where to contribute.</Heading>
        <Text>Completed, verified inference earns Credits in your Mycellios wallet. Credits are separate from $SPORE. Available work depends on device compatibility and network demand.</Text>
        <div className="world-grid">
          <WorldCard heading="h3" href={MARKETING_AGENT_URL} icon={AppWindow} category="Browser" cover={world("browser")}
            title="In your browser" action="Open Mycellios"
            description="Sign in to Mycellios and press Play next to Earn credits. Keep the tab open while contributing. Pause at any time." />
          <WorldCard heading="h3" href="/downloads/desktop" icon={MonitorUp} category="Desktop" cover={world("desktop")}
            title="On your machine" action="View downloads"
            description="Download Mycellios, sign in and press Play next to Earn credits. Workloads depend on your device." />
        </div>
      </section>
      <section className="earn-marketing-economics" aria-labelledby="earn-economics-title">
        <Heading as="h2" id="earn-economics-title">Run the numbers first.</Heading>
        <Text>Choose a GPU and your daily hours. See the rental reference and the full calculation in one place.</Text>
        <ComputeCalculator />
      </section>
      <section className="earn-marketing-status">
        <Heading as="h2">$SPORE rewards — Coming soon</Heading>
        <Text>Verified inference can earn internal Mycellios Credits. $SPORE issuance, staking and token payouts are coming soon and are separate from wallet Credits. The calculator estimates rental value. Earnings vary with demand and verified work.</Text>
        <Link href="/spore/rewards">Understand the reward model<ArrowUpRight size={15} /></Link>
      </section>
    </div>
    <MarketingFooter />
  </main>;
}
