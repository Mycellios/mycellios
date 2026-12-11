import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Bot, SearchFilter, SearchHit } from "@mycellios/contracts";
import { searchHitListKey } from "@mycellios/core";
import {
  Badge,
  BotAvatar,
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
  Kbd,
} from "@mycellios/ui-web";
import { Settings } from "lucide-react";
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useState } from "react";
import { Highlighted, ownerName, ResultIcon, searchHitDetail, searchHitSection } from "../SpaceSearch";

/** Server results wait this long after the last keystroke; local results show at once. */
const SEARCH_DEBOUNCE_MS = 150;
/** "All" previews a few results of each kind; a tab shows every result of its kind. */
const ALL_SECTION_LIMIT = 5;

export type GlobalSearchSetting = { id: string; label: string; keywords?: string };

function isApplePlatform() {
  if (typeof navigator === "undefined") return false;
  // platform is deprecated but still the most reliable Apple check in browsers.
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

function fold(value: string) {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase().trim();
}

function botSearchText(bot: Bot) {
  return fold(`${bot.name} ${bot.title} ${bot.description} ${bot.preview}`);
}

/** Exact name first, then names that start with the text, a word that does, the name, then the rest. */
export function botRank(bot: Bot, query: string): number | null {
  const needle = fold(query);
  if (!needle) return 0;
  const name = fold(bot.name);
  if (name === needle) return 0;
  if (name.startsWith(needle)) return 1;
  if (name.split(/[\s\-_]+/u).some((word) => word.startsWith(needle))) return 2;
  if (name.includes(needle)) return 3;
  if (fold(bot.title).includes(needle)) return 4;
  return botSearchText(bot).includes(needle) ? 5 : null;
}

function botSubtitle(bot: Bot) {
  return bot.description.trim() || bot.preview.trim() || bot.title.trim();
}

function botTitleTag(bot: Bot) {
  const title = bot.title.trim();
  if (!title) return null;
  // Title is already the subtitle when there is no description/preview.
  if (!(bot.description.trim() || bot.preview.trim())) return null;
  return title;
}

const TABS: SearchFilter[] = ["all", "micos", "groups", "messages", "files", "routines"];

function tabLabel(tab: SearchFilter) {
  switch (tab) {
    case "all":
      return t`All`;
    case "micos":
      return t`Micos`;
    case "groups":
      return t`Groups`;
    case "messages":
      return t`Messages`;
    case "files":
      return t`Files`;
    case "routines":
      return t`Routines`;
  }
}

type ServerSection = "groups" | "messages" | "files" | "links" | "routines";
const SERVER_SECTIONS: ServerSection[] = ["groups", "messages", "files", "links", "routines"];

function serverSectionLabel(key: ServerSection) {
  switch (key) {
    case "groups":
      return t`Groups`;
    case "messages":
      return t`Messages`;
    case "files":
      return t`Files`;
    case "links":
      return t`Links`;
    case "routines":
      return t`Routines`;
  }
}

function SectionHeading({ label, count }: { label: string; count: number }) {
  return (
    <span className="flex w-full items-baseline justify-between">
      <span>{label}</span>
      <span className="tabular-nums">{count}</span>
    </span>
  );
}

/**
 * Global search: Micos, groups, messages, files, routines and settings in one place.
 * Micos and settings match instantly here; everything else comes from the server.
 */
export function CommandPalette({
  open,
  onOpenChange,
  bots,
  onSelectBot,
  search,
  onSelectHit,
  settings = [],
  onSelectSetting,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bots: Bot[];
  onSelectBot: (botId: string) => void;
  search?: (q: string, filter: SearchFilter) => Promise<SearchHit[]>;
  onSelectHit?: (hit: SearchHit) => void;
  settings?: GlobalSearchSetting[];
  onSelectSetting?: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<SearchFilter>("all");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [modKey, setModKey] = useState("⌘");
  const needle = query.trim();

  useEffect(() => {
    setModKey(isApplePlatform() ? "⌘" : "Ctrl");
  }, []);

  useEffect(() => {
    if (open) return;
    setQuery("");
    setTab("all");
  }, [open]);

  const wantsServer = Boolean(search) && open && needle.length > 0 && tab !== "micos";
  useEffect(() => {
    setFailed(false);
    if (!wantsServer || !search) {
      setHits([]);
      setLoading(false);
      return;
    }
    let current = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      search(needle, tab).then(
        (result) => {
          if (!current) return;
          setHits(result);
          setLoading(false);
        },
        () => {
          if (!current) return;
          setHits([]);
          setLoading(false);
          setFailed(true);
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [wantsServer, search, needle, tab, retry]);

  const showBots = tab === "all" || tab === "micos";
  const rankedBots = useMemo(() => {
    if (!showBots) return [];
    if (!needle) return bots;
    return bots
      .map((bot) => ({ bot, rank: botRank(bot, needle) }))
      .filter((entry): entry is { bot: Bot; rank: number } => entry.rank !== null)
      .sort((left, right) => left.rank - right.rank)
      .map((entry) => entry.bot);
  }, [bots, needle, showBots]);
  const shownBots = needle && tab === "all" ? rankedBots.slice(0, ALL_SECTION_LIMIT) : rankedBots;

  const matchingSettings = useMemo(() => {
    if (tab !== "all" || !needle) return [];
    const words = fold(needle).split(/\s+/);
    return settings.filter((setting) => {
      const text = fold(`${setting.label} ${setting.keywords ?? ""}`);
      return words.every((word) => text.includes(word));
    });
  }, [settings, needle, tab]);

  // Micos come from the list above, so the server's Mico name matches would repeat them.
  const serverSections = SERVER_SECTIONS.map((key) => {
    const items = hits.filter((hit) => searchHitSection(hit) === key);
    return { key, total: items.length, items: tab === "all" ? items.slice(0, ALL_SECTION_LIMIT) : items };
  }).filter((section) => section.items.length);

  useEffect(() => {
    if (!open || needle) return;
    function onKey(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.repeat) {
        return;
      }
      if (!/^[1-9]$/.test(event.key)) return;
      const bot = shownBots[Number(event.key) - 1];
      if (!bot) return;
      event.preventDefault();
      onSelectBot(bot.id);
      onOpenChange(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shownBots, needle, onOpenChange, onSelectBot, open]);

  function cycleTab(step: 1 | -1) {
    const tabs = search ? TABS : (["all", "micos"] as SearchFilter[]);
    const index = tabs.indexOf(tab);
    setTab(tabs[(index + step + tabs.length) % tabs.length] ?? "all");
  }

  function onInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Tab" || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    cycleTab(event.shiftKey ? -1 : 1);
  }

  const nothing =
    !loading && !failed && shownBots.length === 0 && matchingSettings.length === 0 && serverSections.length === 0;

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t`Search`}
      description={t`Search Micos, messages, files, routines and settings`}
      className="sm:max-w-xl"
    >
      <Command shouldFilter={false} className="rounded-xl! bg-popover" data-testid="command-palette">
        <CommandInput
          value={query}
          onValueChange={setQuery}
          onKeyDown={onInputKeyDown}
          placeholder={t`Search`}
          data-testid="command-palette-search"
        />
        {search ? (
          <div role="tablist" aria-label={t`Show results`} data-testid="search-filters" className="flex flex-wrap gap-1 px-3 pt-2 pb-1">
            {TABS.map((value) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={tab === value}
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setTab(value)}
                className={`rounded-full px-2.5 py-1 text-[12px] ${
                  tab === value ? "bg-foreground text-background" : "text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {tabLabel(value)}
              </button>
            ))}
          </div>
        ) : null}
        <CommandList className="max-h-[26rem]" data-testid="command-palette-list">
          {nothing ? (
            <CommandEmpty>{needle ? <Trans>No results</Trans> : <Trans>No bots</Trans>}</CommandEmpty>
          ) : null}
          {shownBots.length ? (
            <CommandGroup heading={needle || tab !== "all" ? <SectionHeading label={t`Micos`} count={rankedBots.length} /> : undefined}>
              {shownBots.map((bot, index) => {
                const subtitle = botSubtitle(bot);
                const titleTag = botTitleTag(bot);
                const shortcut = !needle && index < 9 ? `${modKey}${index + 1}` : null;
                return (
                  <CommandItem
                    key={bot.id}
                    value={`bot:${bot.id}`}
                    data-testid={`command-palette-bot-${bot.id}`}
                    onSelect={() => {
                      onSelectBot(bot.id);
                      onOpenChange(false);
                    }}
                    className="items-center gap-3 rounded-xl! px-2.5 py-2.5"
                  >
                    <BotAvatar color={bot.color} identity={bot.id} size={32} status={bot.status} />
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium text-foreground" dir="auto">
                          <Highlighted text={bot.name} query={needle} />
                        </span>
                        {titleTag ? (
                          <Badge
                            variant="secondary"
                            className="max-w-[40%] truncate rounded-full px-1.5 py-0 text-[11px] font-normal text-muted-foreground"
                          >
                            {titleTag}
                          </Badge>
                        ) : null}
                      </div>
                      {subtitle ? (
                        <div className="mt-0.5 truncate text-[13px] text-muted-foreground" dir="auto">
                          {subtitle}
                        </div>
                      ) : null}
                    </div>
                    {shortcut ? (
                      <CommandShortcut className="tracking-normal">
                        <Kbd>{shortcut}</Kbd>
                      </CommandShortcut>
                    ) : null}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          ) : null}
          {serverSections.map((section) => (
            <CommandGroup
              key={section.key}
              heading={<SectionHeading label={serverSectionLabel(section.key)} count={section.total} />}
              data-testid={`search-section-${section.key}`}
            >
              {section.items.map((hit) => {
                const detail = searchHitDetail(hit);
                return (
                  <CommandItem
                    key={searchHitListKey(hit)}
                    value={`hit:${searchHitListKey(hit)}`}
                    onSelect={() => {
                      onSelectHit?.(hit);
                      onOpenChange(false);
                    }}
                    className="items-center gap-3 rounded-xl! px-2.5 py-2"
                  >
                    <ResultIcon hit={hit} colorFor={(id) => bots.find((bot) => bot.id === id)?.color} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-foreground" dir="auto">
                        {hit.kind === "message" ? ownerName(hit) || hit.title : <Highlighted text={hit.title} query={needle} />}
                      </div>
                      {detail ? (
                        <div className="mt-0.5 truncate text-[13px] text-muted-foreground" dir="auto">
                          <Highlighted text={detail} query={needle} />
                        </div>
                      ) : null}
                    </div>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          ))}
          {matchingSettings.length ? (
            <CommandGroup heading={<SectionHeading label={t`Settings`} count={matchingSettings.length} />}>
              {matchingSettings.map((setting) => (
                <CommandItem
                  key={setting.id}
                  value={`setting:${setting.id}`}
                  onSelect={() => {
                    onSelectSetting?.(setting.id);
                    onOpenChange(false);
                  }}
                  className="items-center gap-3 rounded-xl! px-2.5 py-2"
                >
                  <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground" aria-hidden>
                    <Settings size={15} />
                  </span>
                  <span className="truncate text-foreground">
                    <Highlighted text={setting.label} query={needle} />
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}
          {loading ? (
            <div className="px-3 py-3 text-[13px] text-muted-foreground" aria-live="polite">
              <Trans>Searching…</Trans>
            </div>
          ) : null}
          {failed ? (
            <div className="flex items-center justify-between gap-2 px-3 py-3 text-[13px] text-muted-foreground" role="alert">
              <Trans>Search failed</Trans>
              <button type="button" className="underline" onClick={() => setRetry((value) => value + 1)}>
                <Trans>Retry</Trans>
              </button>
            </div>
          ) : null}
        </CommandList>
        {search ? (
          <div className="border-t border-border px-3 py-2 text-[12px] text-muted-foreground">
            <Trans>Tab to switch between kinds of results</Trans>
          </div>
        ) : null}
      </Command>
    </CommandDialog>
  );
}

export { isCommandPaletteHotkey } from "./command-palette-hotkey";
