import { useEffect, useState } from "react";
import { ArrowRight, ArrowUpRight, Copy } from "lucide-react";
import { usePanelI18n } from "../i18n/panel-i18n";
import { isTestModel, modelDisplayName, type StatsRequestedModel } from "../overview-stats";
import { parseStatsSnapshot } from "../stats-model";
import { Button, Input, Link, Text } from "../ui/primitives";
import { Figures } from "./AccountView";

type ModelStatus = StatsRequestedModel["status"] | "registered" | "unknown";
const statuses = new Set<ModelStatus>(["profiling", "waiting_capacity", "ready", "activating", "active", "incompatible", "failed"]);

function internalModel(id: string) {
  return isTestModel(id) || /^(?:qa-|tiny-random-)|-mrpucchi(?:-|$)/i.test(id.trim());
}

export function publicModels(data: unknown, models: { id: string; replicas: number; pipelines: number }[]) {
  const rows = new Map<string, { id: string; status: ModelStatus }>();
  for (const { id, replicas, pipelines } of models) {
    if (internalModel(id)) continue;
    const key = id.toLowerCase();
    if (replicas > 0 || pipelines > 0) rows.set(key, { id, status: "active" });
    else if (!rows.has(key)) rows.set(key, { id, status: "registered" });
  }
  // The shared statistics parser only checks deployed models.
  if (data && typeof data === "object" && "requestedModels" in data) {
    if (!Array.isArray(data.requestedModels)) throw new Error("Invalid model list");
    for (const request of data.requestedModels) {
      if (typeof request?.id !== "string" || typeof request.status !== "string") throw new Error("Invalid model");
      const { id, status } = request;
      // A pending activation can coexist with a deployment already serving traffic.
      const key = id.toLowerCase();
      if (internalModel(id) || rows.get(key)?.status === "active") continue;
      rows.set(key, { id, status: statuses.has(status) ? status : "unknown" });
    }
  }
  return [...rows.values()];
}

function NetworkData({ models }: { models: boolean }) {
  const { t, locale } = usePanelI18n();
  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<{
    summary: ReturnType<typeof parseStatsSnapshot>["summary"];
    rows: ReturnType<typeof publicModels>;
  } | null>();
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    void fetch("/public/v1/snapshot", { cache: "no-store", signal }).then(async response => {
      if (!response.ok) throw new Error("Snapshot unavailable");
      const raw: unknown = await response.json();
      const snapshot = parseStatsSnapshot(raw);
      const rows = models ? publicModels(raw, snapshot.models) : [];
      if (!controller.signal.aborted) setData({ summary: snapshot.summary, rows });
    }).catch(() => { if (!controller.signal.aborted) setData(null); });
    return () => controller.abort();
  }, [attempt, models]);

  if (data === undefined) return <Text role="status">{t("engine.loading")}</Text>;
  if (!data) return <div className="eng-actions"><Text role="alert">{t("engine.networkError")}</Text>
    <Button variant="secondary" onClick={() => { setData(undefined); setAttempt(attempt + 1); }}>{t("engine.retry")}</Button></div>;
  const { summary, rows } = data;
  if (!models) return <Figures values={[
    [t("engine.onlineNodes"), summary.online.toLocaleString(locale)],
    [t("engine.registered"), summary.registered.toLocaleString(locale)],
    [t("engine.tasks"), summary.completedJobs.toLocaleString(locale)],
  ]} />;

  const search = query.trim().toLowerCase();
  const matches = rows.map(row => ({
    ...row, name: modelDisplayName(row.id, language => t(`overview.language.${language}`)),
  })).filter(row => row.name.toLowerCase().includes(search) || row.id.toLowerCase().includes(search));
  return <section className="engine-tool">
    <Input type="search" aria-label={t("engine.search")} placeholder={t("engine.search")}
      value={query} onChange={event => setQuery(event.target.value)} />
    {matches.length ? <ul className="eng-list">{matches.map(({ id, name, status }) =>
      <li key={id}><div>{name}<small>{id}</small></div>
        <strong data-status={status}>{t(`engine.model.${status}`)}</strong></li>)}</ul>
      : <Text role="status">{t(rows.length ? "engine.noMatch" : "engine.emptyModels")}</Text>}
  </section>;
}

const example = `curl https://www.mycellios.com/v1/chat/completions \\
  -H "Authorization: Bearer $MYCELLIOS_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "MODEL_ID",
    "messages": [{"role": "user", "content": "Hello"}]
  }'`;

function ApiExample() {
  const { t } = usePanelI18n();
  const [state, setState] = useState<"copy" | "copied" | "copyError">("copy");
  async function copy() {
    try {
      await navigator.clipboard.writeText(example);
      setState("copied");
    } catch { setState("copyError"); }
  }
  return <>
    <section className="engine-tool">
      <footer><span>cURL</span><Button variant="secondary" onClick={copy}><Copy size={15} />
        <span aria-live="polite">{t(state === "copied" ? "engine.copied" : "engine.copy")}</span></Button></footer>
      <pre><code>{example}</code></pre>
      {state === "copyError" && <Text role="alert">{t("engine.copyError")}</Text>}
      <Text>{t("engine.replace")}</Text>
    </section>
    <Link href="/docs" className="eng-action">{t("engine.docs")} <ArrowUpRight size={16} /></Link>
  </>;
}

export function PublicView({ page }: { page: "overview" | "models" | "keys" | "devices" | "billing" }) {
  const { t } = usePanelI18n();
  if (page === "models") return <NetworkData models />;
  if (page === "keys") return <ApiExample />;
  if (page === "devices") return <>
    <ol className="eng-steps">{(["install", "pair", "verify"] as const).map(step =>
      <li key={step}>{t(`engine.step.${step}`)}</li>)}</ol>
    <div className="eng-actions">
      <Link href="/downloads/desktop" variant="secondary">{t("engine.download")} <ArrowUpRight size={16} /></Link>
      <Link href="/network?view=contribute" className="eng-action">{t("engine.connect")} <ArrowUpRight size={16} /></Link>
    </div>
  </>;
  if (page === "billing") return <>
    <section className="engine-tool eng-rate"><strong>{t("engine.rate")}</strong><Text>{t("engine.cost")}</Text></section>
    <Link href="/pricing" className="eng-action">{t("engine.prices")} <ArrowUpRight size={16} /></Link>
  </>;
  return <section className="eng-public">
    <Link href="/network" className="eng-action">{t("engine.network")} <ArrowUpRight size={16} /></Link>
    <NetworkData models={false} />
    <Link href="/engine/models" className="eng-action">{t("engine.explore")} <ArrowRight size={16} /></Link>
  </section>;
}
