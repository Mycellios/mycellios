import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Play } from "lucide-react";
import { apiRequest, ApiResponseError } from "../api-access";
import type { AuthSession } from "../auth";
import { usePanelI18n } from "../i18n/panel-i18n";
import { Button, Disclosure, DisclosureSummary, FieldLabel, Input, Select, Text, Textarea } from "../ui/primitives";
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
interface Consent { notice: string; accepted: boolean }

export const DIRECT_MUSE = "mycellios/managed/direct/muse-glimmer-1.5-free";
export const DIRECT_WHISPER = "mycellios/managed/direct/whisper-base-free";
export const VAST_CONSENT_NOTICE = "shared-gpu-v2-50-200-10000-50000";
const MUSE_MAX_INPUT_BYTES = 1000;
const MAX_AUDIO_BYTES = 1_448_192;

export function isDirectFree(id: string) {
  return id === DIRECT_MUSE || id === DIRECT_WHISPER;
}

export function acceptsQuote(id: string, amount: number) {
  return Number.isSafeInteger(amount) && amount >= 0 && (!isDirectFree(id) || amount === 0);
}

export function utf8Bytes(text: string) {
  return new TextEncoder().encode(text).length;
}

function bytesToBase64(raw: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < raw.length; offset += 0x8000) {
    binary += String.fromCharCode(...raw.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

/** Mirrors the coordinator's WAV admission: mono PCM16, 16/24 kHz, <= 30 s. */
export function validateWav(input: ArrayBuffer | Uint8Array): string | null {
  const raw = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (raw.length < 46 || raw.length > MAX_AUDIO_BYTES) return null;
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const ascii = (start: number, length: number) => String.fromCharCode(...raw.subarray(start, start + length));
  if (ascii(0, 4) !== "RIFF" || view.getUint32(4, true) !== raw.length - 8 || ascii(8, 4) !== "WAVE") return null;
  let offset = 12, rate = 0, samples = 0;
  for (let i = 0; i < 64 && offset + 8 <= raw.length; i++) {
    const kind = ascii(offset, 4), size = view.getUint32(offset + 4, true), start = offset + 8;
    offset = start + size + (size & 1);
    if (offset > raw.length) return null;
    if (kind === "fmt ") {
      if (rate || !(size === 16 || (size === 18 && view.getUint16(start + 16, true) === 0))) return null;
      rate = view.getUint32(start + 4, true);
      if (![16000, 24000].includes(rate) || view.getUint16(start, true) !== 1 || view.getUint16(start + 2, true) !== 1
        || view.getUint32(start + 8, true) !== rate * 2 || view.getUint16(start + 12, true) !== 2 || view.getUint16(start + 14, true) !== 16) return null;
    } else if (kind === "data") {
      if (!rate || samples || !size || size % 2 || size > 60 * rate || raw.length - size > 8192) return null;
      samples = size / 2;
    }
  }
  return offset === raw.length && samples > 0 ? bytesToBase64(raw) : null;
}

export function buildPlaygroundRequest(model: Pick<Model, "id">, prompt: string, audioData: string | undefined, max: number) {
  if (model.id === DIRECT_WHISPER) {
    return audioData ? { model: model.id, messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { format: "wav", data: audioData } }] }] } : null;
  }
  const content = prompt.trim();
  if (!content || (model.id === DIRECT_MUSE && utf8Bytes(content) > MUSE_MAX_INPUT_BYTES)) return null;
  return { model: model.id, messages: [{ role: "user", content }], max_tokens: Math.min(256, max) };
}

export function testRoute(model: Model) {
  if (model.available === false || model.experimental) return null;
  if (isDirectFree(model.id)) return "managed";
  if (model.task && model.task !== "chat") return null;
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
  const [audio, setAudio] = useState<{ name: string; data: string }>();
  const [audioError, setAudioError] = useState(false);
  const [quote, setQuote] = useState<Quote>();
  const [pending, setPending] = useState("");
  const [cost, setCost] = useState<number>();
  const [output, setOutput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [consent, setConsent] = useState<Consent>();
  const [consentHidden, setConsentHidden] = useState(false);
  const [consentError, setConsentError] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [consentRetry, setConsentRetry] = useState(0);
  const audioRequest = useRef(0);
  const directRequest = useRef<AbortController | null>(null);
  useEffect(() => () => directRequest.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    getSession().then(async session => {
      if (!session) throw Error();
      const { data } = await apiRequest<{ data: Model[] }>("/v1/models", session.accessToken, { signal: controller.signal }, apiBaseUrl);
      if (!controller.signal.aborted) setModels([...data].sort((a, b) => Number(!!testRoute(b)) - Number(!!testRoute(a))));
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [apiBaseUrl, getSession, retry]);
  useEffect(() => {
    const controller = new AbortController();
    getSession().then(async session => {
      if (!session) throw Error();
      const result = await apiRequest<Consent>("/v1/managed/vast-consent", session.accessToken, { signal: controller.signal }, apiBaseUrl);
      if (controller.signal.aborted) return;
      setConsentHidden(false); setConsentError(false); setConsent(result); setAgreed(false);
    }).catch(reason => {
      if (controller.signal.aborted) return;
      if (reason instanceof ApiResponseError && (reason.status === 403 || reason.status === 404)) {
        setConsent(undefined); setConsentHidden(true); setConsentError(false);
      } else setConsentError(true);
    });
    return () => controller.abort();
  }, [apiBaseUrl, getSession, consentRetry]);
  useEffect(() => {
    if (!quote) return;
    const timer = window.setTimeout(() => setQuote(undefined), Math.max(0, quote.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [quote]);

  const matches = models?.filter(model => [model.id, model.name].some(text => text?.toLowerCase().includes(search.trim().toLowerCase())));
  const model = matches?.find(item => item.id === selected) ?? matches?.[0];
  const route = model && testRoute(model);
  const max = Math.min(256, model?.max_output_tokens ?? 256);
  const isWhisper = model?.id === DIRECT_WHISPER;
  const isMuse = model?.id === DIRECT_MUSE;
  const direct = !!model && isDirectFree(model.id);
  const promptBytes = utf8Bytes(prompt.trim());
  const inputReady = isWhisper ? !!audio : promptBytes > 0 && (!isMuse || promptBytes <= MUSE_MAX_INPUT_BYTES);

  function reset() {
    audioRequest.current++;
    setQuote(undefined);
    setError(false);
    setOutput("");
    setCost(undefined);
    setAudio(undefined);
    setAudioError(false);
  }

  async function chooseAudio(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    reset();
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_AUDIO_BYTES) { setAudioError(true); return; }
    const id = ++audioRequest.current;
    try {
      const data = validateWav(await file.arrayBuffer());
      if (id !== audioRequest.current) return;
      if (!data) { setAudioError(true); return; }
      setAudio({ name: file.name, data });
    } catch {
      if (id === audioRequest.current) setAudioError(true);
    }
  }

  async function setConsentAccepted(accepted: boolean) {
    if (locked || (accepted && !agreed) || consent?.notice !== VAST_CONSENT_NOTICE) return;
    setConsentBusy(true);
    setConsentError(false);
    try {
      const session = await getSession();
      if (!session) throw Error();
      await apiRequest("/v1/managed/vast-consent", session.accessToken, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ notice: VAST_CONSENT_NOTICE, accepted }),
      }, apiBaseUrl);
      setAgreed(false);
      setConsent({notice: VAST_CONSENT_NOTICE, accepted});
      setSelected(model?.id ?? "");
      setPrompt("");
      setModels(undefined);
      reset();
      setRetry(n => n + 1);
      setConsentRetry(n => n + 1);
    } catch (reason) {
      if (reason instanceof ApiResponseError && (reason.status === 403 || reason.status === 404)) {
        setConsent(undefined); setConsentHidden(true);
      } else setConsentError(true);
    } finally { setConsentBusy(false); }
  }

  async function run() {
    const request = model && buildPlaygroundRequest(model, prompt, audio?.data, max);
    if (!model || !route || !request || busy) return;
    const controller = direct && quote && !pending ? new AbortController() : null;
    directRequest.current = controller;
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
        signal: controller?.signal ?? null,
      }, apiBaseUrl, { directQueue: direct });
      let result: Completion | undefined;
      if (route === "native") {
        result = await post<Completion>("/v1/chat/completions", request, crypto.randomUUID());
      } else if (!pending && (!quote || quote.expiresAt <= Date.now())) {
        const offer = await post<Quote>("/v1/managed/quote", request);
        if (!offer.token || !acceptsQuote(model.id, offer.maximumMicrounits) || !(offer.expiresAt > Date.now())) throw Error();
        setQuote(offer);
        return;
      } else {
        if (!pending && quote && !acceptsQuote(model.id, quote.maximumMicrounits)) { setError(true); return; }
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
      // Consent is checked before any reservation, so this is safe to refresh without replaying.
      if (reason instanceof ApiResponseError && reason.code === "managed_vast_consent_required") {
        setPending("");
        setQuote(undefined);
        setConsentRetry(n => n + 1);
        setError(true);
        return;
      }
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
    finally { directRequest.current = null; setBusy(false); }
  }

  const locked = busy || !!pending || consentBusy;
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
      {(consentError || (consent && !consentHidden)) && <Disclosure className="engine-consent">
        <DisclosureSummary>{t("playground.china")}</DisclosureSummary>
        <div className="ui-disclosure-body engine-consent-body">
          {consentError ? <>
            <Text role="alert">{t("playground.consentError")}</Text>
            <Button onClick={() => setConsentRetry(n => n + 1)}>{t("engine.retry")}</Button>
          </> : consent?.notice !== VAST_CONSENT_NOTICE ? <Text>{t("playground.version")}</Text> : consent.accepted ? <>
            <Text>{t("playground.active")}</Text>
            {!models.some(item => item.id === DIRECT_MUSE) && <Text>{t("playground.noMuse")}</Text>}
            <Button disabled={locked} onClick={() => void setConsentAccepted(false)}>{t("playground.withdraw")}</Button>
          </> : <>
            <Text>{t("playground.notice")}</Text>
            <FieldLabel className="engine-consent-agree">
              <Input type="checkbox" checked={agreed} disabled={locked} onChange={event => setAgreed(event.target.checked)} />
              <span>{t("playground.agree")}</span>
            </FieldLabel>
            <Button variant="primary" loading={consentBusy} disabled={!agreed || locked} onClick={() => void setConsentAccepted(true)}>{t("playground.enable")}</Button>
          </>}
        </div>
      </Disclosure>}
    </div>
    {route && <div>
      {isWhisper ? <FieldLabel>{t("playground.audio")}
        <Input type="file" accept=".wav,audio/wav" aria-label={t("playground.audio")} disabled={locked} onChange={chooseAudio} />
      </FieldLabel> : <FieldLabel>{t("playground.prompt")}
        <Textarea rows={6} maxLength={8000} placeholder={t("playground.hint")} value={prompt} disabled={locked} onChange={event => { reset(); setPrompt(event.target.value); }} />
      </FieldLabel>}
      {isWhisper && <Text>{t("playground.wavHint")}</Text>}
      {isMuse && <Text>{t("playground.bytes", { count: promptBytes })}</Text>}
      {direct && <Text>{t("playground.free")}</Text>}
      {isWhisper && audio && <Text className="engine-audio-file">{audio.name}</Text>}
      {isWhisper && audioError && <Text role="alert">{t("playground.invalidWav")}</Text>}
      <footer>{!isWhisper && <span>{t("playground.max", { count: max })}</span>}
        <Button variant="primary" loading={busy} disabled={!inputReady || consentBusy} onClick={run}><Play size={14} />
          {pending ? t("playground.check") : quote ? t("playground.accept", { cost: (quote.maximumMicrounits / 1e6).toLocaleString(locale, { maximumFractionDigits: 6 }) }) : t(route === "managed" ? "playground.quote" : "playground.run")}
        </Button>
      </footer>
      {pending && !busy ? <Text role="status">{t("playground.pending")}</Text> : error && <Text role="alert">{t("playground.error")}</Text>}
      {output && <section aria-live="polite"><strong>{isWhisper ? t("playground.transcript") : t("playground.result")}</strong><pre>{output}</pre>
        {cost !== undefined && <Text>{t("playground.cost", { cost: cost.toLocaleString(locale, { maximumFractionDigits: 6 }) })}</Text>}</section>}
    </div>}
  </div>;
}
