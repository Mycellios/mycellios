import { ArrowRight, ArrowUpRight, ChevronDown, Sprout, Wallet } from "lucide-react";
import { Card, Disclosure, DisclosureSummary, Heading, Link, Text } from "../ui/primitives";
import { MarketingFooter, MarketingHeader, SOURCE_URL } from "./MarketingHeader";
import { WorldCover, world } from "./FieldHero";
import "./rewards-page.css";

const questions = [
  ["How do I start earning Credits?", "Open Mycellios in your browser or desktop app, sign in and press Play next to Earn credits. Keep the browser tab open if you use it. You can pause at any time."],
  ["Why is my device connected but not earning?", "The network needs a request that matches your device. Time spent waiting earns nothing. Credits go to your Mycellios wallet after the work is completed and verified."],
  ["Can I exchange Credits for cash or Spore?", "Credits pay for AI use inside Mycellios. They are separate from Spore. Earning Credits gives you no claim to future tokens or cash payouts."],
  ["What would qualify for Spore rewards?", "The proposal would link rewards to verified work on paid requests. Eligibility and rates are undecided. There is no token price, payout schedule or guaranteed return."],
] as const;

export function RewardsPage() {
  return <main className="marketing-page rewards-page">
    <MarketingHeader active="rewards" />
    <div className="marketing-shell">
      <header className="reward-intro">
        <Heading as="h1">What can you earn?</Heading>
        <Text>Share computing power to earn AI Credits. Spore is a separate proposal.</Text>
      </header>
      <section className="reward-pair" aria-label="Compare reward types">
        <Card className="reward-card">
          <WorldCover src={world("rewards")} />
          <span className="reward-label"><Wallet size={16} />Available now</span>
          <div>
            <Heading as="h2">AI Credits</Heading>
            <Text>Earn Credits when your device completes verified work. Spend them on AI with your Micos.</Text>
            <Link variant="primary" size="xl" href="/earn">See how to contribute <ArrowRight size={17} /></Link>
          </div>
        </Card>
        <Card className="reward-card reward-spore">
          <WorldCover src={world("spore")} />
          <span className="reward-label"><Sprout size={16} />Proposed</span>
          <div>
            <Heading as="h2">Spore rewards</Heading>
            <Text>Spore is a proposed network token. The rewards program is not active and there’s nothing to claim today.</Text>
            <Link href={`${SOURCE_URL}/blob/main/docs/STATUS_AND_EVIDENCE.md`}>Check project status <ArrowUpRight size={16} /></Link>
          </div>
        </Card>
      </section>
      <section className="reward-questions" id="reward-flow" aria-labelledby="reward-questions-title">
        <Heading as="h2" id="reward-questions-title">How rewards work</Heading>
        <div>{questions.map(([question, answer]) =>
          <Disclosure key={question} name="rewards-faq" className="ui-animated-disclosure">
            <DisclosureSummary>{question}<ChevronDown size={18} aria-hidden="true" /></DisclosureSummary>
            <div className="ui-disclosure-body"><Text>{answer}</Text></div>
          </Disclosure>
        )}</div>
      </section>
    </div>
    <MarketingFooter />
  </main>;
}
