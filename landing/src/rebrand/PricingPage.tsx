import { MicoAvatar } from "./AgentHeroDemo";
import { useId, useState } from "react";
import { ArrowDown, ArrowUpRight, Check, ChevronDown } from "lucide-react";
import {
  Button,
  Card,
  Disclosure,
  DisclosureSummary,
  Field,
  Heading,
  Input,
  Link,
  Select,
  Text,
} from "../ui/primitives";
import { MarketingHeader, MarketingFooter, MARKETING_AGENT_URL, SOURCE_URL } from "./MarketingHeader";
import { pricingEstimate } from "./pricing-estimate";
import { PROVIDER_RATE_CHECKED_AT, PROVIDER_RATE_PRESETS } from "./provider-rate-presets";
import { scenarioNumber } from "./compute-scenario";
import "./pricing-page.css";

const providers = [
  { id: "custom", name: "Custom rates", href: "/docs" },
  { id: "openai", name: "OpenAI", href: "https://developers.openai.com/api/docs/pricing" },
  { id: "anthropic", name: "Anthropic", href: "https://platform.claude.com/docs/en/about-claude/pricing" },
] as const;

function ProviderEstimator() {
  const id = useId();
  const [hosting, setHosting] = useState("local"),
    [provider, setProvider] = useState("custom"),
    [yearly, setYearly] = useState(false),
    [currency, setCurrency] = useState("USD");
  const [model, setModel] = useState("custom");
  const reference = PROVIDER_RATE_PRESETS.find((item) => item.id === model);
  const [values, setValues] = useState({
    members: "1",
    inputMillions: "1",
    outputMillions: "1",
    inputRate: "",
    outputRate: "",
    hosting: "",
  });
  const estimate = pricingEstimate({ ...values, hosting: hosting === "local" ? "0" : values.hosting, yearly });
  const hostingCost = hosting === "local" ? 0 : scenarioNumber(values.hosting, 1000000);
  const source = providers.find((item) => item.id === provider)!;
  const money = (value: number | null | undefined) =>
    value == null ? "—" : new Intl.NumberFormat("en-US", { style: "currency", currency }).format(value);
  function field(key: keyof typeof values, label: string, max: number) {
    const invalid =
      values[key] !== "" &&
      (scenarioNumber(values[key], max) === null ||
        (key === "members" && (!Number.isInteger(Number(values[key])) || Number(values[key]) < 1)));
    return (
      <Field
        label={label}
        htmlFor={`${id}-${key}`}
        {...(invalid
          ? {
              error:
                key === "members" ? "Enter a whole number from 1 to 1000." : `Enter a value from 0 to ${max}.`,
            }
          : {})}
      >
        <Input
          id={`${id}-${key}`}
          type="number"
          inputMode="decimal"
          min={key === "members" ? 1 : 0}
          max={max}
          step={key === "members" ? 1 : "any"}
          value={values[key]}
          aria-invalid={invalid}
          aria-describedby={invalid ? `${id}-${key}-error` : undefined}
          onChange={(event) => {
            if (key === "inputRate" || key === "outputRate") setModel("custom");
            setValues((current) => ({ ...current, [key]: event.target.value }));
          }}
        />
      </Field>
    );
  }
  return (
    <Disclosure className="pricing-estimator ui-animated-disclosure">
      <DisclosureSummary>
        Already have a provider? Estimate your bill
        <ChevronDown size={18} />
      </DisclosureSummary>
      <div className="ui-disclosure-body">
        <Text>Optional calculator for your own model and hosting bills. It does not quote a Mycellios plan.</Text>
        <div className="pricing-layout">
          <div className="pricing-configuration">
            <section aria-labelledby="pricing-hosting-title">
              <Heading as="h2" id="pricing-hosting-title">
                Where it runs.
              </Heading>
              <Text>Start on your computer, or account for infrastructure you provide.</Text>
              <div className="pricing-options" role="group" aria-label="Hosting choice">
                <Button
                  className="marketing-option"
                  variant="ghost"
                  aria-pressed={hosting === "local"}
                  onClick={() => setHosting("local")}
                >
                  <span>
                    <strong>Your computer</strong>
                    <small>Desktop or browser workspace · existing hardware</small>
                  </span>
                  <span>
                    {hosting === "local" && <Check size={17} />} {money(0)}
                  </span>
                </Button>
                <Button
                  className="marketing-option"
                  variant="ghost"
                  aria-pressed={hosting === "server"}
                  onClick={() => setHosting("server")}
                >
                  <span>
                    <strong>Your server</strong>
                    <small>Use the monthly cost from your hosting provider</small>
                  </span>
                  {hosting === "server" && <Check size={17} />}
                </Button>
              </div>
              {hosting === "server" && field("hosting", `Hosting / month (${currency})`, 1000000)}
            </section>
            <section aria-labelledby="pricing-model-title">
              <Heading as="h2" id="pricing-model-title">
                Your model connection.
              </Heading>
              <Text>
                Enter current API rates for the model you intend to use. Subscription access and API billing can
                have different terms.
              </Text>
              <div className="pricing-fields">
                <Field label="Provider" htmlFor={`${id}-provider`}>
                  <Select
                    id={`${id}-provider`}
                    value={provider}
                    onChange={(event) => {
                      setProvider(event.target.value);
                      setModel("custom");
                      setValues((current) => ({ ...current, inputRate: "", outputRate: "" }));
                    }}
                  >
                    {providers.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Rate currency" htmlFor={`${id}-currency`}>
                  <Select
                    id={`${id}-currency`}
                    value={currency}
                    onChange={(event) => {
                      setCurrency(event.target.value);
                      setModel("custom");
                      setValues((current) => ({ ...current, inputRate: "", outputRate: "" }));
                    }}
                  >
                    <option value="USD">USD</option>
                    <option value="EUR">EUR</option>
                  </Select>
                </Field>
                {provider !== "custom" && (
                  <Field label="Reference model" htmlFor={`${id}-model`}>
                    <Select
                      id={`${id}-model`}
                      value={model}
                      onChange={(event) => {
                        const next = PROVIDER_RATE_PRESETS.find((item) => item.id === event.target.value);
                        setModel(event.target.value);
                        if (next) {
                          setCurrency("USD");
                          setValues((current) => ({
                            ...current,
                            inputRate: String(next.input),
                            outputRate: String(next.output),
                          }));
                        }
                      }}
                    >
                      <option value="custom">Custom rates</option>
                      {PROVIDER_RATE_PRESETS.filter((item) => item.provider === provider).map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                {field("inputRate", `Input / 1M tokens (${currency})`, 10000)}
                {field("outputRate", `Output / 1M tokens (${currency})`, 10000)}
              </div>
              <Link className="pricing-source" href={source.href} target="_blank" rel="noreferrer">
                {provider === "custom" ? "API documentation" : "Check " + source.name + "'s rates"}
                <ArrowUpRight size={13} />
              </Link>
              <Text as="small">
                {reference
                  ? `${reference.name} · ${reference.terms}. Published USD rates checked ${PROVIDER_RATE_CHECKED_AT}; uncached text tokens only. All rates remain editable.`
                  : "Enter your own rates, or choose a published reference model."}
              </Text>
              <Text as="small">
                Use the same currency for all rates. This calculator does not convert currencies.
              </Text>
            </section>
            <section aria-labelledby="pricing-usage-title">
              <Heading as="h2" id="pricing-usage-title">
                How much you use.
              </Heading>
              <Text>Set an expected monthly volume per person. Actual token usage varies by task and model.</Text>
              <div className="pricing-fields">
                {field("members", "People using this setup", 1000)}
                {field("inputMillions", "Input tokens / person / month (millions)", 1000000)}
                {field("outputMillions", "Output tokens / person / month (millions)", 1000000)}
              </div>
            </section>
            <section className="pricing-license">
              <Heading as="h2">Open source, clearly priced.</Heading>
              <Text>
                The repository is released under GPL-3.0. Your model and hosting providers set their own usage
                charges. No paid Mycellios hosting plan or commercial subscription is quoted by this estimate.
              </Text>
              <Link href={`${SOURCE_URL}/blob/main/LICENSE`}>
                Read the license
                <ArrowUpRight size={13} />
              </Link>
            </section>
          </div>
          <aside className="pricing-summary" aria-labelledby="pricing-summary-title">
            <Heading as="h2" id="pricing-summary-title">
              Your estimate
            </Heading>
            <div role="group" aria-label="Estimate period">
              <Button
                className="marketing-toggle"
                variant="ghost"
                aria-pressed={!yearly}
                onClick={() => setYearly(false)}
              >
                Monthly
              </Button>
              <Button
                className="marketing-toggle"
                variant="ghost"
                aria-pressed={yearly}
                onClick={() => setYearly(true)}
              >
                Yearly
              </Button>
            </div>
            <div aria-live="polite" aria-atomic="true">
              <strong>{estimate ? money(estimate.total) : "Add your rates"}</strong>
              <Text>Estimated {yearly ? "annual" : "monthly"} cost</Text>
              <dl>
                <div>
                  <dt>Workspace license</dt>
                  <dd>GPL-3.0</dd>
                </div>
                <div>
                  <dt>Hosting</dt>
                  <dd>{hostingCost === null ? "Add hosting cost" : money(hostingCost * (yearly ? 12 : 1))}</dd>
                </div>
                <div>
                  <dt>Model usage</dt>
                  <dd>{estimate ? money(estimate.modelUsage) : "Add rates"}</dd>
                </div>
                <div>
                  <dt>People</dt>
                  <dd>{values.members || "—"}</dd>
                </div>
              </dl>
              <Text as="small">
                {estimate
                  ? "Arithmetic estimate from your inputs. Taxes, cached tokens, tools, retries, hardware and other provider charges are excluded. Annual view is twelve months with no assumed discount."
                  : "Complete both model rates and any hosting cost to calculate your estimate. Zero is valid for a free rate."}
              </Text>
            </div>
            <Link href={MARKETING_AGENT_URL} variant="primary">
              Open Mycellios Agent
              <ArrowUpRight size={15} />
            </Link>
            <Link href="/downloads/desktop">Download the desktop app</Link>
          </aside>
        </div>
      </div>
    </Disclosure>
  );
}

const examples = [
  {
    task: "Plan a trip",
    mico: "planning",
    prompt: "I have one afternoon in Lisbon. What should I do?",
    answer:
      "Start at Praça do Comércio, walk along the river to Cais do Sodré, then catch the ferry to Cacilhas for a sunset view of the city.",
  },
  {
    task: "Research a purchase",
    mico: "research",
    prompt: "Should I buy a burr or blade coffee grinder?",
    answer:
      "For pour-over, I’d choose a burr grinder. It gives you a more even grind. A blade grinder is usually cheaper if you only brew occasionally.",
  },
  {
    task: "Write an email",
    mico: "writing",
    prompt: "Ask Alex to move our lunch to Friday.",
    answer:
      "Hi Alex, could we move lunch to Friday? I can meet you at the same café at noon. Let me know if another time works better!",
  },
];

function PricingDemo() {
  const [example, setExample] = useState(examples[0]!);
  const [credits, setCredits] = useState(true);
  return (
    <section className="pricing-demo" aria-label="Example tasks and billing">
      <img className="pricing-studio" src="/assets/landing/mico-studio.webp" width="1280" height="1024" alt="" />
      <div className="pricing-workspace" id="how-it-works">
        <div className="pricing-example">
          <div className="pricing-switch" role="group" aria-label="Example task">
            {examples.map((item) => (
              <Button
                variant="ghost"
                key={item.task}
                aria-pressed={example === item}
                onClick={() => setExample(item)}
              >
                {item.task}
              </Button>
            ))}
          </div>
          <div aria-live="polite" aria-atomic="true">
            <div className="pricing-dialogue" key={example.task}>
              <Text>{example.prompt}</Text>
              <div>
                <MicoAvatar name={example.mico} />
                <Text>{example.answer}</Text>
              </div>
            </div>
          </div>
        </div>
        <div className="pricing-billing">
          <div className="pricing-switch" role="group" aria-label="Who bills you">
            <Button variant="ghost" aria-pressed={credits} onClick={() => setCredits(true)}>
              Mycellios Credits
            </Button>
            <Button variant="ghost" aria-pressed={!credits} onClick={() => setCredits(false)}>
              My own provider
            </Button>
          </div>
          <div aria-live="polite" aria-atomic="true">
            {credits ? (
              <div className="pricing-receipt" key="credits">
                <Heading>Example with an external model</Heading>
                <Text>If Mycellios pays an external provider $1.00 including funding and network fees, here’s what you pay.</Text>
                <dl>
                  <div>
                    <dt>Full provider cost</dt>
                    <dd>$1.00</dd>
                  </div>
                  <div>
                    <dt>Mycellios service fee (4%)</dt>
                    <dd>+ $0.04</dd>
                  </div>
                  <div>
                    <dt>Total</dt>
                    <dd>1.04 Credits</dd>
                  </div>
                </dl>
                <Text as="small">
                  This is a fee example, not a price per task. Your cost depends on the model and how much you use it.
                </Text>
              </div>
            ) : (
              <div className="pricing-receipt" key="provider">
                <Heading>Your provider bills you directly</Heading>
                <Text>
                  You pay under your provider’s terms. Check which models your account includes and whether it
                  charges separately for API usage.
                </Text>
                <dl>
                  <div>
                    <dt>Usage rates</dt>
                    <dd>Set by provider</dd>
                  </div>
                  <div>
                    <dt>Bill from</dt>
                    <dd>Your provider</dd>
                  </div>
                </dl>
                <Text as="small">You don’t spend Mycellios Credits on these requests.</Text>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

const questions = [
  [
    "When does the 4% fee apply?",
    "For external AI models managed by Mycellios, you pay the full provider cost plus a 4% service fee. Models running on the Mycellios network have their own rates without that fee. Check the price of your chosen model before you start.",
  ],
  [
    "Can I try Credits first?",
    "Eligible verified new accounts receive 0.20 promotional Credits once. How far they go depends on the model and what you ask it to do.",
  ],
  [
    "Do I need a monthly plan?",
    "You can pay as you go with Credits or connect your own provider. We’ll publish Mycellios subscription prices, included usage and limits here once confirmed.",
  ],
  [
    "Can I use a subscription I already have?",
    "It depends on your provider. A chat subscription may not cover the API connection that lets a Mico use the model. Check your provider’s terms and usage limits.",
  ],
  [
    "Does the estimator create a subscription?",
    "No. It calculates an estimate in your browser. It doesn’t place an order, set up a server or charge you.",
  ],
  [
    "Can I earn Credits by contributing computing power?",
    <>
      Approved work can earn Credits after independent verification. Work isn’t guaranteed, and the estimator
      assumes no earnings. Spore rewards are still planned.{" "}
      <Link href="/earn">Learn about contributing</Link>.
    </>,
  ],
  [
    "What about a larger deployment?",
    <>
      Check the <Link href="/docs">runtime documentation</Link> or{" "}
      <Link href="mailto:hello@mycellios.com">contact the team</Link> to discuss your needs.
    </>,
  ],
] as const;

function AgentLink() {
  return (
    <Link href={MARKETING_AGENT_URL} variant="primary" size="xl">
      Open Mycellios Agent
      <ArrowUpRight size={17} aria-hidden="true" />
    </Link>
  );
}

export function PricingPage() {
  return (
    <main className="marketing-page pricing-page" data-qa="pricing">
      <MarketingHeader active="pricing" />
      <div className="marketing-shell">
        <section className="pricing-hero">
          <Heading as="h1">
            Pay for the AI <br />
            <MicoAvatar /> <span>you use.</span>
          </Heading>
          <Text>
            Micos are AI agents that help you plan, research and write. Pay with Mycellios Credits or connect a
            provider you already use.
          </Text>
          <div className="pricing-actions">
            <AgentLink />
            <Link variant="secondary" size="xl" href="#how-it-works">
              See how it works
              <ArrowDown size={16} aria-hidden="true" />
            </Link>
          </div>
          <Text as="small">
            <strong>$1 buys 1 Credit</strong> · Prices vary by model.
          </Text>
        </section>
        <PricingDemo />
        <section className="pricing-paths">
          <Heading>Which is right for me?</Heading>
          <div>
            <Card>
              <img loading="lazy" src="/assets/landing/worlds/models-and-credits.webp" alt="" />
              <Heading as="h3">Start with Credits</Heading>
              <Text>
                Choose this if you want to get started without a separate AI account. Top up in Mycellios and use
                your Credits across supported models.
              </Text>
            </Card>
            <Card>
              <img loading="lazy" src="/assets/landing/worlds/choose.webp" alt="" />
              <Heading as="h3">Connect your provider</Heading>
              <Text>
                Already pay for model access? Connect a supported provider to keep your existing billing and usage
                limits in one place.
              </Text>
            </Card>
          </div>
          <Link href="/guides/models-and-credits">
            Understand models, providers and Credits
            <ArrowUpRight size={16} aria-hidden="true" />
          </Link>
        </section>
        <ProviderEstimator />
        <section className="pricing-questions">
          <Heading>Pricing questions</Heading>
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
        <section className="pricing-close">
          <div>
            {["research", "mico", "planning", "writing"].map((name) => (
              <MicoAvatar name={name} key={name} />
            ))}
          </div>
          <Heading>What can a Mico help you do?</Heading>
          <div className="pricing-actions">
            <AgentLink />
            <Link variant="secondary" size="xl" href="/downloads/desktop">
              Download for desktop
              <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
          </div>
        </section>
      </div>
      <MarketingFooter />
    </main>
  );
}
