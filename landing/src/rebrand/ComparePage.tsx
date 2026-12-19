import { useState } from "react";
import { ArrowLeft, ArrowUpRight, ArrowDown, Search } from "lucide-react";
import { Button, Heading, Input, Link, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Text } from "../ui/primitives";
import { MarketingHeader, MarketingFooter, MARKETING_AGENT_URL, SOURCE_URL } from "./MarketingHeader";
import { comparisons, COMPARISON_REVIEW_DATE } from "./comparison-data";
import { FieldHero } from "./FieldHero";
import "./compare.css";

export function ComparePage() {
  const slug = window.location.pathname.replace(/\/+$/, "").split("/")[2];
  const item = comparisons.find(entry => entry.slug === slug), guide = slug === "best-ai-agent-apps";
  const [query, setQuery] = useState(""), [category, setCategory] = useState("All");
  const filtered = comparisons.filter(entry => (category === "All" || entry.category === category) && `${entry.name} ${entry.summary}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <main className="marketing-page compare-page"><MarketingHeader active="compare" /><div className="marketing-shell">
    {item ? <>
      <FieldHero motif="rings">
        <Link className="field-back" href="/compare"><ArrowLeft size={14} />All comparisons</Link>
        <Heading as="h1">Mycellios vs<br />{item.name}</Heading>
        <Text>{item.summary} Compare the working model, setup and costs with Mycellios.</Text>
        <Text as="small" className="compare-review">Source reviewed {COMPARISON_REVIEW_DATE}. Product features and plans can change.</Text>
        <Link href="#side-by-side">Compare side by side<ArrowDown size={16} /></Link>
      </FieldHero>
      <section className="compare-decision">
        <div><Heading as="h2">A workspace that grows with you.</Heading>
        <Text>Mycellios brings Micos, project context and supported model connections into one workspace. Its open compute network is a separate way to contribute capacity and build with the API.</Text>
        <Text>Check which features are available for your workflow. Verified compute can earn Credits. Spore token rewards are still planned.</Text>
        <Link href={`${SOURCE_URL}/blob/main/docs/STATUS_AND_EVIDENCE.md`}>Read Mycellios's current status<ArrowUpRight size={13} /></Link></div>
        <div><Heading as="h2">Where {item.name} fits.</Heading>
        <Text>{item.focus}</Text>
        <Text>{item.fit}</Text>
        <Link href={item.source} target="_blank" rel="noreferrer">Check the product source<ArrowUpRight size={13} /></Link></div>
      </section>
      <div className="compare-table-wrap" id="side-by-side">
        <Table>
          <TableHead><TableRow><TableHeader scope="col">What to compare</TableHeader><TableHeader scope="col">Mycellios</TableHeader><TableHeader scope="col">{item.name}</TableHeader></TableRow></TableHead>
          <TableBody>
            <TableRow><TableHeader scope="row">Starting point</TableHeader><TableCell>Micos, project context and a supported model connection.</TableCell><TableCell>{item.focus}</TableCell></TableRow>
            <TableRow><TableHeader scope="row">Setup</TableHeader><TableCell>Desktop or browser workspace. Execution depends on your tools and provider.</TableCell><TableCell>{item.setup}</TableCell></TableRow>
            <TableRow><TableHeader scope="row">Costs to check</TableHeader><TableCell>Your own provider and hosting, or Mycellios Credits with complete upstream cost plus a 4% service fee.</TableCell><TableCell>Current plan, usage limits and any additional infrastructure.</TableCell></TableRow>
            <TableRow><TableHeader scope="row">Useful next question</TableHeader><TableCell>Does the available model and tool setup cover the workflow I need?</TableCell><TableCell>{item.question}</TableCell></TableRow>
          </TableBody>
        </Table>
      </div>
      <section className="compare-next"><Heading as="h2">Try your own workflow.</Heading>
        <Text>Use the same small task, context and success criteria in each app. Review the output, the actions taken and the total cost.</Text>
        <Link href={MARKETING_AGENT_URL} variant="primary">Try Mycellios Agent<ArrowUpRight size={15} /></Link></section>
    </> : <>
      <FieldHero motif="rings">
        <Heading as="h1">{guide ? "Choose your next agent." : "Find your kind of agent."}</Heading>
        <Text>{guide ? "The best app depends on the work. Start with your goals, then compare setup, model choice, permissions and total cost." : "Explore workspaces, personal assistants and coding agents. Compare how they run, what they connect to and how you pay."}</Text>
        {!guide && <Link href="/compare/best-ai-agent-apps">How to choose an agent<ArrowUpRight size={16} /></Link>}
      </FieldHero>
      {guide && <section className="compare-guide"><Heading as="h2">Start with a small, real task.</Heading>
        <ol>
          <li>Define a result you can verify, such as a reviewed brief, a project plan or a tested code change.</li>
          <li>Decide where work should run, which accounts it needs and what you want to approve.</li>
          <li>Compare the model and usage costs together with hosting and maintenance.</li>
          <li>Run the same task in your shortlist and inspect what happened.</li>
        </ol>
      </section>}
      <div className="compare-filters">
      <div role="group" aria-label="Comparison category">
        {["All", "Workspace", "Personal assistant", "Coding", "Orchestration"].map(value =>
          <Button key={value} variant="ghost" className="marketing-toggle" aria-pressed={category === value} onClick={() => setCategory(value)}>{value}</Button>)}
      </div>
      <div className="compare-search"><Search size={16} aria-hidden="true" />
        <Input type="search" aria-label="Search comparisons" placeholder="Find an agent app" value={query} onChange={event => setQuery(event.target.value)} />
      </div>
    </div>
    <div className="compare-index" aria-live="polite">
      {filtered.map(entry => <Link key={entry.slug} href={`/compare/${entry.slug}`}>
        <span><small>{entry.category}</small><strong>Mycellios vs {entry.name}</strong><Text>{entry.summary}</Text></span>
        <ArrowUpRight size={20} aria-hidden="true" />
      </Link>)}
      {filtered.length === 0 && <div className="compare-empty"><Text>No comparisons match your search.</Text>
        <Button variant="secondary" onClick={() => { setQuery(""); setCategory("All"); }}>Clear filters</Button></div>}
    </div></>}
  </div><MarketingFooter /></main>;
}
