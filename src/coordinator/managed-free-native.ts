import { randomUUID } from "node:crypto";
import { z } from "zod";
import { MANAGED_FREE_TEXT_MAX_REQUEST_BYTES } from "../contracts/managed-provider.js";
import type { CompletionResult } from "../contracts/types.js";
import type { EconomicLedger } from "../economy/economic-ledger.js";
import type { AvailableModel } from "../scheduler/scheduler.js";
import type { MeshDatabase } from "../storage/database.js";
import { parseChatRequest } from "./chat-admission.js";
import {
  FREE_PROBE_REQUEST,
  FREE_ROUTE_ID,
  freeProbePassed,
  freeRequestFits,
  freeRouteModel,
  freeTextLimits,
  FREE_RECOMMENDED_MIN_CONTEXT,
} from "./managed-free-offers.js";
import type { ManagedTextRequest, ManagedTextResult } from "./managed-openrouter.js";
import type { ManagedTextBackend } from "./managed-text-router.js";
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
        'Return only one JSON object. To use a function return {"call":"function_name","arguments":{...}}. ' +
        (required ? "A function call is required. " : 'Otherwise return {"reply":"your answer"}. ') +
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
    !freeRequestFits(bytes, max_tokens, model.context)
  )
    throw new Error("managed_request_too_large");
  return { chat, functions, required };
}

function completion(result: CompletionResult, plan: ReturnType<typeof prepare>): ManagedTextResult {
  if (!result.executionReceiptId || !["length", "stop"].includes(result.finishReason) || !result.text.trim())
    throw new Error("managed_response_invalid");
  let message: Record<string, unknown> = { role: "assistant", content: result.text };
  let reason: string = result.finishReason;
  if (plan.functions.length) {
    const reply = toolReply.parse(JSON.parse(result.text));
    if ("call" in reply) {
      if (reason !== "stop" || !plan.functions.some((fn) => fn.name === reply.call))
        throw new Error("managed_stream_tool_invalid");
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
      if (plan.required) throw new Error("managed_stream_tool_invalid");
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
  if (!(await host.service.hasCapacity(chat)) || client?.aborted)
    throw Object.assign(new Error("managed_model_unavailable"), { notSubmitted: true });
  const handle = await host.service.submit(chat);
  const cancel = () => {
    void host.service.cancel(handle.jobId).catch(() => {});
  };
  client?.addEventListener("abort", cancel, { once: true });
  if (client?.aborted) cancel();
  try {
    let route: "replica" | "pipeline" = "replica";
    for await (const event of handle.events) {
      if (event.type === "accepted") route = event.route.routeClass;
      if (event.type === "failed") break;
      if (event.type === "completed")
        return completion((await host.receipt(event, chat.model, route)).result, plan);
    }
    throw new Error("managed_upstream_unavailable");
  } finally {
    client?.removeEventListener("abort", cancel);
  }
}

async function eligible(host: NativeHost, model: AvailableModel): Promise<Candidate | null> {
  if (
    !model.contextLimit ||
    model.contextLimit < FREE_RECOMMENDED_MIN_CONTEXT ||
    model.id.startsWith("mycellios/managed/")
  )
    return null;
  const metadata = await nativeCreditMetadata(host.ledger, model);
  if (!metadata.creditEligible || metadata.pricing?.input !== "0" || metadata.pricing.output !== "0") return null;
  return { id: model.id, context: model.contextLimit, output: Math.min(4096, model.maxOutputTokens ?? 4096) };
}

export function nativeFreeBackend(
  database: MeshDatabase,
  configured = process.env.MYCELLIOS_FREE_NATIVE_MODELS,
): ManagedTextBackend | null {
  const ids = new Set(
    configured
      ?.split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
  if (!ids.size) return null;
  const probes = new Map<string, { passed: boolean; expires: number }>();
  let ready: Candidate[] = [];
  let pending: Promise<void> | undefined;
  let refreshAt = 0;
  async function refresh(host: NativeHost) {
    const models = (await host.models()).filter((m) => ids.has(m.id));
    const candidates = (await Promise.all(models.map((m) => eligible(host, m)))).filter((m) => m !== null);
    ready = candidates
      .filter((m) => {
        const probe = probes.get(m.id);
        return probe?.passed && probe.expires > Date.now();
      })
      .sort((a, b) => b.context - a.context);
    refreshAt = Date.now() + 5000;
    // Never await inference on the catalog path, including at startup.
    for (const model of candidates.filter((m) => (probes.get(m.id)?.expires ?? 0) <= Date.now()).slice(0, 2)) {
      const probe = { passed: false, expires: Date.now() + 30_000 };
      probes.set(model.id, probe);
      void Promise.resolve()
        .then(() =>
          execute(
            host,
            prepare(
              { ...FREE_PROBE_REQUEST, model: FREE_ROUTE_ID, messages: [...FREE_PROBE_REQUEST.messages] },
              model,
              true,
            ),
          ),
        )
        .then((result) => {
          if (freeProbePassed(result.response)) {
            probe.passed = true;
            probe.expires = Date.now() + 300_000;
            refreshAt = 0;
          }
        })
        .catch(() => {});
    }
  }
  function current() {
    return ready.find((m) => (probes.get(m.id)?.expires ?? 0) > Date.now() && probes.get(m.id)?.passed);
  }
  return {
    id: "free-native",
    async ensureFresh() {
      const host = hosts.get(database);
      if (!host || Date.now() < refreshAt) return;
      pending ??= refresh(host)
        .catch(() => {
          ready = [];
        })
        .finally(() => {
          pending = undefined;
        });
      await pending;
    },
    catalog() {
      const model = current();
      return model ? [{ ...freeRouteModel([model], 0)!, ...freeTextLimits(model.context, model.output) }] : [];
    },
    quote(request, account) {
      // Guest traffic must never enter the native job store.
      if (account?.startsWith("guest:")) throw new Error("managed_model_unavailable");
      const model = current(),
        host = hosts.get(database);
      if (!model || !host) throw new Error("managed_model_unavailable");
      const plan = prepare(request, model);
      return {
        maximumUsd: "0",
        maximumMicrounits: 0,
        expiresAt: Date.now() + 15_000,
        body: plan.chat,
        async run(_chunk, _submitted, _payload, client) {
          try {
            const live = (await host.models()).find((m) => m.id === model.id);
            const fresh = live && (await eligible(host, live));
            if (
              !fresh ||
              fresh.context < model.context ||
              fresh.output < model.output ||
              current()?.id !== model.id
            )
              throw Object.assign(new Error("managed_model_unavailable"), { notSubmitted: true });
            return await execute(host, plan, client);
          } catch (error) {
            if (!client?.aborted) probes.set(model.id, { passed: false, expires: Date.now() + 30_000 });
            throw error;
          }
        },
      };
    },
  };
}
