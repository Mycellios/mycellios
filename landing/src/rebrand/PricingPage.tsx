import { useInitialAnchor } from "./useInitialAnchor";
import { useState } from "react";
import { ArrowRight, ArrowUpRight, Check, ChevronDown, Download } from "lucide-react";
import { Button, Disclosure, DisclosureSummary, FieldLabel, Heading, Link, Select, Text } from "../ui/primitives";
import { MicoAvatar } from "./AgentHeroDemo";
import { MarketingHeader, MarketingFooter, MARKETING_AGENT_URL } from "./MarketingHeader";
import { estimateUsage, formatCost, taskExamples } from "./pricing-estimate";
import { usePricingCatalog } from "./use-pricing-catalog";
import "./pricing-page.css";

const taskAvatars = { email: "writing", research: "research", coding: "planning" };

const questions = [
  [
    "Do I need a subscription?",
    "No. The Mycellios app is free. Paid AI requests draw from your Credit balance at the model’s rates.",
  ],
  [
    "How do you estimate monthly costs?",
    "We ran each example once on Qwen3-0.6B locally on December 22, 2026. We multiply those input and output token counts by the selected model’s current rates, add any per-request fee, then multiply by your daily usage and 30 days. A token is a small piece of text.",
  ],
  [
    "Why might my bill differ?",
    "Other models can count text differently or write longer replies. Each example covers a single text request. An agent may take several steps, use tools or read more context. You pay for actual usage, and rates can change.",
  ],
] as const;

function CreditExamples() {
  const [amount, setAmount] = useState(10);
  return (
    <section className="pricing-credits">
      <div>
        <Heading as="h2">One-time top-ups</Heading>
        <Text>$1 = 1 Credit. Add Credits when you need them.</Text>
        <div className="pricing-amounts" role="group" aria-label="Example top-up amount">
          {[5, 10, 20, 50].map(value => (
            <Button key={value} variant="ghost" aria-pressed={amount === value} onClick={() => setAmount(value)}>
              ${value}
            </Button>
          ))}
        </div>
      </div>
      <div className="pricing-conversion">
        <div aria-live="polite" aria-atomic="true">
          ${amount} <ArrowRight aria-label="buys" strokeWidth={1.5} /> <strong>{amount} Credits</strong>
        </div>
        <Text>Example only. No purchase will be made.</Text>
      </div>
    </section>
  );
}

export function PricingPage() {
  useInitialAnchor();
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
          <Heading as="h1">Free to start. Pay as you go.</Heading>
        </header>

        <section className="pricing-scene">
          <div className="pricing-card">
            <Heading as="h2">Mycellios Agent</Heading>
            <div className="pricing-price"><strong>$0</strong> No subscription</div>
            <Text>The app is free. Paid AI uses Credits.</Text>
            <div className="pricing-actions">
              <Link href={MARKETING_AGENT_URL} variant="primary" size="xl">
                Start free <ArrowUpRight size={18} aria-hidden="true" />
              </Link>
              <Link href="/downloads/desktop" variant="secondary" size="xl">
                <Download size={17} aria-hidden="true" /> Download for desktop
              </Link>
            </div>
            <Text>Eligible verified new accounts receive a one-time gift of <strong>0.20 promotional Credits</strong>.</Text>
          </div>
          <img src="/assets/landing/mico-studio.webp" width="1280" height="1024" alt="" fetchPriority="high" />
        </section>

        <CreditExamples />

        <section className="pricing-calculator">
          <Heading as="h2" id="pricing-model-title">Estimate your AI costs</Heading>
          {available ? (
            <div className="pricing-layout">
              <div className="pricing-usage">
                <Heading as="h3" id="pricing-usage-title">What will you use it for?</Heading>
                {model && <div className="pricing-options" role="group" aria-labelledby="pricing-usage-title">
                  {taskExamples.map(example => (
                    <Button key={example.id} className="marketing-option" variant="ghost"
                      aria-pressed={task.id === example.id} onClick={() => setTask(example)}>
                      <MicoAvatar name={taskAvatars[example.id]} />
                      <span><strong>{example.name}</strong><small>{example.description}</small></span>
                      <span className="pricing-marker" aria-hidden="true">
                        {task.id === example.id && <Check size={15} strokeWidth={3} />}
                      </span>
                    </Button>
                  ))}
                </div>}
                <div className="pricing-fields">
                  <div>
                    <FieldLabel htmlFor="pricing-model">Model</FieldLabel>
                    <Select id="pricing-model" value={model?.id ?? ""} onChange={event => setModelId(event.target.value)}>
                      {!model && <option value="" disabled>Choose another model</option>}
                      {models.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </Select>
                  </div>
                  {model && <div>
                    <FieldLabel htmlFor="pricing-daily">Tasks per day</FieldLabel>
                    <Select id="pricing-daily" value={daily} onChange={event => setDaily(Number(event.target.value))}>
                      {[1, 10, 50].map(value => <option key={value} value={value}>{value}</option>)}
                    </Select>
                  </div>}
                </div>
              </div>
              <div className="pricing-summary" aria-live="polite" aria-atomic="true">
                {model && selected ? (
                  <>
                    <Heading as="h3">Estimated monthly cost</Heading>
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
                ) : <Text>This model is no longer available. Choose another model.</Text>}
              </div>
            </div>
          ) : (
            <div className="pricing-status" aria-live="polite">
              <Text>{status === "loading" ? "Checking current rates…" : status === "error"
                ? "We couldn’t load current prices." : "No priced chat models are online."}</Text>
              {status === "loading"
                ? <Text>{taskExamples.map(example => example.name).join(" · ")}</Text>
                : <Button variant="secondary" onClick={retry}>Try again</Button>}
            </div>
          )}
        </section>

        <section className="pricing-questions">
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
