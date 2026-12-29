import { Layers } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { SaladGroupPreview, SaladGroupView } from "../../src/contracts/salad-group";
import { ApiResponseError, apiRequest } from "./api-access";
import type { AuthSession } from "./auth";
import { formatPanelMessage, type PanelMessageValues, usePanelI18n } from "./i18n/panel-i18n";
import * as messages from "./i18n/messages/salad";
import { PanelDisclosure } from "./ui/patterns";
import { Button, Field, Form, Input, Text } from "./ui/primitives";

function useSaladI18n() {
  const { locale } = usePanelI18n();
  const t = (key: keyof typeof messages.en, values?: PanelMessageValues) =>
    formatPanelMessage(messages[locale][key], values);
  return { t, locale };
}

const base = "/v1/nodes/salad-group";
const validCode = /^[A-Za-z0-9_-]{128,2400}$/;

export function saladLinkCode(hash: string) {
  if (!hash.startsWith("#salad=")) return null;
  const code = hash.slice(7);
  return validCode.test(code) ? code : null;
}

export function canApprove(preview: SaladGroupPreview, confirmation: string, now: number) {
  return now < preview.expiresAt && /^[0-9a-f]{8}$/.test(confirmation)
    && confirmation === preview.operatorFingerprint.slice(-8);
}

type Operation = "load" | "review" | "approve" | "revoke";
type Problem = "statusError" | "reviewError" | "mutationError" | "sessionError";

// A lost response may follow a committed change. Reconcile once and never replay the write.
export async function changeGroup(op: "approve" | "revoke", token: string,
  post: RequestInit & { signal: AbortSignal }, onReconcile: () => void): Promise<SaladGroupView | null> {
  try {
    const result = await apiRequest<SaladGroupView>(base + "/" + op, token, post);
    if (result?.status !== (op === "approve" ? "approved" : "revoked")) throw new Error("Unconfirmed group permission");
    return result;
  } catch (error) {
    if (post.signal.aborted) throw error;
    onReconcile();
    return apiRequest<SaladGroupView | null>(base, token, { signal: post.signal });
  }
}

// The parent keys this component by the authenticated owner so a change drops all private state.
export function SaladGroupPanel({ session, onSignIn }: { session: AuthSession | null; onSignIn(): void }) {
  const { t, locale } = useSaladI18n();
  const id = useId();
  const disclosure = useRef<HTMLDetailsElement>(null);
  const entry = useRef<HTMLInputElement>(null);
  const verify = useRef<HTMLInputElement>(null);
  const revokeButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const active = useRef<AbortController | null>(null);
  const [opened, setOpened] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [view, setView] = useState<SaladGroupView | null | undefined>(undefined);
  const [preview, setPreview] = useState<SaladGroupPreview | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [revoking, setRevoking] = useState(false);
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState<Operation | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const token = session?.accessToken;

  useEffect(() => {
    function readLink() {
      const invitation = saladLinkCode(window.location.hash);
      if (!invitation || !disclosure.current) return;
      const outer = disclosure.current.parentElement?.closest("details");
      if (outer) outer.open = true;
      disclosure.current.open = true;
      setOpened(true);
      if (session) {
        setLink(invitation);
        window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
      }
    }
    readLink();
    window.addEventListener("hashchange", readLink);
    return () => window.removeEventListener("hashchange", readLink);
  }, [session]);

  const run = useCallback(async (op: Operation, input?: object, expectedGrant?: string) => {
    if (!token || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setBusy(op);
    setProblem(null);
    const post = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal };
    try {
      if (op === "review") {
        const result = await apiRequest<SaladGroupPreview>(base + "/review", token, post);
        if (!signal.aborted) {
          setExpired(result.expiresAt <= Date.now());
          setPreview(result);
        }
      } else {
        const result = op === "load"
          ? await apiRequest<SaladGroupView | null>(base, token, { signal })
          : await changeGroup(op, token, post, () => {
            setPreview(null);
            setRevoking(false);
            setConfirmation("");
            setView(undefined);
            setBusy("load");
            setProblem("mutationError");
          });
        if (!signal.aborted) {
          if (expectedGrant && result?.grantId === expectedGrant &&
            result.status === (op === "approve" ? "approved" : "revoked")) setProblem(null);
          setView(result);
          setPreview(null);
          setCode("");
          setConfirmation("");
          setRevoking(false);
          if (op !== "load") window.requestAnimationFrame(() => (op === "approve" ? revokeButton.current : entry.current)?.focus());
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      const sessionExpired = error instanceof ApiResponseError && error.status === 401;
      if (op !== "review") setView(undefined);
      if (!signal.aborted) setProblem(sessionExpired ? "sessionError" : op === "review" ? "reviewError" : op === "load" ? "statusError" : "mutationError");
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(null);
      }
    }
  }, [token]);

  useEffect(() => {
    if (opened && token) void run("load");
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [opened, token, run]);

  useEffect(() => {
    if (!link || busy || view === undefined) return;
    setLink(null);
    setConfirmation("");
    setPreview(null);
    setRevoking(false);
    if (view?.status === "approved") return;
    setCode(link);
    void run("review", { code: link });
  }, [link, busy, view, run]);

  useEffect(() => {
    if (!preview) return;
    verify.current?.focus();
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, preview.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [preview]);

  useEffect(() => {
    if (revoking) cancelButton.current?.focus();
  }, [revoking]);

  function cancel() {
    setRevoking(false);
    setPreview(null);
    setConfirmation("");
    setProblem(null);
    window.requestAnimationFrame(() => (revoking ? revokeButton.current : entry.current)?.focus());
  }

  const granted = view?.status === "approved";
  const group = preview ?? view;
  return <PanelDisclosure icon={Layers} title={t("salad.title")} disclosureRef={disclosure}
    onToggle={(event) => { if (event.target === event.currentTarget && event.currentTarget.open) setOpened(true); }}>
    <div className="salad-group-content" onKeyDown={(event) => {
      if (event.key === "Escape" && !busy && (preview || revoking)) {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    }}>
      {!session ? <Button type="button" onClick={onSignIn}>{t("salad.signIn")}</Button> : <>
        {busy && <Text role="status">{t(`salad.busy.${busy}`)}</Text>}
        {problem && <Text role="alert">{t(`salad.${problem}`)}</Text>}
        {problem === "sessionError" && <Button type="button" onClick={onSignIn}>{t("salad.signIn")}</Button>}
        {view !== undefined && !preview && <Text role="status">{t(granted ? "salad.active" : view ? "salad.revoked" : "salad.none")}</Text>}
        {group && <SaladGroupFacts group={group} />}
        {granted && view && <>
          <Text>{t("salad.count", { count: view.members.length, max: view.maxNodes })}</Text>
          {view.members.length > 0 && <ul>{view.members.map(({ nodeId, ready }) =>
            <li key={nodeId}><code>{nodeId}</code>{" "}{t(ready ? "salad.verified" : "salad.pending")}</li>)}</ul>}
          {revoking ? <>
            <Text id={id + "-revoke"}>{t("salad.revokeWarning")}</Text>
            <div className="page-actions">
              <Button ref={cancelButton} type="button" disabled={!!busy} onClick={cancel}>{t("salad.cancel")}</Button>
              <Button type="button" variant="danger" disabled={!!busy} aria-describedby={id + "-revoke"}
                onClick={() => void run("revoke", { grantId: view.grantId, confirmation: "REVOKE" }, view.grantId)}>{t("salad.confirmRevoke")}</Button>
            </div>
          </> : <Button ref={revokeButton} type="button" disabled={!!busy} onClick={() => setRevoking(true)}>{t("salad.revoke")}</Button>}
        </>}
        {!granted && view !== undefined && (preview ? <Form onSubmit={(event) => {
          event.preventDefault();
          if (canApprove(preview, confirmation, Date.now())) void run("approve", { code, confirmation }, preview.grantId);
        }}>
          <Text id={id + "-consent"}>{t("salad.scope")}</Text>
          <Text>{t("salad.expires", { time: new Date(preview.expiresAt).toLocaleString(locale) })}</Text>
          {expired && <Text role="alert">{t("salad.expired")}</Text>}
          <Field htmlFor={id + "-verify"} label={t("salad.verify")} hint={t("salad.verifyHint")}>
            <Input ref={verify} id={id + "-verify"} autoComplete="off" spellCheck={false} maxLength={8}
              disabled={!!busy || expired} value={confirmation} aria-describedby={id + "-verify-hint"}
              onChange={(event) => setConfirmation(event.target.value)} />
          </Field>
          <div className="page-actions">
            <Button type="submit" variant="primary" aria-describedby={id + "-consent"}
              disabled={!!busy || expired || !canApprove(preview, confirmation, Date.now())}>{t("salad.approve")}</Button>
            <Button type="button" disabled={!!busy} onClick={cancel}>{t("salad.cancel")}</Button>
          </div>
        </Form> : <Form onSubmit={(event) => {
          event.preventDefault();
          if (validCode.test(code)) void run("review", { code });
        }}>
          <Field htmlFor={id + "-code"} label={t("salad.code")}>
            <Input ref={entry} id={id + "-code"} value={code} maxLength={2400} autoComplete="off" spellCheck={false}
              disabled={!!busy} onChange={(event) => setCode(event.target.value.trim())} />
          </Field>
          <Button type="submit" variant="secondary" disabled={!!busy || !validCode.test(code)}>{t("salad.review")}</Button>
        </Form>)}
        {!preview && !revoking && <Button type="button" disabled={!!busy} onClick={() => void run("load")}>{t("salad.refresh")}</Button>}
      </>}
    </div>
  </PanelDisclosure>;
}

export function SaladGroupFacts({ group }: { group: SaladGroupPreview | SaladGroupView }) {
  const { t } = useSaladI18n();
  return <dl className="salad-group-facts">
    {(["organization", "project", "name", "operatorFingerprint"] as const).map((field) =>
      <div key={field}><dt>{t(`salad.${field}`)}</dt><dd><bdi>{group[field]}</bdi></dd></div>)}
  </dl>;
}
