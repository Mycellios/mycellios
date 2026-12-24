import { type MouseEvent, useEffect, useState } from "react";
import {
  ArrowRight, ArrowUpRight, Boxes, CircleUserRound, Globe2, KeyRound,
  LayoutDashboard, Monitor, Network, Sprout, Wallet,
} from "lucide-react";
import { isEnginePath } from "../../../src/contracts/engine-pages.js";
import brandMark from "../assets/mycellios-mark-ivory.png";
import { AccountModal } from "../AccountModal";
import { PanelI18nProvider, usePanelI18n } from "../i18n/panel-i18n";
import { Button, Heading, Link, Text } from "../ui/primitives";
import { parseStatsSnapshot } from "../stats-model";
import { EngineKeys } from "./EngineKeys";
import { Playground } from "./Playground";
import { AccountView, Figures } from "./AccountView";
import { useEngineSession } from "./useEngineSession";
import "../ui/agent-style.css";
import "./engine.css";

const pages = [
  ["overview", "/engine", LayoutDashboard],
  ["models", "/engine/models", Boxes],
  ["keys", "/engine/keys", KeyRound],
  ["devices", "/engine/devices", Monitor],
  ["billing", "/engine/billing", Wallet],
] as const;

const welcomeTitles = {
  overview: "engine.intro", models: "engine.introModels", keys: "engine.introKeys",
  devices: "engine.introDevices", billing: "engine.introBilling",
} as const;

function PublicActivity() {
  const { t, locale } = usePanelI18n();
  const [summary, setSummary] = useState<ReturnType<typeof parseStatsSnapshot>["summary"]>();
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    void fetch("/public/v1/snapshot", { cache: "no-store", signal }).then(async response => {
      if (!response.ok) return;
      const snapshot = parseStatsSnapshot(await response.json());
      if (!signal.aborted) setSummary(snapshot.summary);
    }).catch(() => { /* Public numbers are optional. */ });
    return () => controller.abort();
  }, []);
  if (!summary) return null;
  return <section className="eng-public">
    <Link href="/network" className="eng-action">{t("engine.network")} <ArrowUpRight size={16} /></Link>
    <Figures values={[
      [t("engine.onlineNodes"), summary.online.toLocaleString(locale)],
      [t("engine.registered"), summary.registered.toLocaleString(locale)],
      [t("engine.tasks"), summary.completedJobs.toLocaleString(locale)],
    ]} />
  </section>;
}

function currentPath() {
  return globalThis.location?.pathname.replace(/\/+$/, "") ?? "/engine";
}

function Console() {
  const { t, locale, setLocale } = usePanelI18n();
  const [open, setOpen] = useState(false);
  const auth = useEngineSession();
  const { session, ready, config, getSession, retryRole, identity } = auth;
  const [path, setPath] = useState(currentPath);
  const [page] = pages.find(([, href]) => href === path) ?? pages[0];
  const account = session ? session.user.email ?? t("shell.account.fallbackName") : t("shell.account.signIn");
  const props = { getSession, ...(config.publicApiBaseUrl ? { apiBaseUrl: config.publicApiBaseUrl } : {}) };
  useEffect(() => {
    if (open && session && !identity) void retryRole().catch(() => undefined);
  }, [open, session, identity, retryRole]);

  useEffect(() => {
    const syncPath = () => setPath(currentPath());
    window.addEventListener("popstate", syncPath);
    return () => window.removeEventListener("popstate", syncPath);
  }, []);

  function navigate(event: MouseEvent<HTMLDivElement>) {
    if (open || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
        event.shiftKey || event.altKey || !(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>("a[href]");
    if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self") ||
        link.origin !== window.location.origin || link.hash) return;
    const next = link.pathname.replace(/\/+$/, "");
    if (!isEnginePath(next)) return;
    event.preventDefault();
    if (next === currentPath() && link.search === window.location.search && !window.location.hash) return;
    window.history.pushState(null, "", link.href);
    setPath(next);
    window.scrollTo(0, 0);
  }

  return <div className="engine" onClick={navigate}>
    <aside className="eng-side" inert={open}>
      <Link href="/" className="eng-brand" aria-label="Mycellios"><img src={brandMark} width="40" height="40" alt="" /><span>Mycellios <em>Engine</em></span></Link>
      <nav aria-label="Engine">{pages.map(([id, href, Icon]) =>
        <Link key={id} href={href} aria-current={page === id ? "page" : undefined} title={t(`engine.${id}`)} aria-label={t(`engine.${id}`)}>
          <Icon size={18} /><span>{t(`engine.${id}`)}</span>
          <span className="eng-short">{t(id === "keys" ? "engine.shortKeys" : id === "devices" ? "engine.shortDevices" : id === "billing" ? "engine.shortBilling" : `engine.${id}`)}</span>
        </Link>)}</nav>
      <div className="eng-tools">
        <Link href="/network" aria-label={t("engine.network")} title={t("engine.network")}><Network size={18} /><span>{t("engine.network")}</span><ArrowUpRight size={14} /></Link>
        <Link href="/agent/app" aria-label="Mycellios Agent" title="Mycellios Agent"><Sprout size={18} /><span>Mycellios Agent</span><ArrowUpRight size={14} /></Link>
        <Button aria-label={t("engine.language")} title={t("engine.language")} onClick={() => setLocale(locale === "es" ? "en" : "es")}><Globe2 size={18} /><span>{locale === "es" ? "Español" : "English"}</span></Button>
        <Button disabled={!ready || !config.enabled} aria-label={account} title={account} onClick={() => setOpen(true)}><CircleUserRound size={18} /><span>{account}</span></Button>
      </div>
    </aside>
    <main className="eng-main" inert={open}>
      <header><small>Mycellios Engine</small><Heading as="h1">{t(`engine.${page}`)}</Heading></header>
      {!ready ? <Text role="status">{t("engine.loading")}</Text> : !session ? <>
        <section className="eng-actions eng-welcome">
          <div><Heading>{t(welcomeTitles[page])}</Heading><Text>{t("engine.description")}</Text></div>
          {config.enabled ? <Button variant="primary" size="lg" onClick={() => setOpen(true)}>{t("shell.account.signInTitle")} <ArrowRight size={17} /></Button>
            : <><Text role="alert">{t("engine.unavailable")}</Text><Button variant="secondary" onClick={auth.retry}>{t("engine.retry")}</Button></>}
        </section>
        <PublicActivity />
      </> : page === "models" ? <Playground key={session.user.id} {...props} />
        : page === "keys" ? <EngineKeys key={session.user.id} {...props} />
        : <AccountView key={`${session.user.id}:${page}`} page={page} {...props} />}
    </main>
    {open && <AccountModal key={session?.user.id ?? "guest"} ready={ready} config={config} onConfigLoaded={auth.setConfig}
      session={session} identity={identity} onRetryRole={retryRole} onClose={() => setOpen(false)}
      onAuthenticated={(next, role) => { auth.replace(next, role); setOpen(false); }}
      onSignOut={() => { auth.logout(); setOpen(false); }} />}
  </div>;
}

export function EngineApp() {
  return <PanelI18nProvider><Console /></PanelI18nProvider>;
}
