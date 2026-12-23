import { verify, type KeyObject } from "node:crypto";
import type { chat } from "../contracts/standalone-gguf.js";

const marker = "mycellios_muse_priority";
const format = /^(\d{13})\.([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([A-Za-z0-9_-]{86})$/;
const allowed = new Set(["model", "messages", "temperature", "max_tokens", "cache_prompt", "stream", "stream_options"]);

const extendedKeys = new Set([...allowed, "tools", "tool_choice"]);
const extendedMessage = new Set(["role", "content", "tool_calls", "tool_call_id"]);

// One dedicated seller key per deployment. Keep the replay window across WS reconnects.
export class MusePriority {
  private readonly seen = new Map<string, number>();

  constructor(private readonly key?: KeyObject) {
    if (key && (key.type !== "public" || key.asymmetricKeyType !== "ed25519")) throw Error("invalid_priority_key");
  }

  // false = ordinary, undefined = invalid. Consume metadata before tokenization or inference.
  consume(input: ReturnType<typeof chat.parse>, onVerified?: (signedAt: number, extended: boolean) => void): boolean | undefined {
    if (!input.messages.some(m => Object.hasOwn(m, marker))) return false;
    const first = input.messages[0]!;
    const value = first[marker];
    delete first[marker];
    const extended = typeof value === "string" && value.startsWith("v2.");
    if (!this.key || typeof value !== "string" || input.model !== "muse" || input.max_tokens > 2048 ||
        Object.keys(input).some(k => !(extended ? extendedKeys : allowed).has(k)) || input.stream !== true ||
        !input.stream_options || typeof input.stream_options !== "object" ||
        Object.keys(input.stream_options).length !== 1 || !("include_usage" in input.stream_options) ||
        input.stream_options.include_usage !== true || input.messages.length > (extended ? 128 : 32) ||
        (extended ? (input.tools !== undefined && (!input.tools.length || input.tools.length > 128 ||
          input.tools.some(tool => !tool || typeof tool !== "object" || !("type" in tool) || tool.type !== "function"))) ||
          input.messages.some(m => Object.keys(m).some(k => !extendedMessage.has(k)) ||
            (m.content == null && !(m.role === "assistant" && Array.isArray(m.tool_calls)))) :
        input.messages.some(m => !["user", "system", "assistant"].includes(m.role) || m.content == null ||
          Object.keys(m).some(k => k !== "role" && k !== "content")))) return;
    const match = format.exec(extended ? value.slice(3) : value);
    if (!match) return;
    const [, stamp, nonce, signature] = match;
    const now = Date.now();
    if (Math.abs(now - Number(stamp)) > 60000) return;
    for (const [id, expires] of this.seen) if (expires < now) this.seen.delete(id);
    if (this.seen.size >= 512 || this.seen.has(nonce!)) return;
    const data = JSON.stringify(extended ?
      ["muse-seller-v2", stamp, nonce, input.max_tokens, input.temperature ?? null, input.messages,
        input.tools ?? null, input.tool_choice ?? null] :
      ["muse-seller-v1", stamp, nonce, input.max_tokens, input.temperature ?? null,
      input.messages.map(m => [m.role, Array.isArray(m.content) ? m.content.map(p => p.type === "text" ?
        ["text", p.text] : ["image_url", p.image_url.url, p.image_url.detail ?? null]) : m.content])]);
    if (!verify(null, Buffer.from(data), this.key, Buffer.from(signature!, "base64url"))) return;
    this.seen.set(nonce!, Number(stamp) + 60000);
    onVerified?.(Number(stamp), extended);
    return true;
  }
}
