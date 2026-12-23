import { contextFor, digest, museCapacity, profiles, type Model } from "../contracts/standalone-gguf.js";

interface Ticket {
  owner: string;
  seller: boolean;
  model: Model;
  tokens: number;
  since: number;
  slot: number;
  scope: string | undefined;
  reuse: boolean;
  start(): void;
}

const shortLimit = museCapacity.shortTokens;
const small = (t: Ticket) => t.tokens <= shortLimit;
const large = (t: Ticket) => t.tokens > 65536;

function compatibleOwner(a: Ticket, b: Ticket): boolean {
  if (a.seller || b.seller || a.owner !== b.owner) return true;
  if (a.model !== "muse" || b.model !== "muse") return false;
  if (a.scope && b.scope) return a.scope !== b.scope;
  return (large(a) && small(b)) || (small(a) && large(b));
}

export class GgufAdmission {
  constructor(private readonly vision = false, private readonly concurrency: number = profiles.muse.slots) {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error("invalid_concurrency");
  }
  private queue: Ticket[] = [];
  private active = new Set<Ticket>();
  private pending = new Map<string, { count: number; ordinary: number }>();
  private count = 0;
  private sales = 0;
  private lastMuseOwner?: string;
  // Only metadata is kept here. llama-server checks the exact token prefix
  // in the assigned slot. Idle slots never reserve admission capacity.
  private warm = new Map<number, { scope: string; completed: number; tokens: number }>();

  async run<T>(owner: string, model: Model, signal: AbortSignal,
    measure: () => Promise<number>, execute: (slot: number, reuse: boolean) => Promise<T>,
    conversation?: string, seller = false): Promise<T> {
    const scope = !seller && model === "muse" && digest.safeParse(conversation).success ? JSON.stringify([owner, conversation]) : undefined;
    const lane = this.pending.get(owner) ?? { count: 0, ordinary: 0 };
    // Count preflight too. A mixed lane keeps the original two-request ceiling in either arrival order.
    const limit = scope && !lane.ordinary ? museCapacity.total : museCapacity.ordinary;
    if (this.count >= 48 || (seller ? model !== "muse" || this.sales >= profiles.muse.slots : lane.count >= limit))
      throw new Error("busy");
    this.count++;
    if (seller) this.sales++;
    else {
      lane.count++;
      if (!scope) lane.ordinary++;
      this.pending.set(owner, lane);
    }
    let ticket: Ticket | undefined;
    try {
      signal.throwIfAborted();
      const tokens = await measure();
      if (!Number.isSafeInteger(tokens) || tokens <= 0 || tokens > contextFor(model, this.vision)) throw new Error("context");
      signal.throwIfAborted();
      const waiting = AbortSignal.any([signal, AbortSignal.timeout(1200000)]);
      await new Promise<void>((resolve, reject) => {
        const wake = setTimeout(() => this.dispatch(), 40000);
        wake.unref();
        const abort = () => {
          clearTimeout(wake);
          reject(signal.aborted ? signal.reason : new Error("busy"));
        };
        ticket = { owner, seller, model, tokens, since: Date.now(), slot: -1, scope, reuse: false, start() {
          clearTimeout(wake);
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
        this.warm.set(ticket!.slot, { scope, completed: Date.now(), tokens });
      }
      return result;
    } finally {
      this.count--;
      if (seller) this.sales--;
      else {
        if (!scope) lane.ordinary--;
        if (--lane.count === 0) this.pending.delete(owner);
      }
      if (ticket) {
        this.queue = this.queue.filter(t => t !== ticket);
        this.active.delete(ticket);
      }
      this.dispatch();
    }
  }

  private dispatch(): void {
    for (const model of ["muse", "qwen4-35b-a3b"] as const) {
      while (this.startNext(model)) { /* Recompute slots and KV after each admission. */ }
    }
  }

  private startNext(model: Model): boolean {
    const context = contextFor(model, this.vision);
    // A dedicated host can offer fewer concurrent jobs than the backend's
    // physical slot count. Keep excess requests in the same bounded queue.
    const slots = Math.min(profiles[model].slots, this.concurrency);
    const running = [...this.active.values()].filter(t => t.model === model);
    if (running.length >= slots) return false;
    const free = context - running.reduce((sum, t) => sum + t.tokens, 0);
    // Verified sales share slots and KV with ordinary work, independently of its owner cap.
    const eligible = this.queue.filter(t => t.model === model && [...this.active].every(other => compatibleOwner(t, other)));
    if (!eligible.length) return false;
    const documents = running.filter(large);
    const scoped = running.filter(t => t.scope);
    const bulk = scoped.filter(t => !small(t));
    const blocked = (t: Ticket) =>
      (large(t) && documents.some(other => !t.scope || !other.scope)) ||
      (t.scope && (scoped.length >= museCapacity.total || (!small(t) && bulk.length >= museCapacity.bulk)));
    const fits = (t: Ticket) => t.tokens <= free && !blocked(t);
    const head = eligible[0]!;
    const age = Date.now() - head.since;
    let next: Ticket | undefined;
    if (model !== "muse") {
      next = head;
    } else if (age >= 40000) {
      // Drain for an aged job. Backfill only if the next freed slot and
      // the remaining KV can still accommodate it without waiting longer.
      // Reserve the last scoped place too. Count only guaranteed reclaimed KV.
      const blockers = large(head) && documents.some(t => !head.scope || !t.scope) ? documents
        : head.scope && !small(head) && bulk.length >= museCapacity.bulk ? bulk : running;
      const released = Math.min(...blockers.map(t => t.tokens));
      next = fits(head) ? head : eligible.find(t => small(t) && fits(t) &&
        (!head.scope || !t.scope || scoped.length + 1 < museCapacity.total) &&
        t.owner !== head.owner && t.tokens + head.tokens <= free + released);
    } else {
      // Leave one interactive slot and its KV budget while bulk work runs.
      // A single request can always use the full pool on an idle node.
      const reserve = running.length > 0 && !running.some(small);
      const rank = (t: Ticket) => Number(!t.seller) * 8 + Number(!small(t)) * 4 + Number(large(t)) * 2
        + Number(t.owner === this.lastMuseOwner);
      next = eligible.filter(t => fits(t) && (small(t) || !reserve ||
        (running.length < slots - 1 && free - t.tokens >= shortLimit)))
        .sort((a, b) => rank(a) - rank(b))[0];
    }
    if (!next) return false;
    this.queue.splice(this.queue.indexOf(next), 1);
    const interactive = small(next);
    const idle = Array.from({ length: slots }, (_, i) => interactive ? i : slots - 1 - i)
      .filter(slot => !running.some(t => t.slot === slot));
    next.slot = idle[0]!;
    if (model === "muse") {
      this.lastMuseOwner = next.owner;
      const cutoff = Date.now() - 10 * 60_000;
      for (const [slot, entry] of this.warm) if (entry.completed <= cutoff) this.warm.delete(slot);
      const hit = next.scope ? idle.find(slot => this.warm.get(slot)?.scope === next.scope) : undefined;
      next.reuse = hit !== undefined;
      // Give expensive prefixes a bounded eviction bonus. Never extend
      // the actual ten-minute reuse window or hold capacity for a cache.
      const retention = (slot: number) => {
        const entry = this.warm.get(slot)!;
        return entry.completed + Math.min(60000, entry.tokens);
      };
      next.slot = hit ?? idle.find(slot => !this.warm.has(slot)) ??
        idle.reduce((a, b) => retention(a) <= retention(b) ? a : b);
      // A cancelled or failed call cannot leave behind a reusable slot.
      this.warm.delete(next.slot);
    }
    this.active.add(next);
    next.start();
    return true;
  }
}
