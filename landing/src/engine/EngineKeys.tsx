import { useEffect, useState } from "react";
import { Copy, ExternalLink, KeyRound } from "lucide-react";
import { AGENT_API_KEYS_URL } from "../../../src/contracts/agent-account-links";
import { createApiKey, loadApiAccount, loadApiKeys, type ApiAccount, type ApiKeySummary } from "../api-access";
import { usePanelI18n } from "../i18n/panel-i18n";
import { Button, Form, Input, Link, Text } from "../ui/primitives";
import type { EngineAccess } from "./Playground";
import "./playground.css";

export function EngineKeys({ getSession, apiBaseUrl }: EngineAccess) {
  const { t, locale } = usePanelI18n();
  const [keys, setKeys] = useState<ApiKeySummary[]>();
  const [limits, setLimits] = useState<ApiAccount["limits"]>();
  const [name, setName] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(false);
  const [copy, setCopy] = useState<"copy" | "copied" | "copyManual">("copy");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let alive = true;
    getSession().then(async session => {
      if (!session) throw Error();
      const { accessToken } = session;
      const [list, account] = await Promise.all([loadApiKeys(accessToken, apiBaseUrl), loadApiAccount(accessToken, apiBaseUrl)]);
      if (alive) {
        setKeys(list.filter(key => !key.revoked_at));
        setLimits(account.limits);
      }
    }).catch(() => { if (alive) setFailure(true); });
    return () => { alive = false; };
  }, [getSession, apiBaseUrl, reload]);

  async function create() {
    if (busy || !name.trim() || secret) return;
    setBusy(true);
    try {
      const session = await getSession();
      if (!session) throw Error();
      const { secret: once, ...summary } = await createApiKey(session.accessToken, name.trim(), apiBaseUrl);
      setKeys(current => [summary, ...(current ?? [])]);
      setSecret(once);
      setName("");
      setCopy("copy");
    } catch { setFailure(true); }
    finally { setBusy(false); }
  }

  return <div className="engine-tool">
    {failure ? <div role="alert">{t(keys ? "playground.keyError" : "engine.error")} <Button onClick={() => {
      setFailure(false); setKeys(undefined); setReload(n => n + 1);
    }}>{t("engine.retry")}</Button></div> : !keys || !limits ? t("engine.loading") : <>
      <Text>{t("playground.limit", { count: keys.length, max: limits.max_active_keys, rpm: limits.requests_per_minute, parallel: limits.max_concurrent })}</Text>
      {secret ? <div className="engine-secret">
        <strong>{t("playground.save")}</strong><code>{secret}</code>
        <Button onClick={async () => {
          try { await navigator.clipboard.writeText(secret); setCopy("copied"); }
          catch { setCopy("copyManual"); }
        }}><Copy size={16} />{t(`playground.${copy}`)}</Button>
        <Button variant="primary" onClick={() => setSecret("")}>{t("playground.done")}</Button>
      </div> : <Form onSubmit={event => { event.preventDefault(); void create(); }}>
        <Input aria-label={t("playground.keyName")} placeholder={t("playground.keyName")} maxLength={80} required value={name} disabled={busy} onChange={e => setName(e.target.value)} />
        <Button type="submit" variant="primary" loading={busy} disabled={!name.trim() || keys.length >= limits.max_active_keys}>{t("playground.create")}</Button>
      </Form>}
      {!keys.length && <Text>{t("playground.noKeys")}</Text>}
      {keys.map(key => <div className="engine-key" key={key.id}><KeyRound size={17} /><strong>{key.name}</strong><code>{key.prefix}…</code><time dateTime={key.created_at}>{new Date(key.created_at).toLocaleDateString(locale)}</time></div>)}
    </>}
    <Link href={AGENT_API_KEYS_URL}>{t("playground.manage")} <ExternalLink size={14} /></Link>
  </div>;
}
