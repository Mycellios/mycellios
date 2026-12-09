import { useEffect, useMemo, useRef, useState } from "react";
import {
  ConversationQueue,
  emptyConversationQueue,
  type ConversationQueueState,
  type QueuePayload,
} from "./conversation-queue";

export function useConversationQueue(options: {
  scope: string | null;
  canDispatch(): Promise<boolean>;
  dispatch(payload: QueuePayload): Promise<void>;
}) {
  const store = useMemo(
    () =>
      options.scope
        ? new ConversationQueue(`mycellios:outbox:v1:${options.scope}`, localStorage)
        : null,
    [options.scope],
  );
  const [snapshot, setSnapshot] = useState<{ key?: string; value: ConversationQueueState }>(() => ({
    value: emptyConversationQueue(),
  }));
  const [issue, setIssue] = useState<{ key?: string; value: string }>({ value: "" });
  const state = snapshot.key === store?.key ? snapshot.value : emptyConversationQueue();
  const error = issue.key === store?.key ? issue.value : "";
  const setState = (value: ConversationQueueState) => setSnapshot({ key: store?.key, value });
  const setError = (value: string) => setIssue({ key: store?.key, value });
  const [editor] = useState(() => crypto.randomUUID());
  const latest = useRef(options);
  latest.current = options;
  const change = async (fn: (queue: ConversationQueue) => ConversationQueueState) => {
    if (!store) throw new Error("Open the owning conversation first.");
    if (!navigator.locks) throw new Error("This browser cannot safely manage a message queue.");
    return navigator.locks.request(store.key, async () => {
      const next = fn(store);
      setState(next);
      window.dispatchEvent(new Event(store.key));
      return next;
    });
  };
  useEffect(() => {
    let active = true,
      pumping = false;
    setState(emptyConversationQueue());
    setError("");
    if (!store) return;
    const refresh = () => {
      try {
        const next = store.read();
        if (active) setState(next);
      } catch {
        if (active) setError("The saved queue could not be read. It has been retained and paused.");
      }
    };
    const pump = async () => {
      if (pumping || !active || !navigator.locks) return;
      pumping = true;
      try {
        await navigator.locks.request(
          `${store.key}:dispatch`,
          { ifAvailable: true },
          async (lock) => {
            if (!lock || !active || latest.current.scope !== options.scope) return;
            const pending = store.read(),
              first = pending.entries[0];
            if (
              pending.paused ||
              !first ||
              first.status !== "pending" ||
              !(await latest.current.canDispatch()) ||
              !active
            )
              return;
            let claimed = false;
            await navigator.locks.request(store.key, async () => {
              const current = store.read();
              if (
                current.revision !== pending.revision ||
                current.paused ||
                current.entries[0]?.id !== first.id
              )
                return;
              store.change(current.revision, (state) => {
                state.entries[0]!.status = "dispatching";
              });
              claimed = true;
            });
            if (!claimed) return;
            refresh();
            try {
              if (!active || latest.current.scope !== options.scope)
                throw new Error("Conversation changed before dispatch.");
              await latest.current.dispatch(first.payload);
              await navigator.locks.request(store.key, async () => {
                store.change(undefined, (state) => {
                  state.entries = state.entries.filter((row) => row.id !== first.id);
                });
              });
            } catch (cause) {
              const busy = cause instanceof Error && cause.message === "MICO_QUEUE_BUSY";
              await navigator.locks.request(store.key, async () => {
                store.change(undefined, (state) => {
                  const row = state.entries.find((row) => row.id === first.id);
                  if (row) row.status = busy ? "pending" : "uncertain";
                  if (!busy) state.paused = true;
                });
              });
              if (active && !busy)
                setError(
                  "Sending was not confirmed. Check the conversation, then retry with the same message identifier.",
                );
            }
            refresh();
          },
        );
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Queue unavailable.");
      } finally {
        pumping = false;
      }
    };
    refresh();
    void pump();
    const timer = setInterval(() => {
      refresh();
      void pump();
    }, 1200);
    window.addEventListener(store.key, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener(store.key, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [store]);
  return {
    key: store?.key,
    state,
    error,
    enqueue: (payload: QueuePayload) => change((queue) => queue.enqueue(payload)),
    ownsEdit: (owner?: string) => owner === editor,
    edit: (id: string, action: "begin" | "save" | "cancel" | "draft" | "takeover", text?: string) =>
      change((queue) => queue.edit(id, state.revision, editor, action, text)),
    remove: (id: string) => change((queue) => queue.remove(id, state.revision)),
    move: (id: string, offset: number) => change((queue) => queue.move(id, offset, state.revision)),
    pause: () =>
      change((queue) =>
        queue.change(state.revision, (value) => {
          value.paused = !value.paused;
        }),
      ),
    pauseForStop: () =>
      change((queue) =>
        queue.change(undefined, (value) => {
          value.paused = true;
        }),
      ),
    retry: async (id: string) => {
      if (!store || !navigator.locks) throw new Error("Open the owning conversation first.");
      return navigator.locks.request(
        `${store.key}:dispatch`,
        { ifAvailable: true },
        async (lock) => {
          if (!lock) throw new Error("This message is still being sent. Wait for confirmation.");
          return change((queue) =>
            queue.change(state.revision, (value) => {
              const row = value.entries.find((item) => item.id === id);
              if (!row || !["uncertain", "dispatching"].includes(row.status))
                throw new Error("Refresh the queue first.");
              row.status = "pending";
              value.paused = false;
            }),
          );
        },
      );
    },
  };
}
