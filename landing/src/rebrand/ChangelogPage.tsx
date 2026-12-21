import { memo, useEffect, useMemo, useState } from "react";
import { ArrowUpRight, ChevronDown, Download, Link2, Search, X } from "lucide-react";
import { Button, Card, Disclosure, DisclosureSummary, Heading, Input, Link, Select, Text } from "../ui/primitives";
import { MarketingFooter, MarketingHeader } from "./MarketingHeader";
import { CURATED_RELEASES, releaseFilterFor, releasesFor, type ChangelogRelease, type ReleaseFilter } from "../../../src/contracts/marketing-changelog";
import { CHANGELOG_RELEASES, FULL_CHANGELOG_URL, loadChangelogArchive } from "./changelog-releases";
import { ChangelogArtwork } from "./ChangelogArtwork";
import { highlights, releasePreview } from "./release-highlights";
import { versions } from "virtual:agent-changelog";
import { WorldCover } from "./FieldHero";
import { releaseArt } from "./release-art";
import "./changelog-page.css";

// Assign by original publication order, never by the current search results.
const editions = new Map(CURATED_RELEASES.map((entry, index) => [entry.id, index]));
const covers = new Map(versions.map((version, index) => [version, index + CURATED_RELEASES.length]));

const date = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const month = new Intl.DateTimeFormat("en", { month: "long", year: "numeric", timeZone: "UTC" });

export function searchReleases(entries: readonly ChangelogRelease[], search: string) {
  const term = search.trim().toLowerCase();
  if (!term) return entries;
  return entries.filter(entry => [
    `v${entry.version}`, entry.date, entry.platform, entry.title, entry.summary,
    highlights[entry.id]?.title ?? "", ...(highlights[entry.id]?.points ?? []),
    ...entry.groups.flatMap(group => group.items),
    ...(entry.upgradeNotes ?? []).flatMap(group => group.items),
  ].some(value => value.toLowerCase().includes(term)));
}

const ReleaseNote = memo(function ReleaseNote({ release, latest, query }: {
  release: ChangelogRelease; latest: boolean; query: string;
}) {
  const version = release.product === "desktop" ? `v${release.version}` : "Web";
  const cover = editions.get(release.id) ?? covers.get(release.version);
  const highlight = highlights[release.id];
  const title = highlight?.title || release.title;
  const preview = releasePreview(release);
  const changes = release.groups.flatMap(group => group.items);
  const matches = (items: readonly string[]) => !!query && items.some(item => item.toLowerCase().includes(query));
  const showDetails = matches(changes) && !matches([title, ...(highlight?.points ?? [preview])]);
  const hasDetails = changes.length > 0 && (!!title || changes.length > 1 || changes[0] !== preview);

  return <Card className="changelog-release" id={release.id} aria-labelledby={`${release.id}-title`} data-release>
    <header>
      <time dateTime={release.date}>{date.format(Date.parse(release.date))}</time>
      <Link href={`#${release.id}`} aria-label={`${version} · ${release.platform}`}>{version}<Link2 size={14} aria-hidden="true" /></Link>
      {latest && <span className="changelog-latest">Latest</span>}
    </header>
    <div className="release-body">
      {cover !== undefined && <WorldCover src={releaseArt(cover)} lazy />}
      <Heading as="h2" id={`${release.id}-title`} className={title ? "release-title" : "release-preview"}>{title || preview}</Heading>
      {highlight ? highlight.points.map(point => <Text key={point}>{point}</Text>) : release.title && <Text>{preview}</Text>}
      {release.upgradeNotes?.map(group => <Disclosure key={group.kind} className="changelog-upgrade" open={matches(group.items)}>
        <DisclosureSummary><Heading as="h3">{group.kind}</Heading><ChevronDown size={15} aria-hidden="true" /></DisclosureSummary>
        <ul>{group.items.map(item => <li key={item}>{item}</li>)}</ul>
      </Disclosure>)}
      {hasDetails && <Disclosure className="release-details" open={showDetails}>
        <DisclosureSummary>Full release notes<ChevronDown size={15} aria-hidden="true" /></DisclosureSummary>
        {release.groups.map(group => <section key={group.kind}>
          <Heading as="h3">{group.kind}</Heading>
          <ul>{group.items.map(item => <li key={item}>{item}</li>)}</ul>
        </section>)}
        {release.title && <Text>{release.updateNote}</Text>}
      </Disclosure>}
      <Link className="release-source" href={release.sourceUrl} aria-label={`Original notes for ${version} · ${release.platform}`} title="Original notes on GitHub" target="_blank" rel="noreferrer"><ArrowUpRight size={17} aria-hidden="true" /></Link>
    </div>
  </Card>;
});

export function ChangelogPage() {
  const [filter, setFilter] = useState<ReleaseFilter>(() => releaseFilterFor(typeof window === "undefined" ? "" : window.location.search));
  const [search, setSearch] = useState("");
  const [archive, setArchive] = useState(CHANGELOG_RELEASES);
  const entries = useMemo(() => searchReleases(releasesFor(archive, filter), search), [archive, filter, search]);
  const latest = archive.find(release => release.product === "desktop") ?? archive[0]!;
  const months = useMemo(() => {
    const first = new Map<string, string>();
    for (const { date, id } of entries) {
      const key = date.slice(0, 7);
      if (!first.has(key)) first.set(key, id);
    }
    return Array.from(first);
  }, [entries]);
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
    if (id && entries.some(entry => entry.id === id)) document.getElementById(id)?.scrollIntoView();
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
        <Text>New features and fixes for Desktop and web.</Text>
        <div className="changelog-actions">
          <Link href="/downloads/desktop" variant="primary" size="xl"><Download size={16} aria-hidden="true" />Download Desktop</Link>
        </div>
        <Text as="small">Install Desktop previews manually. The web app updates automatically.</Text>
      </div>
    </section>
    <div className="changelog-toolbar" id="release-history">
      <div className="changelog-search">
        <Search size={17} aria-hidden="true" />
        <Input type="search" aria-label="Search updates" placeholder="Find a feature or version" value={search} onChange={event => {
          if (window.location.hash) window.history.replaceState({}, "", window.location.pathname + window.location.search);
          const notes = document.querySelector(".changelog-notes");
          if (notes && notes.getBoundingClientRect().top < 0) notes.scrollIntoView();
          setSearch(event.target.value);
        }} />
      </div>
      {filter !== "all" && <Button variant="ghost" onClick={() => chooseFilter("all")} aria-label="Clear product filter">
        {filter === "desktop" ? "Desktop" : "Web & Agent"}<X size={14} aria-hidden="true" />
      </Button>}
      <span aria-live="polite">{entries.length} {entries.length === 1 ? "update" : "updates"}</span>
      {months.length > 0 && <Select aria-label="Jump to month" value="" onChange={event => {
        if (event.target.value) window.location.hash = event.target.value;
      }}>
        <option value="" disabled>Jump to month</option>
        {months.map(([key, id]) => <option key={key} value={id}>{month.format(Date.parse(key + "-01"))}</option>)}
      </Select>}
    </div>
    <div className="changelog-notes">
        {entries.map(entry => <ReleaseNote key={entry.id} release={entry} latest={entry.id === latest.id} query={search.trim().toLowerCase()} />)}
        {!entries.length && <section className="changelog-empty">
          <Heading as="h2">No matching updates</Heading>
          <Button variant="secondary" onClick={() => setSearch("")}>Clear search</Button>
        </section>}
    </div>
    <Link className="changelog-source" href={FULL_CHANGELOG_URL} target="_blank" rel="noreferrer">View release history on GitHub<ArrowUpRight size={15} aria-hidden="true" /></Link>
  </main><MarketingFooter /></div>;
}
