import { useEffect, useState } from "react";
import { ArrowUpRight, Monitor } from "lucide-react";
import { AGENT_API_PLAN_URL, AGENT_API_USAGE_URL } from "../../../src/contracts/agent-account-links";
import { apiRequest, loadApiAccount, loadOwnedNodes, type ApiAccount, type OwnedNode } from "../api-access";
import type { AuthSession } from "../auth";
import { usePanelI18n } from "../i18n/panel-i18n";
import { Button, Heading, Link, Text } from "../ui/primitives";

type Wallet = { balanceMicrounits: number; contributionEarnedMicrounits?: number; availableMicrounits?: number; reservedMicrounits?: number };
type Usage = {
  id: string;
  model: string;
  created_at: string;
  completed_at: string | null;
  total_tokens: number;
  status: "completed" | "pending" | "failed";
};
type Data = { billing?: { tokenDebt: number; subscription: { status: "active" | "past_due" | "cancelled" } | null }; account?: ApiAccount; wallet?: Wallet; devices?: OwnedNode[]; usage?: Usage[] };
type Props = {
  page: "overview" | "billing" | "devices";
  getSession: () => Promise<AuthSession | null>;
  apiBaseUrl?: string;
};

function useData({ page, getSession, apiBaseUrl }: Props) {
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<Data>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(false);
    async function load() {
      const session = await getSession();
      if (controller.signal.aborted) return;
      if (!session) throw new Error();
      const token = session.accessToken;
      function read<T>(path: string) {
        return apiRequest<T>(path, token, { signal: controller.signal }, apiBaseUrl);
      }
      const jobs: Promise<Data>[] = [];
      if (page !== "devices") {
        jobs.push(loadApiAccount(token, apiBaseUrl).then(account => {
          if (!account?.limits || !Number.isFinite(account.token_balance)) throw new Error();
          return { account };
        }));
        jobs.push(read<Wallet>("/v1/account/economy").then(wallet => {
          if (!Number.isSafeInteger(wallet.balanceMicrounits)) throw new Error();
          return { wallet };
        }));
      }
      if (page === "billing") jobs.push(read<NonNullable<Data["billing"]>>("/v1/billing/account").then(billing => ({ billing })));
      if (page !== "billing") jobs.push(loadOwnedNodes(token, apiBaseUrl).then(devices => {
        if (!Array.isArray(devices)) throw new Error();
        return { devices };
      }));
      if (page === "overview") jobs.push(read<{ data: Usage[] }>("/v1/account/usage?limit=100").then(result => {
        if (!Array.isArray(result.data) || result.data.some(row =>
          !Number.isFinite(Date.parse(row.created_at)) || !Number.isFinite(row.total_tokens))) throw new Error();
        return { usage: result.data };
      }));
      await Promise.all(jobs.map(job => job.then(part => {
        if (!controller.signal.aborted) setData(previous => ({ ...previous, ...part }));
      }).catch(() => { if (!controller.signal.aborted) setError(true); })));
    }
    void load().catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [attempt, page, getSession, apiBaseUrl]);
  return { data, loading, error, retry: () => { setData({}); setAttempt(n => n + 1); } };
}

export function Figures({ values }: { values: [string, string][] }) {
  return <dl className="eng-figures">{values.map(([label, value]) =>
    <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

function Recent({ usage }: { usage: Usage[] }) {
  const { t, locale } = usePanelI18n();
  const durations = usage.filter(row => row.status === "completed" && row.completed_at)
    .map(row => Date.parse(row.completed_at!) - Date.parse(row.created_at)).filter(ms => ms >= 0);
  const peak = Math.max(1, ...usage.map(row => row.total_tokens));
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  return <section className="eng-block">
    <Heading>{t("engine.recent")}</Heading>
    {!usage.length ? <><Text>{t("engine.noUsage")}</Text><Link href="/engine/models" variant="secondary">{t("engine.try")}</Link></> : <>
      <Text>{t("engine.window")}{durations.length > 0 && <> · {t("engine.duration")} {Math.round(durations.reduce((sum, ms) => sum + ms, 0) / durations.length).toLocaleString(locale)} ms</>}</Text>
      <div className="eng-chart" aria-hidden="true">{[...usage].reverse().map(row =>
        <i key={row.id} title={`${row.model} · ${row.total_tokens} tokens`} style={{ height: `${100 * row.total_tokens / peak}%` }} />)}</div>
      <ol className="eng-list">{usage.map(row =>
        <li key={row.id}><div>{row.model}<time dateTime={row.created_at}>{date.format(new Date(row.created_at))}</time></div>
          <small data-status={row.status}>{t(`engine.${row.status}`)}</small>
          <strong>{row.total_tokens.toLocaleString(locale)} tokens</strong></li>)}</ol>
    </>}
  </section>;
}

export function AccountView(props: Props) {
  const { t, locale } = usePanelI18n();
  const { loading, error, retry, data: { billing, wallet, account, devices, usage } } = useData(props);
  const number = (value?: number) => value?.toLocaleString(locale) ?? "—";
  const credits = (value?: number) => value === undefined ? "—" :
    (value / 1_000_000).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 6 });
  const available: [string, string] = [t("engine.credits"), credits(wallet?.availableMicrounits ?? wallet?.balanceMicrounits)];
  const tokens: [string, string] = [t("engine.tokens"), number(account?.token_balance)];
  return <>
    {loading && <Text role="status">{t("engine.loading")}</Text>}
    {error && <div className="eng-actions" role="alert">{t("engine.error")}<Button variant="secondary" disabled={loading} onClick={retry}>{t("engine.retry")}</Button></div>}
    {props.page === "overview" && <>
      <Figures values={[available, tokens, [t("engine.requests"), number(account?.request_count)],
        [t("engine.active"), number(devices?.filter(device => device.status === "active" && device.connected).length)]]} />
      {usage && <Recent usage={usage} />}
    </>}
    {props.page === "billing" && <>
      <Figures values={[[t("engine.balance"), credits(wallet?.balanceMicrounits)],
        [t("engine.reserved"), credits(wallet?.reservedMicrounits)], available, tokens]} />
      {billing && <section className="eng-block"><Heading>Mycellios Go</Heading>
        <Figures values={[[t("engine.subscription"), billing.subscription ? t(({ active: "engine.planActive", past_due: "engine.pastDue", cancelled: "engine.cancelled" } as const)[billing.subscription.status]) : t("engine.none")],
          [t("engine.debt"), number(billing.tokenDebt)], [t("engine.earned"), credits(wallet?.contributionEarnedMicrounits)]]} />
      </section>}
      {account && <section className="eng-block"><Heading>{t("engine.limits")}</Heading>
        <Figures values={[[t("engine.minute"), number(account.limits.requests_per_minute)],
          [t("engine.concurrent"), number(account.limits.max_concurrent)], [t("engine.maxKeys"), number(account.limits.max_active_keys)]]} />
      </section>}
      <div className="eng-actions"><Link href={AGENT_API_PLAN_URL} variant="primary">{t("engine.plan")} <ArrowUpRight size={16} /></Link>
        <Link href={AGENT_API_USAGE_URL} className="eng-action">{t("engine.usage")} <ArrowUpRight size={16} /></Link></div>
    </>}
    {props.page === "devices" && <>
      {devices && (devices.length ? <ul className="eng-list">{devices.map(node => {
        const status = node.status === "revoked" ? "revoked" : node.connected ? "online" : "offline";
        const accelerator = node.observed?.diagnostics?.capacity.primaryAccelerator?.name;
        return <li key={node.nodeId}><Monitor size={19} /><div>{accelerator ?? node.nodeId}
          {accelerator && <small>{node.nodeId}</small>}</div><strong data-status={status}>{t(`engine.${status}`)}</strong></li>;
      })}</ul> : <Text>{t("engine.noDevices")}</Text>)}
      <div className="eng-actions"><Link href="/downloads/desktop" variant="primary">{t("engine.download")} <ArrowUpRight size={16} /></Link>
        <Link href="/network?view=contribute" className="eng-action">{t("engine.connect")} <ArrowUpRight size={16} /></Link></div>
    </>}
  </>;
}
