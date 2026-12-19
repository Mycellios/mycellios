import { profiles, type Model } from "../contracts/standalone-gguf.js";

interface Ticket {
  owner: string;
  model: Model;
  tokens: number;
  since: number;
  start(): void;
}

export class GgufAdmission {
  private queue: Ticket[] = [];
  private active = new Map<string, Ticket>();
  private pending = new Map<string, number>();
  private count = 0;

  async run<T>(owner: string, model: Model, signal: AbortSignal,
    measure: () => Promise<number>, execute: () => Promise<T>): Promise<T> {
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
        ticket = { owner, model, tokens, since: Date.now(), start() {
          waiting.removeEventListener("abort", abort);
          resolve();
        } };
        waiting.addEventListener("abort", abort, { once: true });
        this.queue.push(ticket);
        this.dispatch();
      });
      signal.throwIfAborted();
      return await execute();
    } finally {
      this.count--;
      const left = this.pending.get(owner)! - 1;
      if (left) this.pending.set(owner, left);
      else this.pending.delete(owner);
      if (ticket) {
        this.queue = this.queue.filter(t => t !== ticket);
        if (this.active.get(owner) === ticket) this.active.delete(owner);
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
      const eligible = this.queue.filter(t => t.model === model && !this.active.has(t.owner));
      if (!eligible.length) continue;
      const large = (t: Ticket) => t.tokens > 65536;
      const candidates = Date.now() - eligible[0]!.since >= 40000 ? eligible.slice(0, 1)
        : eligible.sort((a, b) => Number(large(a)) - Number(large(b)));
      const next = candidates.find(t => t.tokens <= free && !(large(t) && running.some(large)));
      if (!next) continue;
      this.queue.splice(this.queue.indexOf(next), 1);
      this.active.set(next.owner, next);
      next.start();
      return this.dispatch();
    }
  }
}
