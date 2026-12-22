import { modelId } from "../contracts/standalone-gguf.js";

export const vastRoutes = modelId.options.map(model => ({ model, id: "mycellios/managed/vast/" + model }));
export const isVast = (id: string) => vastRoutes.some(route => route.id === id);

export const vastAdmissionMs = 20 * 60_000;

export function remainingAdmission(deadline: number) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("managed_vast_queue_busy");
  return remaining;
}

export async function waitForUsage(deadline: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const cancel = () => { clearTimeout(timer); reject(signal?.reason); };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    }, Math.min(1000, remainingAdmission(deadline)));
    timer.unref();
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

// Match the ordinary GGUF owner limit across both Vast models. Waiting requests
// hold neither a usage slot nor Credits. Only the gateway may submit a purchase.
export class VastQueue {
  private readonly owners = new Map<string, { active: number; waiting: Set<() => void> }>();
  private waiting = 0;

  async enter(owner: string, signal?: AbortSignal, deadline = Date.now() + vastAdmissionMs) {
    signal?.throwIfAborted();
    const lane = this.owners.get(owner) ?? { active: 0, waiting: new Set<() => void>() };
    this.owners.set(owner, lane);
    if (lane.active < 2) lane.active++;
    else {
      if (lane.waiting.size >= 12 || this.waiting >= 48) throw new Error("managed_vast_queue_busy");
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          lane.waiting.delete(start);
          this.waiting--;
        };
        const cancel = () => { cleanup(); reject(signal?.reason ?? new Error("managed_vast_queue_busy")); };
        const start = () => { cleanup(); resolve(); };
        const timer = setTimeout(cancel, remainingAdmission(deadline));
        timer.unref();
        lane.waiting.add(start);
        this.waiting++;
        signal?.addEventListener("abort", cancel, { once: true });
      });
    }
    return () => {
      // Transfer the occupied slot directly so a new arrival cannot jump ahead.
      const next = lane.waiting.values().next().value;
      if (next) next();
      else if (--lane.active === 0) this.owners.delete(owner);
    };
  }
}
