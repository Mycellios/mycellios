import { afterEach, expect, it, vi } from "vitest";

const { getSession } = vi.hoisted(() => ({
  getSession: vi.fn(async () => ({ data: { user: { id: "account" } } })),
}));

vi.mock("./auth", async importOriginal => ({
  ...await importOriginal<typeof import("./auth")>(),
  authClient: { getSession },
}));
vi.mock("./dictation-readiness", () => ({
  microphoneDeliversSignal: async () => true,
  transcriptionProblem: async () => null,
}));
import { Dictation } from "./dictation";

function microphone() {
  const stop = vi.fn();
  const emit = (data: object) => port.onmessage?.({ data });
  const port: { onmessage: ((event: { data: object }) => void) | null; close: () => void } =
    { onmessage: null, close: vi.fn() };
  class CaptureNode {
    port = port;
    connect = vi.fn();
    disconnect = vi.fn();
  }
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => key === "mycellios.general.v1"
      ? JSON.stringify({ networkTranscriptionAccount: "account", dictationLanguage: "es" }) : null,
  });
  vi.stubGlobal("navigator", {
    language: "es-ES",
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) },
  });
  vi.stubGlobal("AudioContext", class {
    sampleRate = 16000;
    audioWorklet = { addModule: async () => undefined };
    createMediaStreamSource() { return { connect: vi.fn() }; }
    async close() {}
  });
  vi.stubGlobal("AudioWorkletNode", CaptureNode);
  const voice = { type: "clip", clip: new Float32Array(1600).fill(0.1) };
  return { emit, voice, stop };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("transcribes during capture and sends one ordered turn after both clips", async () => {
  const { emit, voice, stop } = microphone();
  const send = vi.fn()
    .mockResolvedValueOnce(Response.json({ text: "Sí." }))
    .mockResolvedValueOnce(Response.json({ text: "Sí, son 1.240,50 euros." }));
  vi.stubGlobal("fetch", send);
  const onFinal = vi.fn();
  const dictation = new Dictation();
  await dictation.listen({ mode: "endpoint", botId: "mico", spaceId: "space", streamNetwork: true, onFinal });
  emit(voice);
  await vi.waitFor(() => expect(dictation.state.transcript).toBe("Sí."));
  expect(send).toHaveBeenCalledTimes(1);
  expect(onFinal).not.toHaveBeenCalled();
  const body = JSON.parse(send.mock.calls[0]![1].body);
  expect(body).toMatchObject({ mimeType: "audio/wav", language: "es", networkAccountId: "account", botId: "mico" });
  expect(Buffer.from(body.audioBase64, "base64").subarray(0, 4).toString()).toBe("RIFF");
  emit(voice);
  emit({ type: "end" });
  await vi.waitFor(() => expect(onFinal).toHaveBeenCalledExactlyOnceWith("Sí. Sí, son 1.240,50 euros."));
  expect(stop).toHaveBeenCalledOnce();
});

it("stops on a paid failure without sending a partial chat turn or retrying", async () => {
  const { emit, voice } = microphone();
  const send = vi.fn()
    .mockResolvedValueOnce(Response.json({ text: "Comprueba esto." }))
    .mockResolvedValueOnce(Response.json({ error: "Whisper unavailable." }, { status: 503 }));
  vi.stubGlobal("fetch", send);
  const onFinal = vi.fn();
  const dictation = new Dictation();
  await dictation.listen({ mode: "endpoint", botId: "mico", streamNetwork: true, onFinal });
  emit(voice);
  await vi.waitFor(() => expect(dictation.state.transcript).toBe("Comprueba esto."));
  emit(voice);
  emit(voice);
  emit({ type: "end" });
  await vi.waitFor(() => expect(dictation.state.error).toBe("Whisper unavailable."));
  expect(send).toHaveBeenCalledTimes(2);
  expect(onFinal).not.toHaveBeenCalled();
});

it("aborts the only active request and drops queued clips when the caller cancels", async () => {
  const { emit, voice, stop } = microphone();
  const send = vi.fn((_url, _init) => new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", send);
  const onFinal = vi.fn();
  const dictation = new Dictation();
  await dictation.listen({ mode: "endpoint", botId: "mico", streamNetwork: true, onFinal });
  emit(voice);
  emit(voice);
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  dictation.stop("cancel");
  expect(send.mock.calls[0]![1].signal.aborted).toBe(true);
  expect(stop).toHaveBeenCalledOnce();
  expect(onFinal).not.toHaveBeenCalled();
});


it.each([false, true])("reuses only a fresh check begun before the clip (%s expired)", async (expired) => {
  const { emit, voice } = microphone();
  const send = vi.fn().mockResolvedValueOnce(Response.json({ text: "Hola." }));
  vi.stubGlobal("fetch", send);
  let clock = 100;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  const call = new Dictation();
  await call.listen({ mode: "endpoint", botId: "mico", streamNetwork: true, onFinal: vi.fn() });
  expect(getSession).toHaveBeenCalledTimes(1);
  emit({ type: "preflight" });
  expect(getSession).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
  clock += expired ? 1100 : 400;
  emit(voice);
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(getSession).toHaveBeenCalledTimes(expired ? 3 : 2);
  call.stop();
});

