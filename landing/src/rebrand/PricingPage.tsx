import { useState } from "react";
import { ArrowUpRight, Check, ChevronDown } from "lucide-react";
import { Button, Disclosure, DisclosureSummary, Heading, Link, Text } from "../ui/primitives";
import { MicoAvatar } from "./AgentHeroDemo";
import { MarketingHeader, MarketingFooter, MARKETING_AGENT_URL } from "./MarketingHeader";
import { usageExamples, estimateUsage } from "./pricing-estimate";
import "./pricing-page.css";

const money = (value: number) => `$${value.toFixed(2)}`;
const count = (value: number) => value.toLocaleString("en-US");

const questions = [
  [
    "How is the estimate calculated?",
    "We multiply daily text requests by 30 days. Each example request reads 4,000 tokens including context and writes 1,500 tokens. At the default Mycellios network rates of 1 Credit per million input tokens and 4 Credits per million output tokens, that comes to $0.01 per request. The estimate excludes other models, media and tools.",
  ],
  [
    "Why might my actual cost be different?",
    "Your model, the amount of context it reads and the number of steps in a task all affect the cost. A longer task can take several requests. Some models are free. Others have different rates, so check the price of your chosen model in Agent.",
  ],
] as const;

export function PricingPage() {
  const [daily, setDaily] = useState(10);
  const { requests, total, perRequest } = estimateUsage(daily);

  return (
    <main className="marketing-page pricing-page" data-qa="pricing">
      <MarketingHeader active="pricing" />
      <div className="marketing-shell">
        <header className="pricing-hero">
          <Heading as="h1">
            Pricing <MicoAvatar />
          </Heading>
          <Text>The app is free. Pay only for the AI you use.</Text>
        </header>

        <div className="pricing-layout">
          <section className="pricing-usage">
            <Heading as="h2" id="pricing-usage-title">How much will you use it?</Heading>
            <div className="pricing-options" role="group" aria-labelledby="pricing-usage-title">
              {usageExamples.map((example) => {
                const selected = daily === example.daily;
                const estimate = estimateUsage(example.daily);
                return (
                  <Button
                    key={example.name}
                    className="marketing-option"
                    variant="ghost"
                    aria-pressed={selected}
                    onClick={() => setDaily(example.daily)}
                  >
                    <span className="pricing-marker" aria-hidden="true">
                      {selected && <Check size={15} strokeWidth={3} />}
                    </span>
                    <span>
                      <strong>{example.name}</strong>
                      <small>{example.daily} text {example.daily === 1 ? "request" : "requests"} a day</small>
                    </span>
                    <span>
                      <strong>{money(estimate.total)}</strong>
                      <small>per month</small>
                    </span>
                  </Button>
                );
              })}
            </div>
            <Text>
              These are examples at the default Mycellios network rate. Your cost depends on the model, text length and
              number of steps in each task.
            </Text>
          </section>

          <section className="pricing-summary" aria-labelledby="pricing-summary-title">
            <Heading as="h2" id="pricing-summary-title">Estimated monthly cost</Heading>
            <div className="pricing-total" aria-live="polite" aria-atomic="true">
              <strong>{money(total)}</strong> / month
            </div>
            <dl>
              <div>
                <dt>Agent app</dt>
                <dd>$0</dd>
              </div>
              <div>
                <dt>AI usage example <small>{count(requests)} requests × {money(perRequest)}</small></dt>
                <dd>{money(total)}</dd>
              </div>
            </dl>
            <Text>1 Credit = $1 on top-ups. No subscription.</Text>
          </section>
          <div className="pricing-actions">
            <Link href={MARKETING_AGENT_URL} variant="primary" size="xl">
              Start free <ArrowUpRight size={17} aria-hidden="true" />
            </Link>
            <Link href="/downloads/desktop">Download for desktop</Link>
          </div>
        </div>

        <section className="pricing-questions">
          <Text>Eligible verified new accounts receive a one-time gift of <strong>0.20 promotional Credits</strong>.</Text>
          <Heading as="h2">Pricing questions</Heading>
          {questions.map(([question, answer]) => (
            <Disclosure key={question} name="pricing-faq" className="ui-animated-disclosure">
              <DisclosureSummary>
                {question}
                <ChevronDown size={17} aria-hidden="true" />
              </DisclosureSummary>
              <div className="ui-disclosure-body">
                <Text>{answer}</Text>
              </div>
            </Disclosure>
          ))}
        </section>
      </div>
      <MarketingFooter />
    </main>
  );
}
