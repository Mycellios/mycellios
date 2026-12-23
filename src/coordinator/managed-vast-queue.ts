import { modelId, museCapacity } from "../contracts/standalone-gguf.js";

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

export interface MuseAdmission { conversation: string; short: boolean }
interface Entry { owner: string; muse: MuseAdmission | undefined }
interface Waiter extends Entry { since: number; start(): void }

// Share the worker profile across paying accounts. Ordinary requests still
// share a two-place owner lane with Qwen, including mixed traffic.
export class VastQueue {
  private readonly active = new Set<Entry>();
  private readonly waiting = new Set<Waiter>();

  private fits(entry: Entry) {
    const { owner, muse } = entry;
    // Never overtake an earlier turn of this conversation. Let an aged
    // ordinary request drain an expanded owner lane even under steady arrivals.
    for (const prior of this.waiting) {
      if (prior === entry) break;
      if (prior.owner !== owner) continue;
      if (muse && prior.muse?.conversation === muse.conversation) return false;
      if (!prior.muse && Date.now() - prior.since >= 40000) return false;
    }
    let owned = 0, scoped = 0, bulk = 0;
    let ordinary = !muse;
    for (const item of this.active) {
      if (item.owner === owner) {
        owned++;
        if (!item.muse) ordinary = true;
        else if (item.muse.conversation === muse?.conversation) return false;
      }
      if (item.muse) {
        scoped++;
        if (!item.muse.short) bulk++;
      }
    }
    if (ordinary && owned >= museCapacity.ordinary) return false;
    return !muse || (scoped < museCapacity.total && (muse.short || bulk < museCapacity.bulk));
  }

  private dispatch() {
    for (const waiter of this.waiting) if (this.fits(waiter)) waiter.start();
  }

  async enter(owner: string, signal?: AbortSignal, deadline = Date.now() + vastAdmissionMs, muse?: MuseAdmission) {
    signal?.throwIfAborted();
    const entry = { owner, muse };
    if (this.fits(entry)) this.active.add(entry);
    else {
      if (this.waiting.size >= 48 || [...this.waiting].filter(t => t.owner === owner).length >= 12)
        throw new Error("managed_vast_queue_busy");
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          this.waiting.delete(waiter);
        };
        const cancel = () => {
          cleanup();
          reject(signal?.reason ?? new Error("managed_vast_queue_busy"));
          this.dispatch();
        };
        const waiter = { ...entry, since: Date.now(), start: () => { cleanup(); this.active.add(entry); resolve(); } };
        const timer = setTimeout(cancel, remainingAdmission(deadline));
        timer.unref();
        this.waiting.add(waiter);
        signal?.addEventListener("abort", cancel, { once: true });
      });
    }
    return () => {
      if (this.active.delete(entry)) this.dispatch();
    };
  }
}
