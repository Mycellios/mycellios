import { DirectorySearch, FieldHero, WorldCard, world } from "./FieldHero";
import { ArrowLeft, ArrowUpRight, Check, Copy, Plug, Radio, Send } from "lucide-react";
import { useState } from "react";
import {
  MARKETING_INTEGRATIONS, MARKETING_INTEGRATIONS_PATH, agentIntegrationUrl, integrationPath, integrationText,
  marketingIntegration, publicIntegrationFaq, type MarketingIntegration,
} from "../../../src/contracts/marketing-integrations";
import { Button, Heading, Link, Text } from "../ui/primitives";
import { MarketingHeader, MarketingFooter } from "./MarketingHeader";
import "./guide-page.css";
import "./integration-page.css";

const checkedLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en", { dateStyle: "long", timeZone: "UTC" });

const connectionLabels = { oauth: "Sign in", key: "API key", "oauth-or-key": "Sign in or API key" };

function authText(item: MarketingIntegration): string {
  if (item.auth === "key") return `${item.name} connects with your own API key.`;
  if (item.auth === "oauth") return `${item.name} connects with its own sign-in in your browser.`;
  return `${item.name} connects with its own sign-in in your browser, or with a personal API key.`;
}

/** The server address with a copy action; copying never blocks reading it. */
function ServerAddress({ item }: { item: MarketingIntegration }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(item.endpoint); setCopied(true); window.setTimeout(() => setCopied(false), 2000); }
    catch { setCopied(false); }
  };
  return <div className="integration-address">
    <code data-testid="integration-endpoint">{item.endpoint}</code>
    <Button type="button" variant="secondary" size="sm" onClick={() => void copy()} aria-label={`Copy the ${item.name} server address`}>
      {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}{copied ? "Copied" : "Copy"}
    </Button>
  </div>;
}

function IntegrationDetail({ item }: { item: MarketingIntegration }) {
  const name = item.name;
  const text = (value: string) => integrationText(value, name);
  const faq = publicIntegrationFaq(item);
  return <>
    <FieldHero cover={world(item.slug)}>
      <Link className="field-back" href={MARKETING_INTEGRATIONS_PATH}><ArrowLeft size={15} />All integrations</Link>
      <Heading as="h1">{name} for your Mico</Heading>
      <Text className="guide-description">{text(item.about)}</Text>

      <div className="integration-actions">
        <Link variant="primary" size="xl" href={agentIntegrationUrl(item.slug)} data-testid="open-in-mycellios">Open {name} in Mycellios<ArrowUpRight size={15} aria-hidden="true" /></Link>
        <Link variant="secondary" size="xl" href={item.website} target="_blank" rel="noopener noreferrer">{name} website<ArrowUpRight size={15} aria-hidden="true" /></Link>
      </div>
    </FieldHero>
    <Text className="guide-lead">{text(item.summary)}</Text>
    <section aria-labelledby="integration-uses"><Heading as="h2" id="integration-uses">What a Mico can do with {name}</Heading>
      <ul className="integration-uses">{item.uses.map(use => <li key={use.title}><strong>{text(use.title)}</strong><span>{text(use.text)}</span></li>)}</ul></section>
    <section aria-labelledby="integration-address"><Heading as="h2" id="integration-address">MCP server address</Heading>
      <ServerAddress item={item} /><Text>{authText(item)}</Text></section>
    <section aria-labelledby="integration-steps"><Heading as="h2" id="integration-steps">How to connect {name}</Heading>
      <ol className="integration-steps">{item.steps.map(step => <li key={step}>{text(step)}</li>)}</ol></section>
    {item.prompts.length ? <section aria-labelledby="integration-prompts"><Heading as="h2" id="integration-prompts">Example requests</Heading>
      <ul className="integration-prompts">{item.prompts.map(prompt => <li key={prompt}>{text(prompt)}</li>)}</ul></section> : null}
    <section aria-labelledby="integration-faq"><Heading as="h2" id="integration-faq">Common questions</Heading>
      <dl className="integration-faq">{faq.map(entry => <div key={entry.question}><dt>{entry.question}</dt><dd>{entry.answer}</dd></div>)}</dl></section>
    <section aria-labelledby="integration-sources"><Heading as="h2" id="integration-sources">Sources</Heading>
      <Text>Written from {item.sources.map((source, index) => <span key={source.url}>{index ? " and " : ""}<Link href={source.url} target="_blank" rel="noopener noreferrer">{text(source.label)}</Link></span>)}. Last compared on {checkedLabel(item.checkedAt)}. Plans and features can change; check the provider's own pages.</Text>
      <Text className="integration-legal"><Link href={item.privacyUrl} target="_blank" rel="noopener noreferrer">{name} privacy policy</Link> · <Link href={item.termsUrl} target="_blank" rel="noopener noreferrer">{name} terms</Link></Text></section>
  </>;
}

function IntegrationIndex() {
  const [query, setQuery] = useState("");
  const results = MARKETING_INTEGRATIONS.filter(item =>
    `${item.name} ${integrationText(item.summary, item.name)}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <header className="world-heading">
      <div>
        <Heading as="h1">Integrations for your Mico</Heading>
        <Text>Find the server address, connection steps and example prompts. You choose which Micos may use each app.</Text>
      </div>
      <DirectorySearch label="Search integrations" placeholder="Find an integration" query={query} onChange={setQuery} />
    </header>
    <nav className="integration-directory world-grid" aria-label="Integration guides">
      {results.map(item => {
        const apps = item.slug === "composio-connect";
        const streams = item.slug === "restream";
        return <WorldCard key={item.slug} href={integrationPath(item.slug)} cover={world(item.slug)}
          title={item.name} description={integrationText(item.summary, item.name)}
          category={apps ? "Connected apps" : streams ? "Live streaming" : "Social publishing"}
          icon={apps ? Plug : streams ? Radio : Send} detail={connectionLabels[item.auth]} action="View guide" />;
      })}
      {!results.length && <div className="world-empty">
        <Text role="status">No integrations match your search.</Text>
        <Button variant="secondary" onClick={() => setQuery("")}>Clear search</Button>
      </div>}
    </nav>
  </>;
}

export function IntegrationPage() {
  const path = window.location.pathname.replace(/\/+$/, "");
  const item = marketingIntegration(path.slice(MARKETING_INTEGRATIONS_PATH.length + 1));
  return <main className="marketing-page guide-page integration-page"><MarketingHeader />
    <div className="marketing-shell integration-content" lang="en">{path === MARKETING_INTEGRATIONS_PATH || !item ? <IntegrationIndex /> : <IntegrationDetail item={item} />}</div>
    <MarketingFooter /></main>;
}
