import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { DIRECT_AUDIO_BYTES, DIRECT_MUSE, DIRECT_WHISPER, type ManagedModel } from "../contracts/managed-provider.js";
import { readManagedJson, type ManagedTextRequest } from "./managed-openrouter.js";
import type { ManagedTextBackend } from "./managed-text-router.js";

const endpoint = z.strictObject({
  url: z.string().max(2048).refine(value => {
    const url = URL.parse(value);
    return url?.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash
      && url.href === value && value.endsWith("/v1/chat/completions");
  }),
  token: z.string().regex(/^[A-Za-z0-9._~+/-]{16,512}={0,2}$/),
});
const config = z.strictObject({ muse: endpoint.optional(), museNative: z.boolean().optional(), whisper: endpoint.optional() })
  .refine(c => !!(c.muse || c.museNative || c.whisper) && !(c.muse && c.museNative) && (!c.muse || !c.whisper ||
    (c.muse.token !== c.whisper.token && c.muse.url !== c.whisper.url)));
const nativeMuse = "mycellios/managed/vast/muse";

const text = z.string().refine(s => s.isWellFormed());
const message = z.strictObject({
  role: z.enum(["system", "user", "assistant"]),
  content: z.union([text, z.array(z.strictObject({type: z.literal("text"), text})).min(1).max(64)
    .transform(parts => parts.map(p => p.text).join(""))]).refine(s => !!s),
});
const museInput = z.strictObject({
  model: z.literal(DIRECT_MUSE), store:z.literal(false).optional(), messages: z.array(message).min(1).max(8),
  max_tokens: z.int().positive().optional(), max_completion_tokens: z.int().positive().optional(),
  temperature: z.number().min(0).max(2).optional(), n: z.literal(1).optional(),
  stream: z.boolean().optional(), stream_options: z.strictObject({include_usage:z.boolean()}).optional(),
}).refine(v => !(v.max_tokens && v.max_completion_tokens) && (!v.stream_options || v.stream)
  && v.messages.at(-1)?.role === "user" && !v.messages.slice(1).some(m => m.role === "system")
  && v.messages.reduce((n,m) => n + Buffer.byteLength(m.content), 0) <= 1000);

function validWav(data: string) {
  const raw = Buffer.from(data, "base64");
  if (raw.length < 46 || raw.length > 1_448_192 || raw.toString("base64") !== data ||
      raw.toString("latin1",0,4) !== "RIFF" || raw.readUInt32LE(4) !== raw.length - 8 ||
      raw.toString("latin1",8,12) !== "WAVE") return false;
  let offset = 12, rate = 0, samples = 0;
  for (let i = 0; i < 64 && offset + 8 <= raw.length; i++) {
    const kind = raw.toString("latin1",offset,offset+4), size = raw.readUInt32LE(offset+4), start = offset+8;
    offset = start + size + (size & 1);
    if (offset > raw.length) return false;
    if (kind === "fmt ") {
      if (rate || !(size === 16 || (size === 18 && raw.readUInt16LE(start+16) === 0))) return false;
      rate = raw.readUInt32LE(start+4);
      if (![16000,24000].includes(rate) || raw.readUInt16LE(start) !== 1 || raw.readUInt16LE(start+2) !== 1
        || raw.readUInt32LE(start+8) !== rate*2 || raw.readUInt16LE(start+12) !== 2 || raw.readUInt16LE(start+14) !== 16) return false;
    } else if (kind === "data") {
      if (!rate || samples || !size || size % 2 || size > 60*rate || raw.length - size > 8192) return false;
      samples = size/2;
    }
  }
  return offset === raw.length && samples > 0;
}
const audio = z.strictObject({type:z.literal("input_audio"), input_audio:z.strictObject({
  format:z.literal("wav"), data:z.string().max(1_931_000).transform(s => s.replace(/^data:audio\/wav;base64,/, "")).refine(validWav),
})});
const whisperInput = z.strictObject({
  model:z.literal(DIRECT_WHISPER), store:z.literal(false).optional(), stream:z.literal(false).optional(), max_tokens:z.int().positive().optional(),
  messages:z.tuple([z.strictObject({role:z.literal("user"), content:z.tuple([audio])})]),
});

const nativeCompletion = z.object({
  id:z.string().min(1).max(200), object:z.literal("chat.completion"), created:z.int().nonnegative(),
  choices:z.tuple([z.object({index:z.literal(0), finish_reason:z.enum(["stop","length"]),
    message:z.strictObject({role:z.literal("assistant"), content:z.string()})})]),
});

function payload(request: ManagedTextRequest) {
  if (request.model === DIRECT_MUSE) {
    const v = museInput.safeParse(request).data;
    if (v) return { model:"muse-glimmer-1.5-free", messages:v.messages, stream:false,
      temperature:v.temperature, max_tokens:Math.min(256, v.max_tokens ?? v.max_completion_tokens ?? 128) };
  } else {
    const v = whisperInput.safeParse(request).data;
    if (v) return {model:"mycellios-whisper-base-free", messages:v.messages, stream:false, max_tokens:v.max_tokens};
  }
  throw new Error("managed_request_invalid");
}

const completion = z.object({
  id:z.string().regex(/^chatcmpl-[a-zA-Z0-9_-]{1,128}$/), object:z.literal("chat.completion"), model:z.string(),
  created:z.int().nonnegative().optional(),
  choices:z.tuple([z.object({index:z.literal(0), finish_reason:z.enum(["stop","length"]),
    message:z.object({role:z.literal("assistant"), content:z.string()})})]),
  usage:z.object({prompt_tokens:z.int().nonnegative(),completion_tokens:z.int().nonnegative(),total_tokens:z.int().nonnegative()}),
});

// One lane per direct model and coordinator. Limit waiting audio in memory
// and leave room for other accounts even when a single caller floods a lane.
const directWaitMs = 20 * 60_000;
export class DirectFreeQueue {
  private active = false;
  private readonly waiting = new Set<{ owner: string; start(): void }>();

  async enter(owner: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.active) {
      if (this.waiting.size >= 12 || [...this.waiting].filter(w => w.owner === owner).length >= 4)
        throw new Error("managed_free_tier_exhausted");
      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + directWaitMs;
        const cleanup = () => {
          this.waiting.delete(waiter);
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
        };
        const cancel = () => {
          cleanup();
          reject(signal?.reason ?? new Error("managed_free_tier_exhausted"));
        };
        const waiter = { owner, start: () => {
          if (signal?.aborted || Date.now() >= deadline) return cancel();
          cleanup();
          this.active = true;
          resolve();
        }};
        const timer = setTimeout(cancel, directWaitMs);
        timer.unref();
        this.waiting.add(waiter);
        signal?.addEventListener("abort", cancel, { once: true });
      });
    } else this.active = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = false;
      for (const waiter of this.waiting) {
        waiter.start();
        if (this.active) break;
      }
    };
  }
}

export function directFreeBackend(source: unknown, consent: {accepted(id:string):Promise<boolean>}, transport = fetch,
  native?: ManagedTextBackend): ManagedTextBackend {
  const settings = (() => {
    try {
      const parsed = config.parse(typeof source === "string" && isAbsolute(source) ? JSON.parse(readFileSync(source,"utf8")) : source);
      // Native Muse fails closed: it never downgrades to an external bridge.
      if (parsed.museNative && !native) throw new Error();
      return parsed;
    } catch { throw new Error("managed_direct_config_invalid"); }
  })();
  const common = { owned_by:"mycellios", processing:"external", supports_tools:false,
    pricing:{currency:"credits",serviceFeeBasisPoints:400,input:"0",output:"0",request:"0",unit:"token"} } as const;
  const models: ManagedModel[] = [];
  if (settings.muse) models.push({...common,id:DIRECT_MUSE,name:"Muse Glimmer 1.5 · Free",modality:"text",
    max_input_bytes:1000,max_output_tokens:256});
  if (settings.whisper) models.push({...common,id:DIRECT_WHISPER,name:"Whisper Base · Free",modality:"transcription",max_audio_seconds:30});
  const nativeReady = () => !!settings.museNative && !!native?.catalog().some(m => m.id === nativeMuse);
  return {
    id:"direct-free",
    async ensureFresh(request) {
      if (!settings.museNative || (request && request.model !== DIRECT_MUSE)) return;
      // An offline node only hides Muse; Whisper stays available.
      await native!.ensureFresh(request ? {...request, model:nativeMuse} : undefined).catch(() => {});
    },
    catalog:() => nativeReady() ? [{...common,id:DIRECT_MUSE,name:"Muse Glimmer 1.5 · Free",modality:"text",
      max_input_bytes:1000,max_output_tokens:256}, ...models] : models,
    quote(request, accountId) {
      const muse = request.model === DIRECT_MUSE;
      const local = muse && !!settings.museNative;
      const bridge = muse ? settings.muse : request.model === DIRECT_WHISPER ? settings.whisper : undefined;
      if ((!bridge && !local) || !accountId || /^(guest|demo):/.test(accountId)) throw new Error("managed_model_unavailable");
      const input = payload(request), body = JSON.stringify(input);
      const wav = input.messages[0]?.content;
      const audioData = Array.isArray(wav) ? wav[0].input_audio.data : undefined;
      if (Buffer.byteLength(body) > (muse ? 8192 : DIRECT_AUDIO_BYTES)) throw new Error("managed_request_invalid");
      // Private node transport only: the inner price is discarded and no managed purchase is created.
      const inner = local ? native!.quote({model:nativeMuse, messages:input.messages,
        ...(input.max_tokens === undefined ? {} : {max_tokens:input.max_tokens}),
        ...("temperature" in input && input.temperature !== undefined ? {temperature:input.temperature} : {})}, accountId) : undefined;
      return {
        maximumUsd:"0",maximumMicrounits:0,expiresAt:Date.now()+60_000,
        // Only the digest participates in the signed quote. Media stays in this closure.
        body:{...(input.max_tokens === undefined ? {} : {max_tokens:input.max_tokens}),
          digest:createHash("sha256").update(body).digest("hex")},
        async authorize() {
          if (muse && !await consent.accepted(accountId)) throw new Error("managed_vast_consent_required");
        },
        async run(_chunk,_submitted,_payload,client) {
          if (inner) {
            try {
              // Chunks are withheld until the whole answer is validated.
              const result = await inner.run(undefined,undefined,undefined,client);
              const value = nativeCompletion.parse(result.response);
              const i = result.inputTokens, o = result.outputTokens;
              if (!value.choices[0].message.content.trim() || !i || !o || o > (input.max_tokens ?? 256))
                throw new Error("managed_response_invalid");
              return {response:{...value,usage:{prompt_tokens:i,completion_tokens:o,total_tokens:i+o}},
                receiptId:result.receiptId,usd:"0",inputTokens:i,outputTokens:o};
            } catch (error) {
              // Preserve definitive refusals, including upstream capacity errors.
              if (error instanceof Error && "notSubmitted" in error && error.notSubmitted === true) throw error;
              throw new Error("managed_direct_unavailable");
            }
          }
          const timeout = AbortSignal.timeout(muse ? 240_000 : 25_000);
          const signal = client ? AbortSignal.any([client,timeout]) : timeout;
          try {
            const response = await transport(bridge!.url,{method:"POST",redirect:"error",signal,body,
              headers:{"content-type":"application/json",authorization:"Bearer "+bridge!.token}});
            if (response.status === 429) {
              await response.body?.cancel();
              throw new Error("managed_free_tier_exhausted");
            }
            const value = completion.parse(await readManagedJson(response, 256*1024, signal));
            const {prompt_tokens:i,completion_tokens:o,total_tokens:t} = value.usage;
            const content = value.choices[0].message.content;
            if (value.model !== input.model || t !== i+o || (muse
              ? !i || !o || o > (input.max_tokens ?? 256)
              : t !== 0 || !content.trim() || content.length > 16384 || !audioData || content.includes(audioData)))
              throw new Error("managed_response_invalid");
            return {response:value,receiptId:value.id,usd:"0",inputTokens:i,outputTokens:o};
          } catch (error) {
            if (error instanceof Error && error.message === "managed_free_tier_exhausted") throw error;
            throw new Error("managed_direct_unavailable");
          }
        },
      };
    },
  };
}
