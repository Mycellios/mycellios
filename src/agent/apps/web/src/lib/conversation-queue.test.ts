import { describe, expect, it } from "vitest";
import { ConversationQueue } from "./conversation-queue";
function fixture() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  return { values, storage, queue: new ConversationQueue("owned-thread", storage) };
}
describe("conversation outbox", () => {
  it("persists before accepting, scopes conversations and deduplicates retry nonces", () => {
    const { queue, storage } = fixture();
    const payload = { text: "First", clientNonce: "one", artifactIds: ["owned-version"] };
    queue.enqueue(payload);
    queue.enqueue(payload);
    expect(new ConversationQueue(queue.key, storage).read().entries).toHaveLength(1);
    expect(new ConversationQueue("other-thread", storage).read().entries).toEqual([]);
    expect(() => queue.enqueue({ ...payload, text: "Different" })).toThrow("different");
    const full = new ConversationQueue("full", {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    });
    expect(() => full.enqueue(payload)).toThrow("quota");
  });
  it("holds edits indefinitely, retains draft on restart, and refuses another editor", () => {
    const { queue, storage } = fixture();
    queue.enqueue({ text: "Original", clientNonce: "one" });
    queue.edit("one", queue.read().revision, "window-a", "begin");
    queue.edit("one", queue.read().revision, "window-a", "draft", "Changed");
    expect(new ConversationQueue(queue.key, storage).read().entries[0]).toMatchObject({
      status: "editing",
      draft: "Changed",
      payload: { text: "Original" },
    });
    expect(() => queue.edit("one", queue.read().revision, "window-b", "save")).toThrow(
      "another window",
    );
    queue.edit("one", queue.read().revision, "window-b", "takeover");
    expect(() => queue.edit("one", queue.read().revision, "window-a", "draft", "Stale")).toThrow(
      "another window",
    );
    queue.edit("one", queue.read().revision, "window-b", "save");
    expect(queue.read().entries[0]).toMatchObject({
      status: "pending",
      payload: { text: "Changed", clientNonce: "one" },
    });
  });
  it("rejects stale saves and reorders, cancels edits without losing payload, keeps pause", () => {
    const { queue } = fixture();
    queue.enqueue({ text: "One", clientNonce: "one" });
    const stale = queue.read().revision;
    queue.enqueue({ text: "Two", clientNonce: "two" });
    expect(() => queue.move("one", 1, stale)).toThrow("changed");
    queue.move("two", -1, queue.read().revision);
    expect(queue.read().entries.map((row) => row.id)).toEqual(["two", "one"]);
    queue.edit("two", queue.read().revision, "a", "begin");
    queue.edit("two", queue.read().revision, "a", "draft", "Edited");
    queue.edit("two", queue.read().revision, "a", "cancel");
    expect(queue.read().entries[0]!.payload.text).toBe("Two");
    queue.change(undefined, (state) => {
      state.paused = true;
      state.entries[0]!.status = "uncertain";
    });
    expect(() => queue.remove("two", queue.read().revision)).toThrow("Check whether");
    expect(() => queue.move("two", 1, queue.read().revision)).toThrow("Only waiting");
    expect(queue.read().paused).toBe(true);
  });
  it("retains corrupt saved content instead of resetting or sending it", () => {
    const { queue, values } = fixture();
    values.set(queue.key, '{"version":99,"entries":[]}');
    expect(() => queue.read()).toThrow();
    expect(values.get(queue.key)).toContain("99");
  });
});
