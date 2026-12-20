import { profiles, type Model } from "../contracts/standalone-gguf.js";

interface Ticket {
  owner: string;
  model: Model;
  tokens: number;
  since: number;
  slot: number;
  start(): void;
}

export class GgufAdmission {
  private queue: Ticket[] = [];
  private active = new Set<Ticket>();
  private pending = new Map<string, number>();
  private count = 0;

  async run<T>(owner: string, model: Model, signal: AbortSignal,
    measure: () => Promise<number>, execute: (slot: number) => Promise<T>): Promise<T> {
    if (this.count >= 48 || (this.pending.get(owner) ?? 0) >= 2) throw new Error("busy");
    this.count++;
    this.pending.set(owner, (this.pending.get(owner) ?? 0) + 1);
    let ticket: Ticket | undefined;
    try {
      signal.throwIfAborted();
      const tokens = await measure();
      if (!Number.isSafeInteger(tokens) || tokens <= 0 || tokens > profiles[model].context) throw new Error("context");
      signal.throwIfAborted();
      const waiting = AbortSignal.any([signal, AbortSignal.timeout(1200000)]);
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(signal.aborted ? signal.reason : new Error("busy"));
        ticket = { owner, model, tokens, since: Date.now(), slot: -1, start() {
          waiting.removeEventListener("abort", abort);
          resolve();
        } };
        waiting.addEventListener("abort", abort, { once: true });
        this.queue.push(ticket);
        this.dispatch();
      });
      signal.throwIfAborted();
      return await execute(ticket!.slot);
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
      const { slots, context } = profiles[model];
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
      // Prefer slot zero for long Muse prefixes, but lend it when all other
      // slots are occupied. Short probes should not evict a warm long prefix.
      const order = Array.from({ length: slots }, (_, i) => large(next) ? i : slots - 1 - i);
      next.slot = order.find(slot => !running.some(t => t.slot === slot))!;
      this.active.add(next);
      next.start();
      return this.dispatch();
    }
  }
}
