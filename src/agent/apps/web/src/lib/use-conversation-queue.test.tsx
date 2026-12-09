// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useConversationQueue } from "./use-conversation-queue";

const roots: Array<ReturnType<typeof createRoot>> = [];
beforeEach(() => {
  localStorage.clear();
  const held = new Map<string, Promise<unknown>>();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: async (name: string, option: unknown, callback?: (lock: unknown) => unknown) => {
        const work =
          typeof option === "function" ? (option as (lock: unknown) => unknown) : callback!;
        const prior = held.get(name);
        if (prior && (option as { ifAvailable?: boolean })?.ifAvailable) return work(null);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        held.set(name, gate);
        try {
          await prior;
          return await work({ name });
        } finally {
          if (held.get(name) === gate) held.delete(name);
          release();
        }
      },
    },
  });
});
afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.innerHTML = "";
});
function mount(options: Parameters<typeof useConversationQueue>[0]) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  let queue!: ReturnType<typeof useConversationQueue>;
  function Probe() {
    queue = useConversationQueue(options);
    return null;
  }
  return {
    root,
    get queue() {
      return queue;
    },
    async render() {
      await act(async () => root.render(<Probe />));
    },
  };
}
it("serializes two windows and refuses retry while a dispatch still owns the queue", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const send = vi.fn(() => pending),
    options = { scope: "same-owned-thread", canDispatch: async () => true, dispatch: send };
  const a = mount(options),
    b = mount(options);
  await a.render();
  await b.render();
  await act(async () => {
    await a.queue.enqueue({ text: "Only once", clientNonce: "same-nonce" });
  });
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1), { timeout: 4000 });
  await expect(b.queue.retry("same-nonce")).rejects.toThrow("still being sent");
  await act(async () => {
    finish();
  });
  await vi.waitFor(() => expect(a.queue.state.entries).toHaveLength(0));
  await new Promise((resolve) => setTimeout(resolve, 1300));
  expect(send).toHaveBeenCalledTimes(1);
});
it("pauses uncertain sends across restart and retries only on explicit action with the same nonce", async () => {
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error("response lost"))
    .mockResolvedValue(undefined);
  const options = { scope: "restart-thread", canDispatch: async () => true, dispatch: send };
  const first = mount(options);
  await first.render();
  await act(async () => {
    await first.queue.enqueue({ text: "Keep me", clientNonce: "fixed-nonce" });
  });
  await vi.waitFor(() => expect(first.queue.state.entries[0]?.status).toBe("uncertain"), {
    timeout: 4000,
  });
  await act(async () => first.root.unmount());
  roots.splice(roots.indexOf(first.root), 1);
  const restored = mount(options);
  await restored.render();
  expect(restored.queue.state.paused).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 1300));
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => {
    await restored.queue.retry("fixed-nonce");
  });
  await vi.waitFor(() => expect(restored.queue.state.entries).toHaveLength(0), { timeout: 4000 });
  expect(send.mock.calls.map(([input]) => input.clientNonce)).toEqual([
    "fixed-nonce",
    "fixed-nonce",
  ]);
});
