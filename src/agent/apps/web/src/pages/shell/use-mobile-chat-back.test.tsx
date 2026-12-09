// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useMobileChatBack } from "./use-mobile-chat-back";

it("returns once to the inbox without changing the conversation URL or browser history", async () => {
  const watchers: FakeCloseWatcher[] = [];
  class FakeCloseWatcher extends EventTarget {
    destroy = vi.fn();
    constructor() {
      super();
      watchers.push(this);
    }
  }
  vi.stubGlobal("CloseWatcher", FakeCloseWatcher);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const initialURL = location.href;
  const initialHistoryLength = history.length;
  const opened = vi.fn();

  function Chat({ overlay }: { overlay: boolean }) {
    const [inbox, setInbox] = useState(false);
    useMobileChatBack(!inbox && !overlay, () => { setInbox(true); opened(); });
    return <span>{inbox ? "Inbox" : "Chat"}</span>;
  }

  try {
    await act(async () => root.render(<Chat overlay />));
    expect(watchers).toHaveLength(0);

    await act(async () => root.render(<Chat overlay={false} />));
    expect(host.textContent).toBe("Chat");
    expect(watchers).toHaveLength(1);

    await act(async () => watchers[0]!.dispatchEvent(new Event("close")));
    expect(host.textContent).toBe("Inbox");
    expect(watchers[0]!.destroy).toHaveBeenCalledOnce();
    watchers[0]!.dispatchEvent(new Event("close"));
    expect(opened).toHaveBeenCalledOnce();
    expect(location.href).toBe(initialURL);
    expect(history.length).toBe(initialHistoryLength);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

