/** Bounded OpenAI-compatible SSE. A terminal marker alone is not a billing receipt. */
export async function readManagedTextStream(response: Response, signal: AbortSignal,
  parse: (text: string) => unknown, publicModel: string, onChunk?: (value: Record<string, unknown>) => void,
  legacyAntseedEnvelope = false) {
  if (!response.ok) { await response.body?.cancel(); throw new Error("managed_upstream_unavailable"); }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("managed_response_missing");
  const decoder = new TextDecoder(); let buffer = "", bytes = 0, terminal = false;
  let id: string | null = null, usage: unknown = null, created: unknown = undefined, finish: unknown = null;
  const muse = publicModel === "mycellios/managed/vast/muse";
  const completeArguments = new Set<number>();
  let content = "";
  let envelopeId: string | null = null;
  const tools = new Map<number, { id: string; type: "function"; function: { name: string; arguments: string } }>();
  function frame(text: string) {
    const data = text.split("\n").filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
    if (!data) return;
    if (data === "[DONE]") { terminal = true; return; }
    if (terminal) throw new Error("managed_stream_after_terminal");
    const value = parse(data) as Record<string, unknown>;
    if (!value || typeof value !== "object" || value.error) throw new Error("managed_stream_error");
    const choices = value.choices;
    const first = Array.isArray(choices) && choices.length === 1 ? choices[0] : null;
    const prelude = first?.delta;
    // AntSeed 0.1.196 wraps vendor chunks with its own empty role prelude and
    // final usage frame. Only that exact envelope may have a separate id.
    // Every content/tool/reasoning chunk must still share one vendor identity.
    if (legacyAntseedEnvelope && !id && !envelopeId && typeof value.id === "string" && first?.index === 0
      && first.finish_reason == null && !value.usage && prelude?.role === "assistant"
      && Object.keys(prelude).every(k => ["role", "content", "reasoning_content", "tool_calls"].includes(k))
      && [prelude.content, prelude.reasoning_content].every(v => v == null || v === "")
      && (prelude.tool_calls == null || (Array.isArray(prelude.tool_calls) && prelude.tool_calls.length === 0))) {
      envelopeId = value.id; return;
    }
    const envelopeUsage = legacyAntseedEnvelope && envelopeId === value.id && Boolean(value.usage)
      && Array.isArray(choices) && choices.length === 0 && finish !== null;
    if (typeof value.id === "string" && (!muse || value.id !== "")) {
      if (id && id !== value.id && !envelopeUsage) throw new Error("managed_stream_identity_changed");
      if (!envelopeUsage) id = value.id;
    }
    created ??= typeof value.created === "number" ? value.created : Math.floor(Date.now() / 1000);
    if (value.usage) usage = value.usage;
    if (!Array.isArray(value.choices)) throw new Error("managed_stream_choices_invalid");
    if (muse && value.choices.length > 1) throw new Error("managed_stream_choice_invalid");
    for (const item of value.choices) {
      const choice = item as Record<string, unknown>;
      if (muse && choice.index === undefined) choice.index = 0;
      if (choice.index !== 0 || !choice.delta || typeof choice.delta !== "object") throw new Error("managed_stream_choice_invalid");
      const delta = choice.delta as Record<string, unknown>;
      if (typeof delta.content === "string") content += delta.content;
      if (muse && delta.tool_calls != null && !Array.isArray(delta.tool_calls)) throw new Error("managed_stream_tool_invalid");
      if (Array.isArray(delta.tool_calls)) for (const raw of delta.tool_calls) {
        const call = raw as { index?: unknown; id?: unknown; function?: { name?: unknown; arguments?: unknown } };
        if (muse) {
          if (call.id === "" || call.id === null) delete call.id;
          if (call.id !== undefined && typeof call.id !== "string") throw new Error("managed_stream_tool_invalid");
          if (call.function?.arguments === null) delete call.function.arguments;
          if (call.index === undefined && !call.id && call.function?.name && tools.size)
            throw new Error("managed_stream_tool_invalid");
          const match = call.id ? [...tools].find(([, tool]) => tool.id === call.id)?.[0] : undefined;
          if (call.index === undefined) {
            if (match !== undefined) call.index = match;
            else if (delta.tool_calls.length === 1 && tools.size <= 1) call.index = tools.keys().next().value ?? 0;
          }
          if (match !== undefined && match !== call.index) throw new Error("managed_stream_tool_invalid");
        }
        if (!Number.isSafeInteger(call.index) || Number(call.index) < 0 || Number(call.index) >= 128) throw new Error("managed_stream_tool_invalid");
        const index = Number(call.index);
        const tool = tools.get(index) ?? { id: "", type: "function", function: { name: "", arguments: "" } };
        if (muse) {
          if (tool.id && call.id && tool.id !== call.id) throw new Error("managed_stream_tool_invalid");
          const fn = call.function;
          if (fn && fn.arguments !== undefined && typeof fn.arguments !== "string") {
            if (!fn.arguments || typeof fn.arguments !== "object" || Array.isArray(fn.arguments)
              || tool.function.arguments || completeArguments.has(index)) throw new Error("managed_stream_tool_invalid");
            fn.arguments = JSON.stringify(fn.arguments);
            completeArguments.add(index);
          } else if (fn?.arguments && completeArguments.has(index)) throw new Error("managed_stream_tool_invalid");
        }
        if (typeof call.id === "string") tool.id = call.id;
        if (typeof call.function?.name === "string") tool.function.name += call.function.name;
        if (typeof call.function?.arguments === "string") tool.function.arguments += call.function.arguments;
        tools.set(index, tool);
      }
      if (choice.finish_reason !== null && choice.finish_reason !== undefined) finish = choice.finish_reason;
    }
    // Never forward routing metadata or upstream USD costs to the public stream.
    onChunk?.({ id, object: "chat.completion.chunk", created, model: publicModel,
      choices: value.choices.map((raw: Record<string, unknown>) => ({ index: raw.index, delta: raw.delta, finish_reason: null })) });
  }
  try {
    while (true) {
      signal.throwIfAborted(); const item = await reader.read();
      if (item.done) { buffer += decoder.decode(); break; }
      bytes += item.value.length;
      if (bytes > 4_194_304) throw new Error("managed_response_too_large");
      buffer += decoder.decode(item.value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n");
      let boundary: number;
      while ((boundary = buffer.indexOf("\n\n")) >= 0) {
        frame(buffer.slice(0, boundary)); buffer = buffer.slice(boundary + 2);
      }
      // Muse has no receipt endpoint. Do not wait for socket closure after its final SSE frame.
      if (muse && terminal) break;
    }
    if (buffer.trim()) frame(buffer);
    if (!terminal || !id || !usage || !["stop", "length", "tool_calls", "function_call", "content_filter"].includes(String(finish)))
      throw new Error("managed_stream_incomplete");
    if ([...tools.values()].some(tool => !tool.id || !tool.function.name)) throw new Error("managed_stream_tool_incomplete");
    return { id, object: "chat.completion", created, model: publicModel, usage,
      choices: [{ index: 0, message: { role: "assistant", content: content || null,
        ...(tools.size ? { tool_calls: [...tools.entries()].sort(([a], [b]) => a - b).map(([, value]) => value) } : {}) }, finish_reason: finish }] };
  } finally {
    const cleanup = reader.cancel().catch(() => {});
    if (!muse || !terminal) await cleanup;
    reader.releaseLock();
  }
}
