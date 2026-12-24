// One lane per direct model and coordinator. Limit waiting audio in memory
// and leave room for other accounts even when a single caller floods a lane.
const directWaitMs = 20 * 60_000;
export class DirectFreeQueue {
  private active = false;
  private readonly waiting = new Set<{ owner: string; start(): void }>();

  async enter(owner: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.active) {
      if (this.waiting.size >= 12 || [...this.waiting].filter(w => w.owner === owner).length >= 4)
        throw new Error("managed_free_tier_exhausted");
      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + directWaitMs;
        const cleanup = () => {
          this.waiting.delete(waiter);
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
        };
        const cancel = () => {
          cleanup();
          reject(signal?.reason ?? new Error("managed_free_tier_exhausted"));
        };
        const waiter = { owner, start: () => {
          if (signal?.aborted || Date.now() >= deadline) return cancel();
          cleanup();
          this.active = true;
          resolve();
        }};
        const timer = setTimeout(cancel, directWaitMs);
        timer.unref();
        this.waiting.add(waiter);
        signal?.addEventListener("abort", cancel, { once: true });
      });
    } else this.active = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = false;
      for (const waiter of this.waiting) {
        waiter.start();
        if (this.active) break;
      }
    };
  }
}
