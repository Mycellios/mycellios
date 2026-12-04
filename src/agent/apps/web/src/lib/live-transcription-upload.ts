import { appPath } from "./app-path";
import { authClient } from "./auth";

/** Captures the same microphone as the call recorder. The original recorder
 * is kept for browsers and deployments without streaming request support. */
export function captureLiveTranscription(
  microphone: MediaStream,
  accountId: string,
  botId: string,
  language: string,
  spaceHeaders: HeadersInit,
) {
  const url = appPath("/api/voice/transcribe/pcm");
  let acceptsDuplex = false;
  const probe = new Request(new URL(url, location.href), {
    method: "POST", body: new ReadableStream(),
    get duplex() { acceptsDuplex = true; return "half"; },
  } as RequestInit);
  if (!acceptsDuplex || probe.headers.has("content-type")) return null;

  const abort = new AbortController();
  const context = new AudioContext({ sampleRate: 16_000 });
  if (context.sampleRate !== 16_000) {
    void context.close().catch(() => undefined);
    return null;
  }
  const source = context.createMediaStreamSource(microphone);
  const capture = context.createScriptProcessor(1024, 1, 1);
  const mute = context.createGain();
  mute.gain.value = 0;
  source.connect(capture).connect(mute).connect(context.destination);
  void context.resume().catch(() => abort.abort());

  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(streamController) { controller = streamController; },
    cancel() { abort.abort(); },
  });
  let bytes = 0;
  let done = false;
  let started = false;
  capture.onaudioprocess = event => {
    if (done || abort.signal.aborted) return;
    const samples = event.inputBuffer.getChannelData(0);
    const size = samples.length * 2;
    if (bytes + size > 960_000) { abort.abort(); return; }
    const frame = new Uint8Array(size);
    const view = new DataView(frame.buffer);
    samples.forEach((sample, index) => {
      const clamped = Math.max(-1, Math.min(1, sample));
      view.setInt16(index * 2, clamped < 0 ? clamped * 32768 : clamped * 32767, true);
    });
    controller.enqueue(frame);
    bytes += size;
  };
  const response = (async () => {
    const session = await authClient.getSession({ query: { disableCookieCache: true } });
    if (done || abort.signal.aborted || session.data?.user.id !== accountId) return null;
    const headers = new Headers(spaceHeaders);
    headers.set("content-type", "application/json");
    const check = await fetch(appPath("/api/voice/transcribe/check"), {
      method: "POST", credentials: "include", signal: abort.signal, headers,
      body: JSON.stringify({ networkAccountId: accountId, botId }),
    });
    const supported = check.ok && check.headers.get("x-mycellios-voice-pcm") === "1";
    void check.body?.cancel().catch(() => undefined);
    if (!supported || done || abort.signal.aborted) return null;
    headers.set("content-type", "application/octet-stream");
    headers.set("x-voice-account", accountId);
    headers.set("x-voice-mico", botId);
    headers.set("x-transcription-language", language);
    started = true;
    return fetch(url, { method: "POST", credentials: "include", headers,
      body, signal: abort.signal, duplex: "half" } as RequestInit);
  })().catch(error => {
    if (started) return { error };
    return null;
  });

  function stopCapture() {
    if (done) return;
    done = true;
    capture.onaudioprocess = null;
    capture.disconnect();
    void context.close().catch(() => undefined);
  }

  return {
    finish() {
      stopCapture();
      if (!started) { abort.abort(); return null; }
      if (!abort.signal.aborted) {
        const trailer = new Uint8Array([77, 73, 67, 79, 0, 0, 0, 0]);
        new DataView(trailer.buffer).setUint32(4, bytes, true);
        controller.enqueue(trailer);
        controller.close();
      }
      return response.then(value => {
        if (!value || "error" in value) throw value?.error ?? new Error("The audio upload failed.");
        return value;
      });
    },
    cancel() { abort.abort(); stopCapture(); },
  };
}
