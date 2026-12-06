# A Mico that tells the truth about its work

Status: decided 2026-12-06. Part A in progress (delegated work states, links, last activity, the
10-minute not-started alert and the live task card). Parts B and C are built in parallel in
separate pull requests.

## Goal

A Mico tells the truth about its work. It speaks when it delegates and when results return,
shows concrete live status without flooding the chat (the owner wants milestones, never a
play-by-play), and never leaves a request silently stalled.

## Problem (observed in production, 2026-12-06)

The owner asked their Mico to resolve everything pending. The Mico delegated part of it with
`delegate_task` to another Mico ("MAC") and its turn ended silently after 90 seconds. The
delegated work never started, yet the bar above the composer said "MAC is working on it 2/2"
for hours:

- "Working" came from any delegated task that was not paused, including queued work whose
  turn had never begun.
- "2/2" counted message-request replies and sat next to the delegated work's state.
- A delegated task row only said "Delegated task / Working / Stop": no title, no last
  activity, and no way to open its conversation, although it exists.
- Nothing noticed that the work had not started, so neither the owner nor the delegating Mico
  was told.

## Reference behavior

The reference app (behavior reference only; nothing is copied) announces a hand-off in one
line, keeps a compact live card per running sub-task with its latest steps, and reports back
in the parent chat when the sub-task ends. It never shows a sub-task as running before it
starts.

## Part A: true delegated-work states (web, API, database)

### States

`AwaitingWork` (`packages/contracts/src/awaiting-replies.ts`) gains optional fields, so older
clients and servers keep working:

- `state`, derived from the task and its current turn (`packages/db/src/delegated-work.ts`):
  - `queued`: no turn of it has begun (no run yet, or a run that is queued or leased and has
    never started);
  - `waiting_for_pc`: its turn waits for the Mico's away PC (`runs.waitingForDevice`, reusing
    specs/pc-away-work rather than a new presence model), with `pcName` when the PC is known;
  - `working`: a turn runs (or finished with its result on the way back);
  - `needs_you`: the turn waits on the person;
  - `waiting`: it waits on other work of the same request (an unfinished dependency, a
    sibling's running reservation on the same machine, or its own delegated work);
  - `stopped`: paused.
- `threadId` of the task's own conversation (not for group threads), `title` (its
  conversation's title, else the first line of the brief, at most 100 characters),
  `delegatedAt`, `startedAt` of the current turn and `lastActivityAt` (its latest event).
- `steps`: for a working turn, its last three tool calls as tool names only. The client turns
  each into a content-free label ("Searching the web", "Running a command", "Using a connected
  app"); arguments, paths, commands, pages and connected-app names never leave the server.
- `notStarted`: still `queued` ten minutes (`DELEGATED_WORK_NOT_STARTED_MS`) after it could
  start.

Older servers send none of these: the web keeps reading `delegationState` as before.

### Reservations

A running task's resources (`packages/core/src/work-resources.ts`) hold back conflicting
siblings, judged per machine: `host`, `browser` and `workspace:` only meet on the same
execution machine (a server or Team computer, or a This PC Mico's home PC), while `site:`
(a file of the hosted app draft) stays account-wide. A Mico whose machine is unknown still
conflicts with everything, and a This PC Mico without a home with every PC. A task whose
first turn is parked for its away PC (queued in `waitingForDevice`, never started) holds
nothing, so it cannot block the account for days. When its PC returns, the turn takes its
reservation again under the work lock before it leaves the wait (`admitParkedWorkRun`):
if a conflicting sibling on the same machine got there first, the unstarted turn is
cancelled quietly and the task goes back to `queued`, and the reconciler starts it once the
other finishes. The list (`delegated-work.ts`) applies the same rules, so parked siblings
never show work as `waiting`.

### The bar above the composer

- The header names what is true, in this order: delegated work that has not started after 10
  minutes, someone who needs the person, whoever actually works (with "· 2 min ago" from its
  last activity), work waiting for its PC ("MAC is waiting for Studio"), whoever has not
  started ("MAC hasn't started yet"), work waiting on other work, a stopped task. Queued work
  is never "working".
- The reply count ("2/2") and its ring belong to message requests only. When the header names
  delegated work it shows that work's state mark and no reply count; the request rows keep
  their own "1 of 2 replies in".
- Each delegated task row shows its title (a link that opens its conversation,
  `/app/<bot>?task=<thread>`), who does it, its state and when it last moved, plus Stop.
- A working task is its live card: elapsed time and its last three step labels. While one
  works, the list is read every 10 seconds instead of 30.
- The disclosure keeps its current default (open while something is owed). It opens again by
  itself when a task newly needs attention, even if the person had closed it. On narrow screens
  everything stays folded into the one-line sheet trigger.

### Delegated queue lifecycle

An initial delegated turn parked for its PC yields its resource reservation
and conversation slot while it waits, so work from other requests can start.
After a PC returns, the worker checks the same reservations under the dispatch
lock before starting execution. If the reservation is taken, the unstarted run
ends and the delegation queues again. A turn that already started and paused for its PC keeps its
reservation. Verify dispatch, competing claims and resumption on isolated
PostgreSQL with `scripts/verify-autonomy-waits-db.ts`.

| Stage | Queue behavior and acceptance |
| --- | --- |
| Accept | Keep the child identity, conversation and explicit dependencies. Replaying an assignment returns the same task. |
| Admit | Apply the owner's scoped reservations and the target Mico's slot limit. Report a required task, shared resource or occupied slot as a concrete hold. Show only the reason code, with no other request's title, path or identity. |
| Start | Use the existing fenced run claim. Pending startup and delayed retries are distinguishable from execution. When a first turn waits for its own PC, independent work advances. Returning PCs contend for the same reservation under the dispatch lock. |
| Recover | Dispatch before scanning for late starts. Known holds do not trigger the ten-minute notice. Scan candidates in bounded pages so old holds cannot hide newer stalls. Recheck a notification before delivery. Retry a transient activity read and keep the last confirmed state until it succeeds. |
| Control and return | Keep Stop, Continue, Reassign and Cancel on the authoritative revision of the same task. Reassign after teardown. A terminal child returns its result through the original request. The sheet distinguishes return processing from an active turn. |

The reference uses persistent per-agent and per-thread queues, specific hold
reasons and independent task lanes. This implementation applies those behaviors
to the existing hosted scheduler and PC ownership. The optional reason field is
additive to the existing state contract.

For rollout, replace the worker through the normal deployment path and verify
that the previous worker no longer claims runs before the new worker starts
dispatching them. The previous claim path lacks the resource check for a
returning PC. Then verify the existing queue moves through ordinary dispatch and
that parked tasks resume without losing their delegation identity.

### Not started after 10 minutes

The job reconciler (`packages/adapters/src/work-not-started.ts`, called from
`job-reconciler.ts`) looks for delegated tasks that are still queued ten minutes after they
could start: counted from the delegation, or from when the dependencies and shared
reservations they waited on settled. Work waiting for an away PC is left to the `pc_away`
notice, and work with a deliberate later start (`wakeAt`) is skipped.

- **Claim:** `tasks.notStartedNoticeAt` is set under the scoped work lock with a conditional
  update, so concurrent reconcilers and workers claim a task once. It is never cleared: a
  delegation alerts at most once.
- **Bar:** the task row says "Hasn't started after 10 minutes" in the warning color and offers
  Cancel task beside Stop; the header leads with it and the disclosure opens.
- **Owner notice:** one `not_started` notification (an existing kind, so older clients render
  it) through the normal channels. It opens the conversation of the request that delegated
  the work. Web Push keys its outbox rows `work-not-started:<task>` and drops the notice if the
  work started meanwhile.
- **Wake:** the request that delegated the work wakes once, through the work return it already
  uses (`task_return`, nonce `work-not-started:<task>`), when nothing else runs for it and it
  lives in the person's private conversation (the same rule as a return while other work is
  pending). The note (data, not authorization) says which task has not started and asks the
  Mico to tell the person briefly and offer to do it itself or give it to another Mico; the
  person can stop, reassign or cancel it under Waiting for replies, and cancelled work comes
  back to the Mico. Telling the person mid-wait relies on part B's `message_user` on
  task-return turns; until then the woken turn can still coordinate.

## Part B: the Mico speaks (executor and backend)

- Remove the forced silence after `delegate_task`: a short durable acknowledgement ("Asked X
  to do Y; I'll report back").
- Allow `message_user` for partial results on task-return turns.
- A final report is mandatory once no work is pending: done or not, why, and what is next;
  failures first; never an empty "done."
- Notify the owner on the turn that answers them after Mico-to-Mico work (`answersUser`).
- A `task_report` result card for `delegate_task`.
- After a host-cut turn, the next turn carries a host stop note.
- Enforce the Mico's own "I'll let you know" promises through `await_event` or a routine.
- Finish the whole request before ending the turn.
- Long jobs open with an expected time.
- Progress guidance also on the owner's Desktop turns.
- A turn with no runtime events for 15 minutes (60 minutes inside one tool) ends as failed
  with a reason, and the owner is notified.
- A visible "ended without reply: reason" marker.
- The plan card for long jobs is on by default and never blocks.

## Part C: concrete live status (web)

- The status line names the current tool concretely ("Asking MAC to do X", "Waiting for a
  reply from Marketing") instead of generic or joking phrases.
- Mid-turn milestone notes show as soon as they are complete, with a small cap per turn.
- Rebuilding live activity after a reload or on the phone includes `bot_message` runs.

## Data and compatibility

- `tasks.notStartedNoticeAt`: nullable timestamp (`20261206120000_work_not_started_notice`).
  Additive; the serving revision never reads it.
- `AwaitingWork` fields are optional; old web clients ignore them, and the web reads old
  servers as before.
- `NotificationMessage.workNotStarted` is internal to the server. Native channels receive the
  ordinary `not_started` notice.

## Rejected

- Withdrawing or reassigning work automatically after 10 minutes. The work may still start,
  and only the person or the Mico should decide; the alert says so instead.
- A new presence or "away" model for delegated work. The PC wait is the run's own
  `waitingForDevice` from specs/pc-away-work.
- Showing tool arguments, paths or commands in the live card. Labels come from the tool name
  only.

## Verification

- Part A: `packages/db/src/delegated-work.test.ts` (state derivation, the 10-minute rule,
  claim idempotency, the wake and its escaped note, content-free steps),
  `packages/adapters/src/work-not-started.test.ts` (wake enqueue and notice) and
  `apps/web/src/components/AwaitingReplies.test.tsx` (header truth, no reply count beside
  work, links, the live card, attention reopening the bar, the mobile line).
- The isolated PostgreSQL route (`scripts/verify-mico-requests-db.ts`) covers the awaiting
  list with real rows; the migration compatibility gate covers the new column.
- Physical acceptance, separate from fixtures: a delegation to a Mico whose slots are busy
  shows "hasn't started", alerts once after 10 minutes and wakes the delegating Mico once.
