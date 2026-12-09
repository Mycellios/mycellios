import { useEffect } from "react";

type CloseWatcherInstance = EventTarget & { destroy(): void };

/** A chat is one layer above the inbox, even when opened from a notification or direct link. */
export function useMobileChatBack(enabled: boolean, openInbox: () => void) {
  useEffect(() => {
    const Watcher = (window as Window & { CloseWatcher?: new () => CloseWatcherInstance }).CloseWatcher;
    if (!enabled || !Watcher) return;
    const watcher = new Watcher();
    watcher.addEventListener("close", openInbox, { once: true });
    return () => watcher.destroy();
  }, [enabled, openInbox]);
}

