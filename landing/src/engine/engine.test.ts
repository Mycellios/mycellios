import { describe, expect, it } from "vitest";
import { ENGINE_PATHS } from "../../../src/contracts/engine-pages";
import { resolveLandingSurface } from "../routing";
import { INDEXABLE_SEO_PATHS, LANDING_SEO_PATHS, seoPageForPath } from "../seo";
import { ApiResponseError } from "../api-access";
import { acceptsQuote, buildPlaygroundRequest, definitiveExecutionFailure, DIRECT_MUSE, DIRECT_WHISPER, isDirectFree, missingReceipt, testRoute, utf8Bytes, validateWav } from "./Playground";

describe("Engine console", () => {
  it.each(ENGINE_PATHS)("keeps %s out of public discovery", path => {
    expect(resolveLandingSurface(path, "")).toBe("engine");
    expect(LANDING_SEO_PATHS).toContain(path);
    expect(INDEXABLE_SEO_PATHS).not.toContain(path);
    expect(seoPageForPath(path).robots).toContain("noindex");
    expect(seoPageForPath(path).canonicalPath).toBe(path);
  });
  it("unlocks missing receipts only on status checks and keeps transport failures pending", () => {
    const missing = new ApiResponseError("Missing receipt", 400, "managed_receipt_missing");
    expect(missingReceipt(true, missing)).toBe(true);
    expect(missingReceipt(false, missing)).toBe(false);
    expect(missingReceipt(true, new Error("Connection lost"))).toBe(false);
  });
  it("clears a definitive direct failure only on execution and preserves uncertain responses", () => {
    const unavailable = new ApiResponseError("Unavailable", 503, "managed_direct_unavailable");
    expect(definitiveExecutionFailure(false, unavailable)).toBe(true);
    expect(definitiveExecutionFailure(true, unavailable)).toBe(false);
    expect(definitiveExecutionFailure(false, new Error("Connection lost"))).toBe(false);
    expect(definitiveExecutionFailure(false, new ApiResponseError("Unavailable", 503, "managed_upstream_unavailable"))).toBe(false);
  });
  it("keeps public and operator routes separate", () => {
    expect(resolveLandingSurface("/network", "")).toBe("network");
    expect(resolveLandingSurface("/network", "?view=globe")).toBe("network");
    expect(resolveLandingSurface("/dashboard", "?view=nodes")).toBe("panel");
  });
  it("requires a quote for managed chat and excludes unavailable or incompatible models", () => {
    const managed = { id: "mycellios/managed/test", task: "chat" };
    expect(testRoute(managed)).toBe("managed");
    expect(testRoute({ ...managed, available: false })).toBeNull();
    const network = { id: "test", processing: "network" };
    expect(testRoute(network)).toBe("native");
    expect(testRoute({ ...network, experimental: true })).toBeNull();
    expect(testRoute({ ...network, id: "embedding" })).toBeNull();
    expect(testRoute({ ...network, task: "speech" })).toBeNull();
    expect(testRoute({ id: "unknown" })).toBeNull();
  });
  it("enables the exact free direct models even for transcription tasks", () => {
    expect(isDirectFree(DIRECT_WHISPER)).toBe(true);
    expect(isDirectFree(DIRECT_MUSE)).toBe(true);
    expect(isDirectFree("mycellios/managed/vast/muse")).toBe(false);
    expect(testRoute({ id: DIRECT_WHISPER, task: "transcription" })).toBe("managed");
    expect(testRoute({ id: DIRECT_MUSE, task: "transcription" })).toBe("managed");
    expect(testRoute({ id: DIRECT_WHISPER, available: false })).toBeNull();
    expect(testRoute({ id: DIRECT_MUSE, experimental: true })).toBeNull();
  });
  it("validates mono PCM16 WAV at 16 or 24 kHz up to 30 seconds and 1448192 bytes", () => {
    const wav = (samples: number, rate = 16000, channels = 1, bits = 16) => {
      const data = samples * channels * (bits / 8);
      const bytes = new Uint8Array(44 + data);
      const view = new DataView(bytes.buffer);
      bytes.set([82, 73, 70, 70], 0); view.setUint32(4, bytes.length - 8, true);
      bytes.set([87, 65, 86, 69, 102, 109, 116, 32], 8); view.setUint32(16, 16, true);
      view.setUint16(20, 1, true); view.setUint16(22, channels, true);
      view.setUint32(24, rate, true); view.setUint32(28, rate * channels * (bits / 8), true);
      view.setUint16(32, channels * (bits / 8), true); view.setUint16(34, bits, true);
      bytes.set([100, 97, 116, 97], 36); view.setUint32(40, data, true);
      return bytes;
    };
    const valid = validateWav(wav(480000, 16000));
    expect(valid).toBeTypeOf("string");
    expect(Buffer.from(valid!, "base64").length).toBe(44 + 960000);
    expect(validateWav(wav(1, 24000))).toBeTypeOf("string");
    expect(validateWav(wav(480001, 16000))).toBeNull();
    expect(validateWav(wav(1, 8000))).toBeNull();
    expect(validateWav(wav(1, 16000, 2))).toBeNull();
    expect(validateWav(wav(1, 16000, 1, 8))).toBeNull();
    expect(validateWav(wav(0))).toBeNull();
    const bad = wav(1); bad[0] = 88;
    expect(validateWav(bad)).toBeNull();
    expect(validateWav(wav(1).subarray(0, 45))).toBeNull();
  });
  it("rejects nonzero quotes for both direct models while preserving explicit paid quotes", () => {
    for (const id of [DIRECT_MUSE, DIRECT_WHISPER]) {
      expect(acceptsQuote(id, 0)).toBe(true);
      for (const price of [1, -1, 0.1, NaN]) expect(acceptsQuote(id, price)).toBe(false);
    }
    expect(acceptsQuote("mycellios/managed/vast/muse", 1)).toBe(true);
  });
  it("counts Muse prompts in UTF-8 bytes", () => {
    expect(utf8Bytes("é")).toBe(2);
    expect(utf8Bytes("é".repeat(500))).toBe(1000);
    expect(utf8Bytes("é".repeat(501))).toBe(1002);
  });
  it("builds one text request for Muse and one audio-only request for Whisper", () => {
    expect(buildPlaygroundRequest({ id: DIRECT_MUSE }, "  hello  ", undefined, 512))
      .toEqual({ model: DIRECT_MUSE, messages: [{ role: "user", content: "hello" }], max_tokens: 256 });
    expect(buildPlaygroundRequest({ id: DIRECT_MUSE }, "é".repeat(501), undefined, 256)).toBeNull();
    expect(buildPlaygroundRequest({ id: DIRECT_MUSE }, "  ", undefined, 256)).toBeNull();
    expect(buildPlaygroundRequest({ id: DIRECT_WHISPER }, "ignored", "QUJD", 256))
      .toEqual({ model: DIRECT_WHISPER, messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { format: "wav", data: "QUJD" } }] }] });
    expect(buildPlaygroundRequest({ id: DIRECT_WHISPER }, "", undefined, 256)).toBeNull();
    expect(buildPlaygroundRequest({ id: "test" }, "hello", undefined, 128))
      .toEqual({ model: "test", messages: [{ role: "user", content: "hello" }], max_tokens: 128 });
  });
});
