import { contextFor, profiles, type Model } from "../contracts/standalone-gguf.js";

interface Ticket {
  owner: string;
  model: Model;
  tokens: number;
  since: number;
  slot: number;
  scope: string | undefined;
  reuse: boolean;
  start(): void;
}

export class GgufAdmission {
  constructor(private readonly vision = false) {}
  private queue: Ticket[] = [];
  private active = new Set<Ticket>();
  private pending = new Map<string, number>();
  private count = 0;
  // Only metadata is kept here. llama-server checks the exact token prefix
  // in the assigned slot. Idle slots never reserve admission capacity.
  private warm = new Map<number, { scope: string; completed: number }>();

  async run<T>(owner: string, model: Model, signal: AbortSignal,
    measure: () => Promise<number>, execute: (slot: number, reuse: boolean) => Promise<T>,
    conversation?: string): Promise<T> {
    if (this.count >= 48 || (this.pending.get(owner) ?? 0) >= 2) throw new Error("busy");
    const scope = model === "muse" && conversation ? JSON.stringify([owner, conversation]) : undefined;
    this.count++;
    this.pending.set(owner, (this.pending.get(owner) ?? 0) + 1);
    let ticket: Ticket | undefined;
    try {
      signal.throwIfAborted();
      const tokens = await measure();
      if (!Number.isSafeInteger(tokens) || tokens <= 0 || tokens > contextFor(model, this.vision)) throw new Error("context");
      signal.throwIfAborted();
      const waiting = AbortSignal.any([signal, AbortSignal.timeout(1200000)]);
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(signal.aborted ? signal.reason : new Error("busy"));
        ticket = { owner, model, tokens, since: Date.now(), slot: -1, scope, reuse: false, start() {
          waiting.removeEventListener("abort", abort);
          resolve();
        } };
        waiting.addEventListener("abort", abort, { once: true });
        this.queue.push(ticket);
        this.dispatch();
      });
      signal.throwIfAborted();
      const result = await execute(ticket!.slot, ticket!.reuse);
      if (scope && !signal.aborted) {
        for (const [slot, entry] of this.warm) if (entry.scope === scope) this.warm.delete(slot);
        this.warm.set(ticket!.slot, { scope, completed: Date.now() });
      }
      return result;
    } finally {
      this.count--;
      const left = this.pending.get(owner)! - 1;
      if (left) this.pending.set(owner, left);
      else this.pending.delete(owner);
      if (ticket) {
        this.queue = this.queue.filter(t => t !== ticket);
        this.active.delete(ticket);
      }
      this.dispatch();
    }
  }

  private dispatch(): void {
    for (const model of ["muse", "qwen4-35b-a3b"] as const) {
      const context = contextFor(model, this.vision);
      const { slots } = profiles[model];
      const running = [...this.active.values()].filter(t => t.model === model);
      if (running.length >= slots) continue;
      const free = context - running.reduce((sum, t) => sum + t.tokens, 0);
      // Keep the two-ticket owner cap. Only a small Muse request may overlap
      // a large one. All tickets still consume the same slots and KV budget.
      const large = (t: Ticket) => t.tokens > 65536;
      const small = (t: Ticket) => t.tokens <= 16384;
      const eligible = this.queue.filter(t => t.model === model && [...this.active].every(other =>
        other.owner !== t.owner || (model === "muse" && other.model === model &&
          ((large(t) && small(other)) || (small(t) && large(other))))));
      if (!eligible.length) continue;
      const candidates = Date.now() - eligible[0]!.since >= 40000 ? eligible.slice(0, 1)
        : eligible.sort((a, b) => Number(large(a)) - Number(large(b)));
      const next = candidates.find(t => t.tokens <= free && !(large(t) && running.some(large)));
      if (!next) continue;
      this.queue.splice(this.queue.indexOf(next), 1);
      const idle = Array.from({ length: slots }, (_, i) => large(next) ? i : slots - 1 - i)
        .filter(slot => !running.some(t => t.slot === slot));
      next.slot = idle[0]!;
      if (model === "muse") {
        const cutoff = Date.now() - 10 * 60_000;
        for (const [slot, entry] of this.warm) if (entry.completed <= cutoff) this.warm.delete(slot);
        const hit = next.scope ? idle.find(slot => this.warm.get(slot)?.scope === next.scope) : undefined;
        next.reuse = hit !== undefined;
        next.slot = hit ?? idle.find(slot => !this.warm.has(slot)) ?? idle.reduce((a, b) =>
          this.warm.get(a)!.completed <= this.warm.get(b)!.completed ? a : b);
        // A cancelled or failed call cannot leave behind a reusable slot.
        this.warm.delete(next.slot);
      }
      this.active.add(next);
      next.start();
      return this.dispatch();
    }
  }
}
