import { useEffect, useState } from "react";
import { Play } from "lucide-react";
import { apiRequest, ApiResponseError } from "../api-access";
import type { AuthSession } from "../auth";
import { usePanelI18n } from "../i18n/panel-i18n";
import { Button, FieldLabel, Input, Select, Text, Textarea } from "../ui/primitives";
import "./playground.css";

export interface EngineAccess {
  getSession: () => Promise<AuthSession | null>;
  apiBaseUrl?: string;
}
interface Model {
  id: string;
  name?: string;
  task?: string;
  processing?: string;
  available?: boolean;
  experimental?: boolean;
  max_output_tokens?: number;
}
interface Quote { token: string; maximumMicrounits: number; expiresAt: number }
interface Completion { mycellios?: { creditsMicrounits?: number }; choices?: { message?: { content?: string } }[] }
interface Outcome { status: string; response?: Completion }

export function testRoute(model: Model) {
  if (model.available === false || model.experimental || (model.task && model.task !== "chat")) return null;
  if (model.id.startsWith("mycellios/managed/")) return "managed";
  return model.processing === "network" && !/embed|transcrib|kokoro|speech|rerank/i.test(model.id) ? "native" : null;
}

export function missingReceipt(checking: boolean, reason: unknown) {
  return checking && reason instanceof ApiResponseError && reason.code === "managed_receipt_missing";
}

export function definitiveExecutionFailure(checking: boolean, reason: unknown) {
  return !checking && reason instanceof ApiResponseError && !!reason.code &&
    ["insufficient_contribution_credits", "managed_free_daily_limit_reached", "managed_free_tier_exhausted", "managed_direct_unavailable",
      "managed_quote_expired_or_changed", "managed_price_changed", "managed_operator_budget_exceeded"].includes(reason.code);
}

export function Playground({ getSession, apiBaseUrl }: EngineAccess) {
  const { t, locale } = usePanelI18n();
  const [models, setModels] = useState<Model[]>();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState("");
  const [prompt, setPrompt] = useState("");
  const [quote, setQuote] = useState<Quote>();
  const [pending, setPending] = useState("");
  const [cost, setCost] = useState<number>();
  const [output, setOutput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    getSession().then(async session => {
      if (!session) throw Error();
      const { data } = await apiRequest<{ data: Model[] }>("/v1/models", session.accessToken, { signal: controller.signal }, apiBaseUrl);
      if (!controller.signal.aborted) setModels([...data].sort((a,b) => Number(!!testRoute(b)) - Number(!!testRoute(a))));
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [apiBaseUrl, getSession, retry]);
  useEffect(() => {
    if (!quote) return;
    const timer = window.setTimeout(() => setQuote(undefined), Math.max(0, quote.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [quote]);

  const matches = models?.filter(model => [model.id, model.name].some(text => text?.toLowerCase().includes(search.trim().toLowerCase())));
  const model = matches?.find(item => item.id === selected) ?? matches?.[0];
  const route = model && testRoute(model);
  const max = Math.min(256, model?.max_output_tokens ?? 256);
  function reset() {
    setQuote(undefined);
    setError(false);
    setOutput("");
    setCost(undefined);
  }

  async function run() {
    if (!model || !route || !prompt.trim() || busy) return;
    setBusy(true);
    setError(false);
    setOutput("");
    setCost(undefined);
    try {
      const session = await getSession();
      if (!session) throw Error();
      const post = <T,>(path: string, body: unknown, id?: string) => apiRequest<T>(path, session.accessToken, {
        method: "POST", headers: { "content-type": "application/json", ...(id && { "idempotency-key": id }) },
        body: JSON.stringify(body),
      }, apiBaseUrl);
      const request = { model: model.id, messages: [{ role: "user", content: prompt.trim() }], max_tokens: max };
      let result: Completion | undefined;
      if (route === "native") {
        result = await post<Completion>("/v1/chat/completions", request, crypto.randomUUID());
      } else if (!pending && (!quote || quote.expiresAt <= Date.now())) {
        const offer = await post<Quote>("/v1/managed/quote", request);
        if (!offer.token || !Number.isSafeInteger(offer.maximumMicrounits) || offer.maximumMicrounits < 0 || !(offer.expiresAt > Date.now())) throw Error();
        setQuote(offer);
        return;
      } else {
        // A timeout may occur after settlement. Only reconcile that attempt, never replay it.
        const id = pending || crypto.randomUUID();
        setPending(id);
        setQuote(undefined);
        const outcome = pending
          ? await post<Outcome>("/v1/managed/reconcile", { idempotencyKey: id })
          : await post<Outcome>("/v1/managed/execute", { request, quoteToken: quote?.token }, id);
        if (outcome.status === "released") {
          setPending("");
          setOutput(t("playground.released"));
          return;
        }
        if (outcome.status !== "completed") return;
        setPending("");
        result = outcome.response;
      }
      const content = result?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content) throw Error();
      const charge = result?.mycellios?.creditsMicrounits;
      if (typeof charge === "number" && Number.isSafeInteger(charge) && charge >= 0) setCost(charge / 1e6);
      setOutput(content);
    } catch (reason) {
      // A missing receipt can also mean an unresolved hold. Do not claim a refund or submit again.
      if (missingReceipt(Boolean(pending), reason)) {
        setPending("");
        setOutput(t("playground.missing"));
        return;
      }
      if (definitiveExecutionFailure(Boolean(pending), reason)) {
        setPending("");
      }
      setError(true);
    }
    finally { setBusy(false); }
  }

  const locked = busy || !!pending;
  if (!models) return error ? <div role="alert">{t("engine.error")} <Button onClick={() => { setError(false); setRetry(n => n + 1); }}>{t("engine.retry")}</Button></div> : t("engine.loading");
  return <div className="engine-tool engine-play">
    <div>
      <Input type="search" placeholder={t("playground.search")} aria-label={t("playground.search")} value={search} disabled={locked}
        onChange={event => { reset(); setSearch(event.target.value); }} />
      {model && <Select aria-label={t("engine.models")} value={model.id} disabled={locked} onChange={event => { reset(); setSelected(event.target.value); }}>
        {matches?.map(item => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
      </Select>}
      {model && <code>{model.id}</code>}
      <Text>{!model ? t("playground.empty") : !route ? t("playground.readOnly") : t(route === "managed" ? "playground.external" : "playground.native")}</Text>
    </div>
    {route && <div>
      <FieldLabel>{t("playground.prompt")}
        <Textarea rows={6} maxLength={8000} placeholder={t("playground.hint")} value={prompt} disabled={locked} onChange={event => { reset(); setPrompt(event.target.value); }} />
      </FieldLabel>
      <footer><span>{t("playground.max", { count: max })}</span>
        <Button variant="primary" loading={busy} disabled={!prompt.trim()} onClick={run}><Play size={14} />
          {pending ? t("playground.check") : quote ? t("playground.accept", { cost: (quote.maximumMicrounits / 1e6).toLocaleString(locale, { maximumFractionDigits: 6 }) }) : t(route === "managed" ? "playground.quote" : "playground.run")}
        </Button>
      </footer>
      {pending && !busy ? <Text role="status">{t("playground.pending")}</Text> : error && <Text role="alert">{t("playground.error")}</Text>}
      {output && <section aria-live="polite"><strong>{t("playground.result")}</strong><pre>{output}</pre>
        {cost !== undefined && <Text>{t("playground.cost", { cost: cost.toLocaleString(locale, { maximumFractionDigits: 6 }) })}</Text>}</section>}
    </div>}
  </div>;
}
