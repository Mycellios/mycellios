import { randomUUID } from "node:crypto";
import { z } from "zod";
import { DECISION_MODEL } from "../contracts/decision.js";
import { EMBEDDING_MODEL } from "../contracts/embedding.js";
import { MANAGED_FREE_TEXT_MAX_REQUEST_BYTES } from "../contracts/managed-provider.js";
import { isSpeechModel } from "../contracts/speech.js";
import { isTranscriptionModel } from "../contracts/transcription.js";
import type { CompletionResult } from "../contracts/types.js";
import type { EconomicLedger } from "../economy/economic-ledger.js";
import type { AvailableModel } from "../scheduler/scheduler.js";
import type { MeshDatabase } from "../storage/database.js";
import { parseChatRequest } from "./chat-admission.js";
import {
  FREE_NATIVE_MIN_CONTEXT,
  FREE_PROBE_REQUEST,
  FREE_ROUTE_ID,
  freeNativeReserve,
  freeProbePassed,
  freeRequestFits,
  freeRouteModel,
  freeTextLimits,
} from "./managed-free-offers.js";
import type { ManagedTextRequest, ManagedTextResult } from "./managed-openrouter.js";
import type { ManagedTextBackend } from "./managed-text-router.js";
import { requiresOwnerScopedPlacement } from "./memory-embedding-owner-scope.js";
import type { JobStreamEvent, MeshService } from "./mesh-service.js";
import { nativeCreditMetadata } from "./model-credit-pricing.js";

type Completed = Extract<JobStreamEvent, { type: "completed" }>;
interface NativeHost {
  models(): Promise<AvailableModel[]>;
  ledger: EconomicLedger;
  service: Pick<MeshService, "submit" | "cancel" | "hasCapacity">;
  receipt(event: Completed, model: string, route: "replica" | "pipeline"): Promise<Completed>;
}
// The managed router is constructed before the scheduler. Never share capacity across coordinators.
const hosts = new WeakMap<MeshDatabase, NativeHost>();
export function bindFreeNative(database: MeshDatabase, host: NativeHost) {
  hosts.set(database, host);
}

const name = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const schema = z.strictObject({
  model: z.literal(FREE_ROUTE_ID),
  messages: z
    .array(
      z.strictObject({
        role: z.enum(["system", "developer", "assistant", "user", "tool"]),
        content: z.string().nullable(),
        name: z.string().optional(),
        tool_calls: z.array(z.unknown()).optional(),
        tool_call_id: z.string().optional(),
      }),
    )
    .min(1)
    .max(256),
  tools: z
    .array(
      z.object({
        type: z.literal("function"),
        function: z.object({
          name,
          description: z.string().optional(),
          parameters: z.record(z.string(), z.unknown()).optional(),
        }),
      }),
    )
    .max(128)
    .optional(),
  tool_choice: z
    .union([
      z.enum(["auto", "none", "required"]),
      z.strictObject({
        type: z.literal("function"),
        function: z.strictObject({ name }),
      }),
    ])
    .optional(),
  parallel_tool_calls: z.boolean().optional(),
  stream: z.boolean().optional(),
  store: z.literal(false).optional(),
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().positive().max(1).optional(),
  max_tokens: z.number().int().positive().optional(),
});
const toolReply = z.union([
  z.strictObject({ reply: z.string().min(1) }),
  z.strictObject({ call: name, arguments: z.record(z.string(), z.unknown()) }),
]);
type Candidate = { id: string; context: number; output: number };

/** A node announces its freed slot with the heartbeat that follows a job, so "busy" is often momentary. */
const CAPACITY_WAIT_MS = 10_000;
const CAPACITY_POLL_MS = 250;
const BUSY_PROBE_RETRY_MS = 5_000;
const PROBE_PASS_MS = 300_000;
/** Renewal starts this long before a pass expires, while the model stays listed. */
const PROBE_RENEW_AHEAD_MS = 60_000;
/** Hard limit for a late on-demand renewal: an expired pass counts no longer than this. */
const PROBE_GRACE_MS = 60_000;
const PROBE_FAIL_MS = 30_000;

class SlotBusy extends Error {
  readonly notSubmitted = true;
  readonly reason = "no_capacity";
  constructor() {
    super("managed_model_unavailable");
  }
}
const unavailable = () => Object.assign(new Error("managed_model_unavailable"), { notSubmitted: true });
const failed = (message: string, reason: string) => Object.assign(new Error(message), { reason });
/** A fixed code, never content: model replies and error messages stay out of the logs. */
function diagnostic(error: unknown) {
  const { reason, code } = (error ?? {}) as { reason?: unknown; code?: unknown };
  const value = reason ?? code;
  return typeof value === "string" && /^[a-z0-9_]{1,64}$/.test(value) ? value : "unexpected_error";
}

function pause(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** Repeats only attempts that found no free slot and therefore submitted nothing. */
async function whileBusy<T>(attempt: () => Promise<T>, client?: AbortSignal) {
  const until = Date.now() + CAPACITY_WAIT_MS;
  for (;;) {
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof SlotBusy) || Date.now() >= until) throw error;
      await pause(Math.min(CAPACITY_POLL_MS, until - Date.now()), client);
      if (client?.aborted) throw unavailable();
      if (Date.now() >= until) throw error;
    }
  }
}

// Native workers speak text. Only a complete, explicitly requested envelope can yield a call.
// The Agent still owns validation against the tool schema, permissions and execution.
function prepare(request: ManagedTextRequest, model: Candidate, probe = false) {
  const parsed = schema.safeParse(request);
  if (!parsed.success) throw new Error("managed_request_unsupported");
  const { messages, tools, tool_choice, max_tokens = 256, temperature, top_p } = parsed.data;
  const forced = typeof tool_choice === "object" ? tool_choice.function.name : undefined;
  const required = tool_choice === "required" || !!forced;
  const functions =
    tool_choice === "none"
      ? []
      : (tools ?? []).map((t) => t.function).filter((fn) => !forced || fn.name === forced);
  if (new Set(functions.map((fn) => fn.name)).size !== functions.length)
    throw new Error("managed_request_unsupported");
  if (required && !functions.length) throw new Error("managed_request_unsupported");
  const history = messages.map(({ role, content, tool_calls, tool_call_id }) => ({
    role,
    content: tool_calls || tool_call_id ? JSON.stringify({ content, tool_calls, tool_call_id }) : content,
  }));
  if (functions.length)
    history.unshift({
      role: "system",
      content:
        "Return only one JSON object. Never invent function results. " +
        (required
          ? "You must call a function. "
          : 'If the user asks to use a tool or needs live data, call the appropriate available function. ' +
            'Only when no call is needed, return {"reply":"your answer"}. ') +
        'To call a function, return {"call":"function_name","arguments":{...}} using the schema below. ' +
        "Available functions: " +
        JSON.stringify(functions),
    });
  const chat = parseChatRequest({
    model: model.id,
    messages: history,
    max_tokens,
    temperature,
    top_p,
    deadline_ms: probe ? 10_000 : 60_000,
    stream: false,
  });
  chat.privacy = { trust: "trusted-only", boundary: "trusted-edges" };
  const bytes = Buffer.byteLength(JSON.stringify(chat));
  if (
    max_tokens > model.output ||
    bytes > MANAGED_FREE_TEXT_MAX_REQUEST_BYTES ||
    !freeRequestFits(bytes, max_tokens, model.context, freeNativeReserve(model.context))
  )
    throw new Error("managed_request_too_large");
  return { chat, functions, required };
}

function completion(result: CompletionResult, plan: ReturnType<typeof prepare>): ManagedTextResult {
  if (!result.executionReceiptId) throw failed("managed_response_invalid", "receipt_missing");
  if (!["length", "stop"].includes(result.finishReason))
    throw failed("managed_response_invalid", "unfinished_reply");
  if (!result.text.trim()) throw failed("managed_response_invalid", "empty_reply");
  let message: Record<string, unknown> = { role: "assistant", content: result.text };
  let reason: string = result.finishReason;
  if (plan.functions.length) {
    let json: unknown;
    try {
      json = JSON.parse(result.text);
    } catch {
      throw failed("managed_response_invalid", reason === "length" ? "reply_truncated" : "reply_not_json");
    }
    const parsed = toolReply.safeParse(json);
    if (!parsed.success) throw failed("managed_response_invalid", "reply_not_envelope");
    const reply = parsed.data;
    if ("call" in reply) {
      if (reason !== "stop") throw failed("managed_stream_tool_invalid", "reply_truncated");
      if (!plan.functions.some((fn) => fn.name === reply.call))
        throw failed("managed_stream_tool_invalid", "unrequested_tool");
      reason = "tool_calls";
      message = {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            index: 0,
            id: "call_" + randomUUID(),
            type: "function",
            function: { name: reply.call, arguments: JSON.stringify(reply.arguments) },
          },
        ],
      };
    } else {
      if (plan.required) throw failed("managed_stream_tool_invalid", "no_tool_call");
      message.content = reply.reply;
    }
  }
  const { inputTokens, outputTokens } = result.metrics;
  return {
    receiptId: result.executionReceiptId,
    usd: "0",
    inputTokens,
    outputTokens,
    response: {
      id: result.jobId,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: FREE_ROUTE_ID,
      choices: [{ index: 0, message, finish_reason: reason }],
      usage: {
        prompt_tokens: inputTokens,
        completion_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens,
      },
    },
  };
}

async function execute(host: NativeHost, plan: ReturnType<typeof prepare>, client?: AbortSignal) {
  const { chat } = plan;
  const free = await host.service.hasCapacity(chat);
  if (client?.aborted) throw unavailable();
  if (!free) throw new SlotBusy();
  // The slot can be taken between the check and the submission; that refusal precedes any dispatch.
  const handle = await host.service.submit(chat).catch((error: unknown) => {
    throw (error as { code?: unknown } | null)?.code === "no_capacity" ? new SlotBusy() : error;
  });
  const cancel = () => {
    void host.service.cancel(handle.jobId).catch(() => {});
  };
  client?.addEventListener("abort", cancel, { once: true });
  if (client?.aborted) cancel();
  try {
    let route: "replica" | "pipeline" = "replica";
    let code: string | undefined;
    for await (const event of handle.events) {
      if (event.type === "accepted") route = event.route.routeClass;
      if (event.type === "failed") {
        code = event.code;
        break;
      }
      if (event.type === "completed")
        return completion((await host.receipt(event, chat.model, route)).result, plan);
    }
    throw failed("managed_upstream_unavailable", code ?? "no_result");
  } finally {
    client?.removeEventListener("abort", cancel);
  }
}

// Non-chat services never receive a probe, and private-memory replicas never serve strangers.
const isChatModel = (id: string) =>
  id !== DECISION_MODEL &&
  id !== EMBEDDING_MODEL &&
  !isSpeechModel(id) &&
  !isTranscriptionModel(id) &&
  !requiresOwnerScopedPlacement(id);

/** The candidate, or why connected capacity cannot serve Free (null when it never could). */
async function eligible(host: NativeHost, model: AvailableModel): Promise<Candidate | string | null> {
  if (model.id.startsWith("mycellios/managed/") || !isChatModel(model.id)) return null;
  if (!model.contextLimit || model.contextLimit < FREE_NATIVE_MIN_CONTEXT) return "context_too_small";
  const metadata = await nativeCreditMetadata(host.ledger, model);
  if (!metadata.creditEligible || metadata.pricing?.input !== "0" || metadata.pricing.output !== "0")
    return "price_not_zero";
  // At most a quarter of the window goes to the reply, so a small model keeps room for the conversation.
  const output = Math.min(4096, model.maxOutputTokens ?? 4096, Math.floor(model.contextLimit / 4));
  return { id: model.id, context: model.contextLimit, output };
}

/**
 * The only supplier of Mycellios Free: every compatible zero-priced model the network serves now.
 * The optional operator list narrows it; a configured but empty list admits nothing.
 */
export function nativeFreeBackend(
  database: MeshDatabase,
  configured = process.env.MYCELLIOS_FREE_NATIVE_MODELS,
  log: (line: string) => void = (line) => console.warn(line),
): ManagedTextBackend {
  const allowed =
    configured === undefined
      ? null
      : new Set(
          configured
            .split(",")
            .map((id) => id.trim())
            .filter(Boolean),
        );
  // Replacing or deleting an entry discards whatever its in-flight probe later reports.
  // expires is 0 until a probe passes.
  const probes = new Map<string, { expires: number; retryAt: number }>();
  const used = new Map<string, number>();
  let dispatches = 0;
  let ready: Candidate[] = [];
  let pending: Promise<void> | undefined;
  let refreshAt = 0;
  const qualified = (id: string) => {
    const probe = probes.get(id);
    return !!probe?.expires && probe.expires + PROBE_GRACE_MS > Date.now();
  };
  const current = () => ready.filter((m) => qualified(m.id));
  const report = (model: string, reason: string) =>
    log(`mycellios_free_native model=${model.replace(/[^a-zA-Z0-9_.:/-]/g, "_").slice(0, 256)} reason=${reason}`);
  const rest = (id: string, reason: string) => {
    probes.set(id, { expires: 0, retryAt: Date.now() + PROBE_FAIL_MS });
    report(id, reason);
  };
  const excluded = new Map<string, string>();
  // Exclusions are steady states: report each change once, not on every refresh.
  const exclude = (id: string, reason: string | null) => {
    if (reason === null) excluded.delete(id);
    else if (excluded.get(id) !== reason) {
      excluded.set(id, reason);
      report(id, reason);
    }
  };
  async function refresh(host: NativeHost) {
    const models = (await host.models()).filter((m) => !allowed || allowed.has(m.id));
    exclude("-", models.length ? null : "no_models_listed");
    const checked = await Promise.all(
      models.map(async (model) => {
        const result = await eligible(host, model);
        exclude(model.id, typeof result === "string" ? result : null);
        return typeof result === "object" ? result : null;
      }),
    );
    const candidates = checked.filter((m) => m !== null);
    // A model that left or stopped being eligible must qualify again when it returns.
    for (const id of probes.keys()) if (!candidates.some((m) => m.id === id)) probes.delete(id);
    ready = [...candidates].sort((a, b) => b.context - a.context);
    refreshAt = Date.now() + 5000;
    // Never await inference on the catalog path, including at startup.
    const retryAt = (id: string) => probes.get(id)?.retryAt ?? 0;
    const due = candidates
      .filter((m) => retryAt(m.id) <= Date.now())
      // Renewals first; then never-probed newcomers go before models that keep failing.
      .sort((a, b) => Number(qualified(b.id)) - Number(qualified(a.id)) || retryAt(a.id) - retryAt(b.id));
    for (const model of due.slice(0, 2)) {
      const probe = { expires: probes.get(model.id)?.expires ?? 0, retryAt: Date.now() + PROBE_FAIL_MS };
      probes.set(model.id, probe);
      const settled = () => probes.get(model.id) === probe;
      void Promise.resolve()
        .then(() => {
          const plan = prepare(
            {
              ...FREE_PROBE_REQUEST,
              model: FREE_ROUTE_ID,
              messages: [...FREE_PROBE_REQUEST.messages],
              // Sampling would make a small model pass or fail by chance.
              temperature: 0,
            },
            model,
            true,
          );
          // A busy probe goes through discovery again to recheck price and eligibility.
          return execute(host, plan);
        })
        .then((result) => {
          if (!settled()) return;
          if (freeProbePassed(result.response)) {
            probe.expires = Date.now() + PROBE_PASS_MS;
            probe.retryAt = probe.expires - PROBE_RENEW_AHEAD_MS;
            refreshAt = 0;
            return;
          }
          probe.expires = 0;
          const [choice] = result.response.choices as { message: { tool_calls?: unknown } }[];
          report(model.id, choice?.message.tool_calls ? "wrong_arguments" : "no_tool_call");
        })
        .catch((error: unknown) => {
          if (!settled()) return;
          // A busy node proved nothing about the model, so keep any pass and ask again soon.
          if (error instanceof SlotBusy) probe.retryAt = Date.now() + BUSY_PROBE_RETRY_MS;
          else probe.expires = 0;
          report(model.id, diagnostic(error));
        });
    }
  }
  return {
    id: "free-native",
    async ensureFresh() {
      const host = hosts.get(database);
      if (!host || Date.now() < refreshAt) return;
      pending ??= refresh(host)
        .catch((error: unknown) => {
          exclude("-", diagnostic(error));
          ready = [];
        })
        .finally(() => {
          pending = undefined;
        });
      await pending;
    },
    catalog() {
      const [model] = current();
      if (!model) return [];
      const limits = freeTextLimits(model.context, model.output, freeNativeReserve(model.context));
      return [{ ...freeRouteModel([model], 0)!, ...limits }];
    },
    quote(request, account) {
      // Guest traffic must never enter the native job store.
      if (account?.startsWith("guest:")) throw new Error("managed_model_unavailable");
      const host = hosts.get(database);
      let failure: unknown = new Error("managed_model_unavailable");
      const fitting = current().flatMap((model) => {
        try {
          return [{ model, plan: prepare(request, model) }];
        } catch (error) {
          failure = error;
          return [];
        }
      });
      if (!host || !fitting.length) throw failure;
      return {
        maximumUsd: "0",
        maximumMicrounits: 0,
        expiresAt: Date.now() + 15_000,
        // Independent of the node chosen at dispatch, so the signed quote stays valid as nodes change.
        body: { ...request, max_tokens: request.max_tokens ?? 256 },
        async run(_chunk, _submitted, _payload, client) {
          // Least recently used first, so work spreads over every qualified model.
          fitting.sort((a, b) => (used.get(a.model.id) ?? 0) - (used.get(b.model.id) ?? 0));
          const pass = async () => {
            let busy = false;
            let refused: unknown = unavailable();
            for (const { model, plan } of fitting) {
              if (!qualified(model.id)) continue;
              try {
                const live = (await host.models()).find((m) => m.id === model.id);
                const fresh = live && (await eligible(host, live));
                if (typeof fresh !== "object" || !fresh || fresh.context < model.context || fresh.output < model.output) {
                  // It dropped out rather than failed: no cooldown, but it must qualify again.
                  probes.delete(model.id);
                  refreshAt = 0;
                  report(model.id, "no_longer_eligible");
                  refused = unavailable();
                  continue;
                }
                used.set(model.id, ++dispatches);
                return await execute(host, plan, client);
              } catch (error) {
                if (error instanceof SlotBusy) {
                  busy = true;
                  continue;
                }
                if (!client?.aborted) rest(model.id, diagnostic(error));
                // Only work that provably never started may move to another node.
                if (client?.aborted || (error as { notSubmitted?: unknown }).notSubmitted !== true) throw error;
                refused = error;
              }
            }
            throw busy ? new SlotBusy() : refused;
          };
          return await whileBusy(pass, client);
        },
      };
    },
  };
}
