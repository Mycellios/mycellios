import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUpRight, ChevronDown, Download, Globe, Layers, Link2, Monitor, Search } from "lucide-react";
import { Button, Card, Disclosure, DisclosureSummary, Heading, Input, Link, Text } from "../ui/primitives";
import { MarketingFooter, MarketingHeader } from "./MarketingHeader";
import { CHANGELOG_FILTERS, releaseFilterFor, releasesFor, type ChangelogRelease, type ReleaseFilter } from "../../../src/contracts/marketing-changelog";
import { CHANGELOG_RELEASES, FULL_CHANGELOG_URL, loadChangelogArchive } from "./changelog-releases";
import { ChangelogArtwork } from "./ChangelogArtwork";
import "./changelog-page.css";

const day = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });
const date = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const month = new Intl.DateTimeFormat("en", { month: "long", year: "numeric", timeZone: "UTC" });
const filterIcons = { all: Layers, desktop: Monitor, agent: Globe };

export function searchReleases(entries: readonly ChangelogRelease[], search: string) {
  const term = search.trim().toLowerCase();
  if (!term) return entries;
  return entries.filter(entry => [
    `v${entry.version}`, entry.date, entry.platform, entry.title, entry.summary,
    ...entry.groups.flatMap(group => group.items),
    ...(entry.upgradeNotes ?? []).flatMap(group => group.items),
  ].some(value => value.toLowerCase().includes(term)));
}

const ReleaseNote = memo(function ReleaseNote({ release, latest }: { release: ChangelogRelease; latest: boolean }) {
  const title = release.product === "desktop" ? `Desktop ${release.version}` : "Mycellios Agent";
  return <Card className="changelog-release" id={release.id} aria-labelledby={`${release.id}-title`} data-release>
    <header>
      <div className="changelog-release-heading">
        <Heading as="h2" id={`${release.id}-title`}>
          <Link href={`#${release.id}`} aria-label={`${title} · ${release.platform}`}>{title}<Link2 size={18} aria-hidden="true" /></Link>
        </Heading>
        {latest && <span className="changelog-latest">Latest</span>}
        <time dateTime={release.date}>{date.format(Date.parse(release.date))}</time>
      </div>
      {release.title && <><Heading as="h3">{release.title}</Heading><Text>{release.summary}</Text></>}
    </header>
    {release.upgradeNotes?.map(group => <section className="changelog-change-group changelog-upgrade" key={group.kind} aria-label={group.kind}>
      <Heading as="h4">{group.kind}</Heading>
      <ul>{group.items.map(item => <li key={item}>{item}</li>)}</ul>
    </section>)}
    {release.groups.map(group => <section className="changelog-change-group" key={group.kind} aria-label={`${group.kind} in ${release.platform} ${release.version}`}>
      <Heading as="h4" data-change-kind={group.kind}>{group.kind}</Heading>
      <ul>{group.items.map(item => <li key={item}>{item}</li>)}</ul>
    </section>)}
    <footer>
      <Disclosure>
        <DisclosureSummary>About this update<ChevronDown size={14} aria-hidden="true" /></DisclosureSummary>
        <Text>{release.platform} · {release.channel}</Text>
        <Text>{release.updateNote}</Text>
      </Disclosure>
      <Link href={release.sourceUrl} target="_blank" rel="noreferrer">{release.product === "desktop" ? "Original release notes" : "Publication details"}<ArrowUpRight size={15} aria-hidden="true" /></Link>
    </footer>
  </Card>;
});

function Archive({ entries, active }: { entries: readonly ChangelogRelease[]; active: string }) {
  const [expanded, setExpanded] = useState(false);
  const months = useMemo(() => {
    const grouped = new Map<string, ChangelogRelease[]>();
    for (const entry of entries) {
      const key = entry.date.slice(0, 7);
      const group = grouped.get(key);
      if (group) group.push(entry);
      else grouped.set(key, [entry]);
    }
    return grouped;
  }, [entries]);
  const index = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = index.current;
    const current = nav?.querySelector<HTMLElement>("[aria-current]");
    if (!nav || !current || !nav.clientHeight) return;
    const offset = current.getBoundingClientRect().top - nav.getBoundingClientRect().top;
    if (offset < 0 || offset + current.offsetHeight > nav.clientHeight) {
      nav.scrollTop += offset - nav.clientHeight / 2;
    }
  }, [active, expanded, entries]);

  return <aside className="changelog-index">
    <div className="changelog-index-heading">
      <strong>Release archive</strong>
      <Button variant="ghost" className="marketing-toggle" aria-expanded={expanded} aria-controls="release-index" onClick={() => setExpanded(!expanded)}>
        Release archive <ChevronDown size={16} aria-hidden="true" />
      </Button>
      <span aria-live="polite">{entries.length} {entries.length === 1 ? "update" : "updates"}</span>
    </div>
    <div id="release-index" data-expanded={expanded}>
      <nav ref={index} aria-label="Release archive">
        {Array.from(months).map(([key, releases]) => <div className="changelog-month" key={key}>
          <Text>{month.format(Date.parse(`${key}-01`))}</Text>
          <ul>{releases.map(entry => <li key={entry.id}>
            <Link href={`#${entry.id}`} aria-current={active === entry.id ? "location" : undefined} onClick={() => setExpanded(false)}>
              <strong>{entry.version}{entry.title && entry.product === "desktop" && ` · ${entry.platform}`}</strong>
              <time dateTime={entry.date}>{day.format(Date.parse(entry.date))}</time>
            </Link>
          </li>)}</ul>
        </div>)}
      </nav>
      <Link href={FULL_CHANGELOG_URL} target="_blank" rel="noreferrer">Full release history<ArrowUpRight size={14} aria-hidden="true" /></Link>
      <Link href="/blog">Stories behind the work<ArrowUpRight size={14} aria-hidden="true" /></Link>
    </div>
  </aside>;
}

export function ChangelogPage() {
  const [filter, setFilter] = useState<ReleaseFilter>(() => releaseFilterFor(typeof window === "undefined" ? "" : window.location.search));
  const [search, setSearch] = useState("");
  const [archive, setArchive] = useState(CHANGELOG_RELEASES);
  const entries = useMemo(() => searchReleases(releasesFor(archive, filter), search), [archive, filter, search]);
  const latest = archive.find(release => release.product === "desktop") ?? archive[0]!;
  const [active, setActive] = useState(() => entries[0]?.id ?? "");
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    void loadChangelogArchive(controller.signal).then(releases => {
      if (!controller.signal.aborted && releases.length >= CHANGELOG_RELEASES.length) setArchive(releases);
    }).catch(() => {
      // The recent releases and the full source link remain usable offline.
    });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (entries.some(entry => entry.id === id)) {
      setActive(id);
      document.getElementById(id)?.scrollIntoView();
    } else setActive(entries[0]?.id ?? "");
    if (!root.current || typeof IntersectionObserver === "undefined") return;
    // A narrow reading line keeps two short releases from competing for the
    // current marker. Rebuild it on resize because the margins are in pixels.
    const articles = root.current.querySelectorAll<HTMLElement>("[data-release]");
    let observer: IntersectionObserver;
    function observe() {
      observer?.disconnect();
      const line = Math.min(120, Math.floor(window.innerHeight / 4));
      observer = new IntersectionObserver(changes => {
        const current = changes.find(change => change.isIntersecting);
        if (current) setActive(current.target.id);
        else if (articles[0] && articles[0].getBoundingClientRect().top > line) setActive(articles[0].id);
      }, { rootMargin: `-${line}px 0px -${window.innerHeight - line - 1}px 0px` });
      articles.forEach(article => observer.observe(article));
    }
    observe();
    window.addEventListener("resize", observe);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", observe);
    };
  }, [entries]);

  function chooseFilter(next: ReleaseFilter) {
    const url = new URL(window.location.href);
    if (next === "all") url.searchParams.delete("product"); else url.searchParams.set("product", next);
    window.history.replaceState({}, "", `${url.pathname}${url.search}`);
    setFilter(next);
  }

  return <div className="marketing-page changelog-page"><MarketingHeader active="changelog" /><main className="marketing-shell">
    <section className="changelog-hero" aria-labelledby="changelog-title">
      <ChangelogArtwork />
      <div className="changelog-hero-copy">
        <Heading as="h1" id="changelog-title">Changelog</Heading>
        <Text>New features, improvements and fixes across Mycellios Desktop and the web.</Text>
        <div className="changelog-actions">
          <Link href="/downloads/desktop" variant="primary" size="xl"><Download size={16} aria-hidden="true" />Download Desktop</Link>
          <Link href={`#${latest.id}`} onClick={() => { chooseFilter("all"); setSearch(""); }}>Latest v{latest.version}<ArrowDown size={15} aria-hidden="true" /></Link>
        </div>
      </div>
    </section>
    <div className="changelog-toolbar" id="release-history">
      <div className="changelog-filters" role="group" aria-label="Filter product updates">
        {CHANGELOG_FILTERS.map(item => {
          const Icon = filterIcons[item.id];
          return <Button key={item.id} className="marketing-toggle" variant="ghost" aria-pressed={filter === item.id} onClick={() => chooseFilter(item.id)}>
            <Icon size={16} aria-hidden="true" />{item.label}
          </Button>;
        })}
      </div>
      <div className="changelog-search">
        <Search size={17} aria-hidden="true" />
        <Input type="search" aria-label="Search updates" placeholder="Search updates…" value={search} onChange={event => {
          if (window.location.hash) window.history.replaceState({}, "", window.location.pathname + window.location.search);
          setSearch(event.target.value);
        }} />
      </div>
    </div>
    <div className="changelog-layout" ref={root}>
      <Archive entries={entries} active={active} />
      <div className="changelog-notes">
        {entries.map(entry => <ReleaseNote key={entry.id} release={entry} latest={entry.id === latest.id} />)}
        {!entries.length && <section className="changelog-empty">
          <Heading as="h2">No matching updates</Heading>
          <Button variant="secondary" onClick={() => setSearch("")}>Clear search</Button>
        </section>}
        {filter !== "desktop" && !search.trim() && <section className="changelog-coming" aria-labelledby="changelog-coming-title"><Heading as="h2" id="changelog-coming-title">Coming soon.</Heading><Text>A refreshed product tour and new Journal guides are being prepared. They will join this record when published.</Text><Link href="/blog">Explore Journal<ArrowUpRight size={15} aria-hidden="true" /></Link></section>}
      </div>
    </div></main><MarketingFooter /></div>;
}
