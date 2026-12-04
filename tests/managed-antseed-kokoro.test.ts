import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { MANAGED_KOKORO_MODEL, KOKORO_MODEL } from "../src/contracts/speech.js";
import { ManagedAntseedGateway } from "../src/coordinator/managed-antseed-gateway.js";
import { ManagedTextRouter, managedTextBackend } from "../src/coordinator/managed-text-router.js";
import { antseedGatewayFixture, gatewayKey } from "./fixtures/managed-antseed-gateway.js";

const seller = "5bebb66821636713c01d59c74b59370f7c9ea1c9";
const contract = "token-bounded-v2";
const text = "Hola, soy Mico.";
const input = {
  model: MANAGED_KOKORO_MODEL, messages: [{ role: "user", content: text }],
  language: "es", voice: "ef_dora", speed: 1, max_tokens: 1, stream: false,
};

function fixture({ listed = true, supportsSpeech = true, allowed = [KOKORO_MODEL] } = {}) {
  const f = antseedGatewayFixture();
  f.contract(contract);
  const offer = {
    ...f.model.peers[0]!,
    peerId: seller, serviceId: KOKORO_MODEL, inputUsdPerMillion: 0.3, outputUsdPerMillion: 0,
    capabilities: {
      inputs: ["text"], outputs: ["text", "audio"], contextWindow: 512, maxOutputTokens: 1,
      supportedParameters: ["language", "voice", "speed"],
    },
  };
  if (listed) f.models.push({ id: KOKORO_MODEL, name: "Kokoro", type: "text", peers: [offer] });
  Object.assign(f.row, { model: KOKORO_MODEL, sellerPeerId: seller, outputTokens: 0, spent: "0.0000012" });
  f.omitGatewayTag();

  const wav = Buffer.alloc(48);
  wav.write("RIFF");
  wav.writeUInt32LE(40, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(24_000, 24);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(4, 40);
  const speech = {
    schema: "mycellios-speech/1", text, language: "es", voice: "ef_dora", speed: 1,
    audio: {
      format: "wav", sample_rate: 24_000, duration_seconds: 4 / 48_000,
      sha256: createHash("sha256").update(wav).digest("hex"), data: wav.toString("base64"),
    },
  };
  const transport: typeof fetch = async (url, init) => {
    const result = await f.transport(url, init);
    if (supportsSpeech && String(url).endsWith("/v1/models")) {
      const headers = new Headers(result.headers);
      headers.set("x-mycellios-speech-cost-contract", "kokoro-v1");
      return new Response(result.body, { status: result.status, headers });
    }
    if (!result.ok || !String(url).endsWith("/v1/chat/completions")) return result;
    return Response.json({
      id: "kokoro-fixture", choices: [{ finish_reason: "stop", message: { content: JSON.stringify(speech) } }],
      usage: { prompt_tokens: 4, completion_tokens: 0 },
    }, { headers: { "x-mycellios-cost-contract": contract, "x-mycellios-speech-cost-contract": "kokoro-v1", "x-antseed-peer-id": seller } });
  };
  const adapter = new ManagedAntseedGateway(gatewayKey, "http://127.0.0.1:8379", allowed, 100, transport, contract);
  const router = new ManagedTextRouter([managedTextBackend("antseed-gateway", adapter)]);
  return { f, offer, router, speech };
}

it("bounds and settles a Spanish voice clip using the pinned seller's attributed receipt", async () => {
  const { f, router } = fixture();
  await router.ensureFresh();
  expect(router.catalog()).toEqual([]);
  const quote = router.quote({ ...input, store: false });
  expect(quote.maximumMicrounits).toBeGreaterThan(0);
  expect(quote.maximumMicrounits).toBeLessThanOrEqual(4000);
  const result = await router.execute(quote, undefined, async () => {});
  expect(result).toMatchObject({ usd: "0.0000012", inputTokens: 4, outputTokens: 0 });
  expect(f.inference()).toHaveLength(1);
  const submitted = JSON.parse(String(f.inference()[0]?.[1]?.body));
  expect(submitted).not.toHaveProperty("store");
  expect(submitted).toMatchObject({
    model: seller + "@" + KOKORO_MODEL, language: "es", voice: "ef_dora",
    mycellios_cost_bounds: { version: 2, input: "0.3", output: "0" },
  });
});

it("uses the qualified fixed Kokoro route when automatic discovery omits it", async () => {
  const { f, router } = fixture({ listed: false });
  await router.ensureFresh();
  expect(router.catalog()).toEqual([]);
  const quote = router.quote(input);
  const result = await router.execute(quote, undefined, async () => {});
  expect(result).toMatchObject({ usd: "0.0000012", inputTokens: 4, outputTokens: 0 });
  expect(f.inference()).toHaveLength(1);
  expect(JSON.parse(String(f.inference()[0]?.[1]?.body))).toMatchObject({
    model: seller + "@" + KOKORO_MODEL, language: "es", voice: "ef_dora",
    mycellios_cost_bounds: { version: 2, input: "0.3", output: "0" },
  });
});

it.each([{ supportsSpeech: false }, { allowed: ["another-model"] }])("keeps the fixed route disabled without its gateway and allowlist gates: %j", async (options) => {
  const { f, router } = fixture({ listed: false, ...options });
  await router.ensureFresh();
  expect(() => router.quote(input)).toThrow("managed_model_unavailable");
  expect(f.inference()).toHaveLength(0);
});

it("rejects a changed price, mismatched voice and audio in another language", async () => {
  const { f, router, speech } = fixture();
  await router.ensureFresh();
  expect(() => router.quote({ ...input, voice: "af_heart" })).toThrow();
  expect(() => router.quote({ ...input, stream: true })).toThrow();
  speech.language = "en";
  await expect(router.execute(router.quote(input), undefined, async () => {})).rejects.toThrow("kokoro_response_options_mismatch");
  expect(f.inference()).toHaveLength(1);
  const other = fixture();
  other.offer.inputUsdPerMillion = 0.31;
  await other.router.ensureFresh();
  expect(() => other.router.quote(input)).toThrow("managed_model_unavailable");
  expect(other.f.inference()).toHaveLength(0);
});


it.each([false, true])("overlaps the scoped receipt read and WAV write and waits for both (ambiguous receipt: %s)", async (ambiguous) => {
  const { f, router } = fixture();
  await router.ensureFresh();
  if (ambiguous) f.duplicates();
  let persist!: () => void;
  const stored = new Promise<void>(resolve => { persist = resolve; });
  const finished = vi.fn();
  const execution = router.execute(router.quote(input), undefined, async (job) => {
    if ((job as { job?: { response?: unknown } }).job?.response) await stored;
  });
  void execution.then(finished, finished);
  await vi.waitFor(() => {
    expect(f.transport.mock.calls.filter(([url]) => {
      const query = new URL(String(url)).searchParams.get("q");
      return query?.startsWith("mycellios-") && !query.startsWith("mycellios-preflight-");
    })).toHaveLength(1);
  });
  expect(f.inference()).toHaveLength(1);
  expect(finished).not.toHaveBeenCalled();
  persist();
  if (ambiguous) await expect(execution).rejects.toThrow("antseed_receipts_ambiguous");
  else await expect(execution).resolves.toMatchObject({ usd: "0.0000012" });
  expect(f.inference()).toHaveLength(1);
});

it("waits for the priced receipt without retrying a paid Kokoro POST", async () => {
  const { f, router } = fixture();
  await router.ensureFresh();
  f.pending(true);
  const execution = router.execute(router.quote(input), undefined, async () => {});
  await vi.waitFor(() => {
    expect(f.transport.mock.calls.filter(([url]) => {
      const query = new URL(String(url)).searchParams.get("q");
      return query?.startsWith("mycellios-") && !query.startsWith("mycellios-preflight-");
    }).length).toBeGreaterThanOrEqual(2);
  });
  f.pending(false);
  await expect(execution).resolves.toMatchObject({ usd: "0.0000012" });
  expect(f.inference()).toHaveLength(1);
});
