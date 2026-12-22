import { useState } from "react";
import { ArrowUpRight, Check, ChevronDown } from "lucide-react";
import { Button, Disclosure, DisclosureSummary, FieldLabel, Heading, Link, Select, Text } from "../ui/primitives";
import { MicoAvatar } from "./AgentHeroDemo";
import { MarketingHeader, MarketingFooter, MARKETING_AGENT_URL } from "./MarketingHeader";
import { estimateUsage, formatCost, taskExamples } from "./pricing-estimate";
import { usePricingCatalog } from "./use-pricing-catalog";
import "./pricing-page.css";

const questions = [
  [
    "How do you estimate monthly costs?",
    "We ran each example once on Qwen3-0.6B locally on December 22, 2026. We multiply those input and output token counts by the selected model’s current rates, add any per-request fee, then multiply by your daily usage and 30 days. A token is a small piece of text.",
  ],
  [
    "Why might my bill differ?",
    "Other models can count text differently or write longer replies. Each example covers a single text request. An agent may take several steps, use tools or read more context. You pay for actual usage, and rates can change.",
  ],
] as const;

export function PricingPage() {
  const { status, models, updatedAt, retry } = usePricingCatalog();
  const [modelId, setModelId] = useState<string>();
  const [task, setTask] = useState<(typeof taskExamples)[number]>(taskExamples[0]);
  const [daily, setDaily] = useState(10);
  const available = status === "ready" && models.length > 0;
  // Pin the initial choice so a catalog refresh never silently switches models.
  if (available && modelId === undefined) setModelId(models[0]!.id);
  const model = available ? models.find(item => item.id === modelId) : undefined;
  const selected = model && estimateUsage(model, task, daily);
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
            {available && (
              <>
                <FieldLabel htmlFor="pricing-model">Model</FieldLabel>
                <Select id="pricing-model" value={model?.id ?? ""} onChange={event => setModelId(event.target.value)}>
                  {!model && <option value="" disabled>Choose another model</option>}
                  {models.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </Select>
              </>
            )}
            <Heading as="h2" id="pricing-usage-title">What will you use it for?</Heading>
            <div className="pricing-options" role="group" aria-labelledby="pricing-usage-title">
              {taskExamples.map(example => (
                <Button key={example.id} className="marketing-option" variant="ghost"
                  aria-pressed={task.id === example.id} onClick={() => setTask(example)}>
                  <span className="pricing-marker" aria-hidden="true">
                    {task.id === example.id && <Check size={15} strokeWidth={3} />}
                  </span>
                  <span><strong>{example.name}</strong><small>{example.description}</small></span>
                  {model && <span>
                    <strong>{formatCost(estimateUsage(model, example, daily).perTask)}</strong>
                    <small>per example</small>
                  </span>}
                </Button>
              ))}
            </div>
            {model && <div className="pricing-frequency">
              <FieldLabel htmlFor="pricing-daily">Tasks per day</FieldLabel>
              <Select id="pricing-daily" value={daily} onChange={event => setDaily(Number(event.target.value))}>
                {[1, 10, 50].map(value => <option key={value} value={value}>{value}</option>)}
              </Select>
            </div>}
          </section>

          <section className="pricing-summary" aria-live="polite" aria-atomic="true">
            {model && selected ? (
              <>
                <Heading as="h2">Estimated monthly cost</Heading>
                <div className="pricing-total"><strong>{formatCost(selected.total)}</strong> / month</div>
                <Text>{model.name} · {model.maximum ? "Using maximum rates" : "Current rates"}</Text>
                {selected.perTask === 0 && <Text>Free requests are subject to daily limits.</Text>}
                <dl>
                  <div><dt>{task.name} · one example</dt><dd>{formatCost(selected.perTask)}</dd></div>
                  <div><dt>{daily} a day × 30 days</dt><dd>{daily * 30} tasks</dd></div>
                </dl>
                <Text>Based on a local Qwen3-0.6B sample. Actual usage varies by model and task.</Text>
                <Disclosure className="pricing-rates">
                  <DisclosureSummary>See rates and sample size <ChevronDown size={15} /></DisclosureSummary>
                  <dl>
                    <div><dt>Input · {task.input} tokens</dt><dd>{formatCost(Number(model.input) * 1e6)} / 1M</dd></div>
                    <div><dt>Output · {task.output} tokens</dt><dd>{formatCost(Number(model.output) * 1e6)} / 1M</dd></div>
                    {Number(model.request) > 0 && <div><dt>Request fee</dt><dd>{formatCost(Number(model.request))}</dd></div>}
                  </dl>
                </Disclosure>
                {updatedAt !== null && <small>Rates checked <time dateTime={new Date(updatedAt).toISOString()}>
                  {new Date(updatedAt).toLocaleTimeString("en-US")}
                </time></small>}
              </>
            ) : (
              <>
                <Heading as="h2">{status === "loading" ? "Checking current rates…" : available
                  ? "This model is no longer available. Choose another model."
                  : status === "error" ? "We couldn’t load current prices." : "No priced chat models are online."}</Heading>
                <Text>We’ll show the cost when a model and its rates are available.</Text>
                <dl>
                  <div><dt>{task.name} sample</dt><dd>Qwen3-0.6B</dd></div>
                  <div><dt>Text read</dt><dd>{task.input} tokens</dd></div>
                  <div><dt>Text written</dt><dd>{task.output} tokens</dd></div>
                </dl>
                <Text>Measured locally in one text request.</Text>
                {!available && status !== "loading" && <Button variant="secondary" onClick={retry}>Try again</Button>}
              </>
            )}
          </section>
          <div className="pricing-actions">
            <Text>1 Credit = $1 on top-ups. No subscription.</Text>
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
