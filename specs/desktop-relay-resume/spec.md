# Desktop relay resume

Status: built and tested locally (roadmap track 2, items 1 and 2; speed layer L6). Not deployed.

## Problem

Long This PC turns fail with
`Desktop execution interrupted ... [desktop:desktop_disconnected:run:native_stream:<op>]` after
100–180 s, and deploys lose relay operations and show poll `502`s on the PC.

Causes found in the code:

- **Presence lapses while the PC is alive.** The broker fails every operation of a binding that
  nobody refreshed for 90 s (`LEASE_MS`). Only an accepted poll or result refreshed it. A slow
  API answers a PC's next poll with `Desktop poll is already pending` (its previous one is still
  held server-side), which refreshed nothing, while the agent channel's keepalives kept the PC
  convinced it was connected. A quiet run (a long tool, a model call) then failed at 90 s plus
  the 5 s sweep.
- **Either side gives up on the first long cut.** The PC aborts all its work after 85 s without
  contact (`RELAY_STALL_MS`); the broker fails the run at its 90 s lease; a worker whose stream
  breaks reports `native_transport_interrupted` at once.
- **The relay is in memory.** An API restart (`broker.close()`) fails every open run with
  `relay_restarted`; the worker's stream to the old process ends; the new process knows nothing.

## What is durable and what is in memory

| State | Where | Survives an API restart |
|---|---|---|
| Execution preference (`desktop_execution`) | PostgreSQL | yes |
| Chosen PC per Mico (`desktop_bot_devices`, hashed device key) | PostgreSQL | yes |
| Checkpoints, transcript, leases, billing | worker / PostgreSQL | yes |
| Native run receipts and segment fences on the PC | Desktop profile | yes |
| Accounts, bindings, operations, channels, handoff state | broker memory | no |
| Segment fence of a dispatched run (`runs`) | broker memory | no (re-seeded on resume, below) |
| Bytes the broker accepted but the worker had not read | broker memory | no (the PC resends them, below) |

No new table: everything a new relay needs to continue a run is still held by the two ends that
survive a restart. The worker knows the operation id, the session, the segment and the last
frame it read. The PC still runs the local agent loop and keeps its recently acknowledged frames.
The new relay only rechecks ownership and joins them again. This keeps the change free of
migrations and of DDL at API startup.

## Design

### Negotiation (mixed versions keep today's behaviour)

- The API answers `account` and `poll` with `agentResume: 1` and `boot` (this relay process).
- A Desktop that sees it sends `agentResume: 1` in later account registrations (strictly parsed,
  so it is sent only after the offer; a refusal below 500 withdraws it, a restart does not).
- A worker configured with `resume` sends `resumable: 1` on `agentRun`. The relay keeps it only
  when the PC offered `agentResume`, forwards it to that PC and answers with
  `x-mycellios-desktop-resume: 1`; otherwise it strips the field. Older APIs and hosts drop it
  (zod strips unknown keys), so no header and no resume.
- The worker reattaches with a separate `resume` dispatch field, which an older API refuses
  (strict envelope), so a resume can never be read as a new start.

A run is resumable only with all three new: worker, API and Desktop. Anything else behaves as
before.

### Numbered answer

A resumable run's answer to the worker carries one line per accepted PC frame,
`{"seq":N,"data":"<base64 of the PC's bytes>"}`, plus the relay's own `{error,...}` line or
`{"detached":1}` when a relay hands the run on. The worker applies frames strictly in order,
skips a frame it already read and refuses a gap (`invalid_frame`). A line split across PC frames
is joined as before; only whole numbered lines count as read.

### 1. The PC goes quiet

- Any authenticated request of that PC session refreshes its bindings: an accepted result, a poll,
  an account registration, and a poll refused as already pending. This removes the false lapse.
- Past the 90 s lease, a binding that carries an open resumable run is kept for the grace
  (default 120 s): the run and its own messages wait; other work on the binding fails as before;
  the PC is reported unavailable to new work (`available` false). Within the grace the PC comes
  back, its polls refresh the binding and it continues sending results from the frame after its
  last acknowledged one. After the grace the run fails with `desktop_disconnected`, as before.
- The PC keeps a resumable run (and its local loop) for `RELAY_STALL_MS + 120 s` instead of
  85 s, and retries its result frames as long. Other work stops at 85 s, as before.

### 2. The worker's stream breaks

- On the same relay, a resumable run's answer stream that closes or whose request aborts only
  detaches the run. The PC's frames then get `503` (held at the PC) instead of being accepted
  into a stream nobody reads.
- The worker reattaches within its grace with `resume { operationId, sessionId, runId, botId,
  segmentId, fromSeq }` (backoff 250 ms doubling to 2 s). The relay checks ownership again,
  sets the run back to `fromSeq - 1` and opens a new answer. A run nobody reattaches fails after
  the grace with `response_disconnected`.
- A deliberate stop (the person stops the turn, or the worker run fails) sends `resume { cancel:
  true }`, which ends the run on the relay at once, as a dropped stream did before.

### 3. The API restarts (deploy)

- `close()` writes `{"detached":1}` to resumable delivered runs instead of failing them; every
  other operation fails as before (a start the PC never received still waits for it). A stopping
  relay answers polls, registrations and results with `503`, never with an empty state that a PC
  would read as "your run ended".
- On the new relay the worker's `resume` waits (`503 desktop_resume_pending`) until the PC has
  registered. The relay then admits the run again as already delivered: it is never offered to
  the PC as a start, the segment fence is seeded again, and it must be confirmed by the PC within
  the grace (a frame, or the PC listing it in its poll's `active`), otherwise it fails.
- Before the worker reattaches, the PC's frames for that run get `503` (it marks them with
  `x-mycellios-desktop-resume: 1`) instead of the `409` that would make it drop the run. A relay
  that started less than lease + grace ago holds them; an operation it saw end is refused at once.
  A held poll from such a PC waits as usual instead of answering at once in a loop.
- The PC tells relays apart by `boot`: a run missing from a different relay is kept for the grace;
  a run missing from the relay that delivered it ended there, and the PC stops it as before.
- When the PC's next frame is ahead of what the worker read, the relay answers `409 {code:
  "desktop_resume", expected}`. The PC resends from `expected` out of its retained window
  (8 MiB of acknowledged frames, more than the 2 MiB the relay buffers for the worker). Frames
  the window no longer holds end the run at `expected` with an interruption error: never a
  skipped frame.
- A resumable run's final frame is acknowledged once the worker has read the answer to its end
  (at most 10 s), so a restart in that moment cannot lose the end of a completed run.
- A PC that restarted no longer has the run and reports its delivery lost; a run that already
  sent frames then fails at once instead of at its lease.

### Executor listener recovery on Desktop

The local listener may rebind while the Desktop process and the original turn
are still alive. The native relay gives a journaled command, agent run or
agent callback a loopback-only observation ID on its original authenticated
dispatch. A replacement observer reads complete output lines from its last
byte offset with an authenticated GET. That route cannot start work.

An unattached dispatch stays alive for up to 15 seconds. Reconnection uses a
bounded window of 512 lines and 4 MiB, with room for one complete line.
An expired observer or a gap in that window leaves the result uncertain.
Shutdown, explicit cancellation and account revocation keep their existing
ownership fences. A Desktop process restart loses the in-memory observer;
the durable command receipt remains the source for reconciling effects.

### Agent messages during a cut

Worker → PC messages of a resumable run are sent again while the relay restarts or the PC
reconnects, within the grace, for transport failures only (lost connection, relay restart,
`desktop_disconnected`, `desktop_updating`; never a refusal before dispatch such as an unknown
Mico). This is safe because the PC's `DesktopAgentRpc` applies a message id once: a result it
already has is ignored and a call it already ran answers with its first result.

### Deploy drain

The drain and handoff contract is unchanged: `drained` still waits for open operations and
streams, refusals keep `desktop_updating`, and a drain still never cancels or replays work. The
state now also reports `resumableAgentRuns`, the runs a restart would hand to the next relay
instead of failing. A deployment may later choose to stop waiting for those; that is a separate
decision in the Nucleus deploy spec.

## Invariants kept

- No replay: nothing is dispatched to the PC again; only bytes of frames travel again, numbered,
  and each is applied once by the worker. The PC's operation ids and RPC ids stay idempotent.
- Segment fencing and Desktop receipts are unchanged; a resumed relay re-seeds the fence, so the
  same segment cannot start again there.
- Account and Space: resume rechecks Mico ownership and the PC binding; results are accepted
  only from the same session and device; cancel only ends work of the same scope.
- No cloud substitution: a run that cannot resume fails as uncertain
  (`DESKTOP_RUN_INTERRUPTED_ERROR`), exactly as before; existing checkpoint recovery applies.
- Credentials, endpoints and billing stay on the worker.

## Configuration

- API: `MYCELLIOS_DESKTOP_RESUME_GRACE_MS` (0 turns resume off; default 120000; at most 600000).
- Worker: the same variable; `0` sends no `resumable` and never reattaches.
- Desktop: fixed 120 s grace and 8 MiB replay window.

## Qualification

- Unit: `packages/adapters/src/desktop-relay-resume.test.ts` (hold, grace expiry, sequence,
  duplicates and gaps, detach and reattach, cancel, restart handover, lost delivery, mixed
  versions), `packages/adapters/src/desktop-agent-resume.test.ts` (worker reader and message
  resend), `apps/desktop/src/desktop-relay-resume.test.ts` (PC stall, grace and boot handling).
- End to end: `apps/api/src/desktop-agent-resume.test.ts` restarts the API mid-tool and
  mid-stream through the real relay routes, Desktop client, native host and worker runtime (tool
  and engine run once), checks an older worker still fails as uncertain, and checks the PC
  resends frames a restarted relay never passed on.
- Existing broker, API, Desktop relay, stream and runtime tests pass unchanged except the
  handoff state's new field.
- Not yet verified: an installed Desktop over a real network cut and a real deploy. Measure
  `desktop.relay.agent_run_held`, `agent_run_detached`, `agent_run_resumed`,
  `desktop.agent.stream_resumed` and `resume_expired`, and the PC's `operation_resumed`, against
  `desktop_disconnected` failures per day before and after.
