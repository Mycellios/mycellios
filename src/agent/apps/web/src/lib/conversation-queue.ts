import {
  queuedPayload,
  conversationQueueState as stateSchema,
  type ConversationQueueState,
  type QueuePayload,
} from "@rakazo/contracts";
export type { ConversationQueueState, QueuePayload } from "@rakazo/contracts";
export const emptyConversationQueue = (): ConversationQueueState => ({
  version: 1,
  revision: 0,
  paused: false,
  entries: [],
});

/** Machine-local outbox. Writes must complete before the composer can clear its draft. */
export class ConversationQueue {
  constructor(
    readonly key: string,
    private readonly storage: Pick<Storage, "getItem" | "setItem">,
  ) {}
  read() {
    const raw = this.storage.getItem(this.key);
    if (raw === null) return emptyConversationQueue();
    // Corrupt/old state is never silently discarded or dispatched.
    return stateSchema.parse(JSON.parse(raw));
  }
  change(expected: number | undefined, update: (state: ConversationQueueState) => void) {
    const state = this.read();
    if (expected !== undefined && state.revision !== expected)
      throw new Error("The queue changed. Review it before trying again.");
    update(state);
    state.revision++;
    stateSchema.parse(state);
    const raw = JSON.stringify(state);
    if (raw.length > 1024 * 1024)
      throw new Error("The queue is full. Send or remove a message first.");
    this.storage.setItem(this.key, raw);
    return state;
  }
  enqueue(payload: QueuePayload) {
    const parsed = queuedPayload.parse(payload);
    return this.change(undefined, (state) => {
      const old = state.entries.find((row) => row.payload.clientNonce === parsed.clientNonce);
      if (old) {
        if (JSON.stringify(old.payload) !== JSON.stringify(parsed))
          throw new Error("This send already has a different queued message.");
        return;
      }
      if (state.entries.length >= 100) throw new Error("The queue is full.");
      state.entries.push({
        id: parsed.clientNonce,
        payload: parsed,
        status: "pending",
        createdAt: new Date().toISOString(),
      });
    });
  }
  edit(
    id: string,
    revision: number,
    editor: string,
    action: "begin" | "save" | "cancel" | "draft" | "takeover",
    text?: string,
  ) {
    return this.change(action === "draft" ? undefined : revision, (state) => {
      const row = state.entries.find((row) => row.id === id);
      if (!row || !["pending", "editing"].includes(row.status))
        throw new Error("This message can no longer be edited.");
      if (action === "takeover") {
        if (row.status !== "editing") throw new Error("This message is no longer being edited.");
        row.editor = editor;
        return;
      }
      if (row.status === "editing" && row.editor !== editor)
        throw new Error("This message is being edited in another window.");
      if (action === "begin") {
        row.status = "editing";
        row.editor = editor;
        row.draft ??= row.payload.text ?? "";
      } else {
        if (row.status !== "editing") throw new Error("Begin editing this message first.");
        if (action === "draft") {
          row.draft = text ?? "";
          return;
        }
        if (action === "save")
          row.payload = queuedPayload.parse({ ...row.payload, text: row.draft ?? "" });
        row.status = "pending";
        delete row.draft;
        delete row.editor;
      }
    });
  }
  remove(id: string, revision: number) {
    return this.change(revision, (state) => {
      const row = state.entries.find((row) => row.id === id);
      if (!row || row.status === "dispatching" || row.status === "uncertain")
        throw new Error("Check whether this message was sent before removing it.");
      state.entries = state.entries.filter((row) => row.id !== id);
    });
  }
  move(id: string, offset: number, revision: number) {
    return this.change(revision, (state) => {
      const index = state.entries.findIndex((row) => row.id === id),
        next = index + offset;
      if (index < 0 || next < 0 || next >= state.entries.length) return;
      if ([state.entries[index]!, state.entries[next]!].some((row) => row.status !== "pending"))
        throw new Error("Only waiting messages can move.");
      [state.entries[index], state.entries[next]] = [state.entries[next]!, state.entries[index]!];
    });
  }
}
