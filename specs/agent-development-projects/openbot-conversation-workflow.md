# Conversation workflow comparison

Reference: nightly-labs/openbot at `92a9ac56b3ab9189827a097baf54de1e539dc310`.
This is a behavior comparison and independent implementation, not a source transplant.
The older ashhar OpenBOT project records remain a separate, attributed compatibility layer.

## Existing system

Mycellios already had existing-Mico task tabs, isolated Git worktrees, ordinary Mico
models/approvals, native project services and a sandboxed lateral browser with element
comments. Conversation forks, editable waiting messages and a page-tool path to the
user's actual lateral WebContentsView were missing.

## Reference and decisions

| Area | Openbot behavior inspected | Mycellios integration |
| --- | --- | --- |
| Branches | `agent-threads/agent-thread-store.ts` copies a finished turn atomically, maps message/reply ids, retains provenance, never copies usage/provider sessions; `agent/thread-lifecycle.ts` supplies inherited history. | Owned `development/branch` locks the source thread, copies decrypted text/attachment blocks with fresh ids and reply mappings, records provenance, rejects active/incomplete turns and starts no run. Immutable artifact versions remain owned by the same account/Mico; there is no ownership transfer. |
| Files | Branching a conversation does not rewind files. | A branch from a task snapshots its current files into a separate worktree, retaining dirty edits and conflict checks. Its reviewed patch applies back to the source task, explicitly indicated in Local workspace. Main-chat branches use the project's current files. |
| Queue | `agent/queue-controls.ts`, `mailbox-store.ts`, `ipc-queue.ts`: durable FIFO, pause, versioned editable holds, idempotent completion/cancellation; no timeout silently sends edited text. | A bounded machine-local outbox persists text, artifact ids, reply/mention metadata and fixed nonces before clearing the composer. Web Locks serialize windows. Edit ownership/takeover, version checks, reordering, removal and pause stay outside the transcript. Dispatch requires fresh idle status and transactional API `queueOnlyWhenIdle`; tasks require native workspace admission. Unknown outcomes pause until explicit retry with the same nonce. Stop pauses pending messages. |
| Browser | `browser-host.ts` owns tabs, access/focus/deadlines; `browser-tool-actions.ts` delegates fixed operations. Snapshot refs and origin/field checks prevent misdirected input. | Existing Mico browser tools and authenticated host transport operate on the actual visible lateral page for the same account, Space, Mico and task. Fixed code runs in a private isolated world; refs invalidate on page/scope changes. Pages get no app/OS bridge. Password fields require protected origin/type metadata. Unsupported batches stop before mutation; unknown outcomes never fall back to another browser. |

The outbox deliberately stays on this device and dispatches only while its conversation
is open. It is not Openbot's server-wide mailbox and does not promise delivery while
the app is closed. Remote browser profiles, iframe automation, arbitrary browser scripts
and shared-page file uploads are outside this change.

## Simpler messages

Every Mico run receives brief, outcome-first defaults while respecting requests for
detail and reporting failures/deployment status honestly. Long completed bot text
defaults to accessible details disclosure. Full history, copy/reply content and model
context stay intact; live output and actionable cards stay visible. Branch actions use
the existing message menu, rather than adding a button beneath every reply.

## Verification and rollout

Use isolated PostgreSQL for ownership, encryption, idempotence and busy-send rollback;
test real worktree inheritance and independent changes locally. Qualify multi-window
outbox/uncertain sends and the actual Electron Shell/browser/service flow. Deploy the
additive migration, API admission/capability, worker browser adapter and client together
for shared-account use. An older API is refused before branching or queue dispatch.
This document does not authorize deployment.

Pinned source references:

- https://github.com/nightly-labs/openbot/blob/92a9ac56b3ab9189827a097baf54de1e539dc310/src/backend/agent-threads/agent-thread-store.ts
- https://github.com/nightly-labs/openbot/blob/92a9ac56b3ab9189827a097baf54de1e539dc310/src/backend/agent/queue-controls.ts
- https://github.com/nightly-labs/openbot/blob/92a9ac56b3ab9189827a097baf54de1e539dc310/src/backend/mailbox-store.ts
- https://github.com/nightly-labs/openbot/blob/92a9ac56b3ab9189827a097baf54de1e539dc310/src/backend/browser-host.ts
- https://github.com/nightly-labs/openbot/blob/92a9ac56b3ab9189827a097baf54de1e539dc310/src/backend/browser-tool-actions.ts
