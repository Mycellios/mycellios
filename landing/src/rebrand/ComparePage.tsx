import { useState } from "react";
import { ArrowLeft, ArrowUpRight, ArrowDown, Blocks, BriefcaseBusiness, CodeXml, LayoutGrid, MessageCircle } from "lucide-react";
import { Button, Heading, Link, Select, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Text } from "../ui/primitives";
import { MarketingHeader, MarketingFooter, MARKETING_AGENT_URL, SOURCE_URL } from "./MarketingHeader";
import { comparisons, COMPARISON_REVIEW_DATE } from "./comparison-data";
import { DirectorySearch, FieldHero, WorldCard, world } from "./FieldHero";
import "./compare.css";

const categoryIcons = {
  All: LayoutGrid, Workspace: BriefcaseBusiness, "Personal assistant": MessageCircle,
  Coding: CodeXml, Orchestration: Blocks,
};

export function ComparePage() {
  const slug = window.location.pathname.replace(/\/+$/, "").split("/")[2];
  const item = comparisons.find(entry => entry.slug === slug), guide = slug === "best-ai-agent-apps";
  const [query, setQuery] = useState(""), [category, setCategory] = useState("All");
  const filtered = comparisons.filter(entry => (category === "All" || entry.category === category) && `${entry.name} ${entry.summary}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <main className="marketing-page compare-page"><MarketingHeader active="compare" /><div className="marketing-shell">
    {item ? <>
      <FieldHero cover={world(item.slug)}>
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
      {guide && <FieldHero cover={world("choose")}>
        <Heading as="h1">Choose your next agent.</Heading>
        <Text>The best app depends on the work. Start with your goals, then compare setup, model choice, permissions and total cost.</Text>
      </FieldHero>}
      {guide && <section className="compare-guide"><Heading as="h2">Start with a small, real task.</Heading>
        <ol>
          <li>Define a result you can verify, such as a reviewed brief, a project plan or a tested code change.</li>
          <li>Decide where work should run, which accounts it needs and what you want to approve.</li>
          <li>Compare the model and usage costs together with hosting and maintenance.</li>
          <li>Run the same task in your shortlist and inspect what happened.</li>
        </ol>
      </section>}
      <header className="world-heading">
        <div>
          <Heading as={guide ? "h2" : "h1"}>Compare AI agents</Heading>
          <span className="world-count" role="status">{filtered.length} {filtered.length === 1 ? "comparison" : "comparisons"} with Mycellios</span>
        </div>
        <DirectorySearch label="Search comparisons" placeholder="Find an agent app" query={query} onChange={setQuery} />
      </header>
      <div className="compare-filters">
        <div role="group" aria-label="Comparison category">
          {Object.entries(categoryIcons).map(([value, Icon]) =>
            <Button key={value} variant="ghost" className="marketing-toggle" aria-pressed={category === value} onClick={() => setCategory(value)}>
              <Icon size={16} aria-hidden="true" />{value}
            </Button>)}
        </div>
        <Select className="compare-select" aria-label="Comparison category" value={category} onChange={event => setCategory(event.target.value)}>
          {Object.keys(categoryIcons).map(value => <option key={value} value={value}>{value === "All" ? "All categories" : value}</option>)}
        </Select>
        {!guide && <Link href="/compare/best-ai-agent-apps" aria-label="How to choose an agent">
          <span>How to choose an agent</span><span>Guide</span><ArrowUpRight size={16} aria-hidden="true" />
        </Link>}
      </div>
      <div className="compare-index world-grid">
        {filtered.map(entry => <WorldCard key={entry.slug} href={`/compare/${entry.slug}`}
          cover={world(entry.slug)} icon={categoryIcons[entry.category]} category={entry.category}
          title={`Mycellios vs ${entry.name}`} description={entry.summary} action="Compare" heading={guide ? "h3" : "h2"} />)}
        {filtered.length === 0 && <div className="world-empty"><Text>No comparisons match your search.</Text>
          <Button variant="secondary" onClick={() => { setQuery(""); setCategory("All"); }}>Clear filters</Button></div>}
      </div>
    </>}
  </div><MarketingFooter /></main>;
}
