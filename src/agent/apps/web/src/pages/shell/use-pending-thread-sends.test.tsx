// @vitest-environment jsdom
import type { ProductEvent } from "@mycellios/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { usePendingThreadSends } from "./use-pending-thread-sends";

it("confirms delivery immediately when the exact durable user message arrives", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let pending: ReturnType<typeof usePendingThreadSends>;
  function Harness() {
    pending = usePendingThreadSends("account/space", null);
    return null;
  }

  try {
    act(() => root.render(<Harness />));
    const event = {
      type: "thread.message.created",
      threadId: "chat",
      payload: { role: "user", clientNonce: "submission" },
    } as ProductEvent;
    act(() => {
      const receipt = pending.begin({
        scope: "account/space", threadId: "chat", nonce: "submission", text: "Ready", attachments: [],
      });
      pending.observe({ ...event, threadId: "another-chat" });
      expect(receipt.confirmed).toBe(false);
      pending.observe(event);
      // A failed HTTP response can inspect the receipt before React commits.
      expect(receipt.confirmed).toBe(true);
    });
    expect(pending!.all).toEqual([]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
