import { ArrowRight, LockKeyhole } from "lucide-react";
import { Button, Heading, Link, Text } from "../ui/primitives";
import { FieldHero, world } from "./FieldHero";
import { MarketingFooter, MarketingHeader } from "./MarketingHeader";
import { RewardsPage } from "./RewardsPage";
import "./spore-studio.css";

const steps = [
  ["01", "Commit", "Choose an amount only after the SPORE ledger and custody contracts are live."],
  ["02", "Mature", "A future activation window can separate new deposits from established participation."],
  ["03", "Verify work", "Rewards would depend on paid, verifiable compute. Raw usage and circular activity would not qualify."],
  ["04", "Claim or compound", "Claiming and compounding remain disabled until custody, accounting and audits are complete."],
] as const;

export function SporeStudio() {
  if (window.location.pathname.endsWith("/rewards")) return <RewardsPage />;
  return <main className="marketing-page staking-page">
    <MarketingHeader active="staking" />
    <div className="marketing-shell">
      <FieldHero cover={world("spore")}>
        <Heading as="h1">Grow with<br />$SPORE.</Heading>
        <Text>A proposed way to stake tokens from your own wallet and participate in the network. Token issuance, staking and contributor rewards are still in development.</Text>
        <Link href="/spore/rewards">Explore proposed rewards <ArrowRight size={16} /></Link>
      </FieldHero>
      <section className="staking-status">
        <LockKeyhole aria-hidden="true" />
        <div>
          <Heading as="h2">Staking is coming soon.</Heading>
          <Text>Staking will open only after independent checks of the contract, custody, funding and legal requirements. We’ll publish the terms before activation.</Text>
        </div>
        <Button type="button" disabled>Coming soon</Button>
      </section>
      <section className="staking-steps">
        <Heading as="h2">How staking could work</Heading>
        <ol>{steps.map(([id, title, copy]) => <li key={id}>
          <span aria-hidden="true">{id}</span>
          <Heading as="h3">{title}</Heading>
          <Text>{copy}</Text>
        </li>)}</ol>
      </section>
    </div>
    <MarketingFooter />
  </main>;
}
