# Proactive Micos

Status: phase 1 built locally in the Agent repository (branch `nod-11722-pendientes-proactivos`),
off by default, not deployed. Phase 2 first slice (looks without events) built locally on top of it
(branch `nod-11729-proactive-looks`, NOD-11729). Phase 3 first slice (the merged list, read-only)
built locally on top of that (branch `nod-11745-te-necesita`, NOD-11745). Phase 4 is designed here
(its first item, Keep going?, is built). Phase 5 (open loops) built locally on top of phase 3 (branch
`nod-11765-bucles-abiertos`, NOD-11765), off by default, not deployed. Tracked as NOD-11722.

## 1. Problem

A Mico acts only when someone writes to it, when a routine its owner (or it) created fires, or
when a request it parked on `await_event` wakes. Two things follow.

1. **Open work disappears.** A Mico can park open work in its scratchpad
   (`scratchpad_add`), but the scratchpad is passive: its own prompt says it "is not a scheduler
   — it does not wake you". Nothing reads it back. Promises and half-finished work stay there
   until the person happens to ask.
2. **Nothing looks on its own.** No Mico watches its connected apps and tells the person when
   something needs them. The "Needs you" list in the sidebar covers only questions, takeovers
   and failed work that already exist.

The reference behaviour is that of a public proactive-assistant product (its public pages on
proactivity, routines and how it works). Only behaviour is borrowed; no code, names or assets.

## 2. What the reference product does and where Mycellios stands

| Reference product | Mycellios today | Phase |
|---|---|---|
| Proactive check per bot: looks at its readable apps on a schedule, read-only, raises only what needs the person | None | 2 |
| App events wake a bot, with a condition in the person's words checked by a small model first; bursts coalesced; hourly and daily event limits | Routines can start from webhooks, GitHub and change watches; no condition in words, no pre-filter | 2 |
| Look budget per day, "Run now" that does not spend it, history of looks for 30 days with cost, stops after 2 weeks without the person using the product | None | 2 |
| Chief of Staff: one agent that gathers what the others raised, morning brief at 8:00 on weekdays then every 4 h, only urgent items pushed | None | 3 |
| One "Needs you / Tasks" list ranked by Now and Today, only the person marks a task done | Sidebar "Needs you": questions, takeovers, failed work | 3 |
| Useful / Not useful teaches what is worth raising; the learned notes are editable; a report that was held back can be raised anyway | None | 3 |
| Unanswered raised items pause the proactivity until the person turns it back on | None | 2 and 3 |
| Reminder of forgotten work, unanswered questions and stalled hand-offs; open loops brought back once a day in the evening | Stuck work reminds once after 4 h; scratchpad is never read back; a question nobody answers is lost | **1** and **5** |
| A routine written in one sentence, read without writing, with Undo and clear refusals; 15-minute floor; 20 active routines | Routines exist; creation in one sentence does not | 4 |
| Goals with a "done when" outcome | None | 4 |
| Unattended run stops at a step or spend limit and asks "Keep going?" with a progress summary; detects loops | Partial (loop guard, usage limits) | 4 |
| Checks links, addresses, quotes and amounts in a draft against what was read before it is sent | None | 4 |
| Typed hand-off between bots, depth limit, a failed hop is said out loud | `message_bot` exists | 4 (gap review only) |
| Memory sources that read connected apps, skills proposed from conversations, record-a-task, bot templates | Memory exists | Later, out of scope here |

## 3. Principles for every phase

- **Off by default and operator-gated.** Each phase has its own environment switch and is
  absent from the product until set. Turning it on never changes existing routines.
- **Read and propose, never act.** A proactive look reads and reports. Anything with an effect
  asks through the existing approval cards. A wake is data, never new permission.
- **Pay as you go, on the owner's wallet.** Every model turn a phase starts is an ordinary run
  billed to the owner like any other (AGENTS.md: paid features bill the user). Deterministic
  checks cost no model call. Pre-filters use the exact-zero managed route where it exists, and
  never fall back to a priced one.
- **Quiet when there is nothing.** A check that finds nothing writes nothing and notifies no one.
- **Ordinary parts, owner in control.** Phases reuse routines, scratchpad, notifications and
  the Needs-you surface. The owner sees, pauses and deletes what a phase created. A routine the
  owner paused or deleted is never remade.
- **No new scheduler.** The job reconciler and routine watches already run on a leader-safe
  schedule; phases hang off them.
- **Bounded.** Every phase caps looks per day, items per message and attempts, and records why it
  skipped.

## 4. Phase 1: pending review (built)

Goal: nothing a Mico leaves open stays unseen for more than a day.

Design:

1. A new routine watch kind, `pending`, in `RoutineWatchSchema`. It reads only the database: the
   Mico's own scratchpad rows with status `open` or `parked` for the same space and owner, no
   computer, no model.
2. An item is **forgotten** once untouched for 24 hours (`PENDING_REVIEW_STALE_MS`).
3. The check runs every 12 hours. It reports a change, which runs the review, when items are
   forgotten and either none were before (including the very first check) or the UTC date moved
   on, and never within 20 hours of the previous review nor twice on the same UTC date, so a
   short interval, a midnight crossing, items that vanish and return, or a newly forgotten item
   cannot start a second review the same day. The last review
   time travels in the watch state. When the last forgotten item is finished the state settles on
   `pending:none` and that does not run a review. A busy database retries the check instead of
   pausing the routine. While the operator switch is off an existing routine stays quiet, the
   API refuses to create or test-run one, and editing the interval keeps the last review time.
4. The watch note given to the run lists the forgotten items (title, id, age; at most 8, the rest
   counted) escaped and inside a `<pending_items>` block that the prompt calls data.
5. **Provisioning.** The first `scratchpad_add` of a Mico in a turn the person started, in a
   private chat, creates one routine named "Pending review" through the same creation path as
   `schedule_create`: a `pending` watch every 720 minutes, running in the Mico's main chat so the
   review lands where the person already talks to it, with the standard routine notification. A
   record in the Mico's own preferences (`pendingReview`: `creating` or `created`, with a time) is
   written under a row lock on the Mico before the routine is made, so simultaneous calls make one
   routine, a routine the owner deleted is never made again, and clearing the chat history changes
   nothing. A claim abandoned by a crash is retried after 10 minutes; if creation fails the record
   is cleared and a half-made inactive row is removed so a later item retries. The routine carries
   a fixed source in its provenance, so it is recognised after a rename and a routine that only
   shares the name gets no restrictions. A routine, webhook or
   group turn never creates it.
6. **The review turn** is an ordinary routine run with a hard tool limit: only the scratchpad
   tools, `list_waits`, `work_status`, history search and recall. No connector, secret, ticket,
   hand-off, shell or file tool is offered: the final tool list is filtered to that set and any
   other call is refused at dispatch. It is
   told to mark finished items done, remove obsolete ones, and write one short message in the
   person's language: what still waits, why, and the one thing needed from them to act. Doing the
   work itself is the next turn, after the person answers.
7. **Capture.** Where the switch is on, the scratchpad guidance also tells the Mico to add an
   item whenever it promises or defers something, and to complete it when done. Where it is off
   the prompt is unchanged.
8. The routine editor shows the new kind as "Open work nobody touched for a day" (13 locales) and
   saves it without integration fields.

Switch: `MYCELLIOS_PENDING_REVIEW=true` on the worker. Cost: at most one short model turn per
Mico per day, and only while something is forgotten. `schedule_create` does not advertise the
new kind; the managed routine is the supported way to get it.

Verification (local): unit tests for the pure selection and wording, the `pending` watch
(baseline, same-day, next day, last item finished, items returning), provisioning (off, group,
existing in any state, created, refused), executor and scratchpad context regressions, adapters
typecheck. Not verified: a live turn on a real model, and push delivery on a device; both need a
staging worker with the switch on.

Not in phase 1: a per-Mico on/off control (the owner pauses or deletes the routine), a due date
on items, escalation to a call (the existing `call_user` stays the Mico's own last resort), a
chat line without a model turn.

## 5. Phase 2: proactive looks (first slice built)

Goal: a Mico looks at what it can read and tells the person only when something needs them.

Built locally in the Agent repository (branch `nod-11729-proactive-looks`, on top of phase 1), off by
default, not deployed. Tracked as NOD-11729. No schema change: the per-Mico setting lives in
`Bot.micoPreferences` and the history is the existing routine run rows.

**Built**

- **Setting.** `proactive` in the Mico's preferences (`enabled`, `every`: hourly, every 4 hours,
  twice a day at 08:00 and 18:00, daily at 08:00, an optional `focus` of at most 200 characters, and
  the server-written `pausedReason`, `since` and a short `creatingAt` claim). It is part of the
  strict preferences schema, so reading never wipes it, but the generic settings update cannot write
  it. Only the owner's `proactive.update` procedure (`status`, `update`, `runNow`) changes it, under
  the same bot row lock as phase 1. Preferences the server cannot read are reported as such and
  never rewritten.
- **One managed routine per Mico**, recognised by `PROACTIVE_LOOK_SOURCE` in its provenance, run in
  the Mico's main chat, with the cron of the chosen frequency in the owner's time zone (UTC when
  unknown). It exists only after the person turns the look on; a routine the owner deletes stays
  deleted until they turn it on again (status then reads as off). Two simultaneous turn-ons make one
  routine (claim under the lock, abandoned claims retried after 10 minutes, a failed creation clears
  the claim and any half-made row). No routine, tool or model can create, edit or reactivate it.
- **Read-only turn.** The turn gets only `PROACTIVE_LOOK_TOOL_NAMES` (history, recall, waits, work
  status, and its own scratchpad list, add and update) plus connector tools whose declared
  `readOnly` flag is true. Tools with no flag, or a false one, are not offered, and a catalog call is
  refused unless the tool it resolves to is flagged read-only. This is enforced on the built-in
  selection, the connector list, the final list and at dispatch. A queued look whose routine was
  deleted keeps the phase 1 limits (fail closed).
- **Prompt.** One short message at most six lines (what needs the person, why, one proposed next
  step) plus an open scratchpad item so phase 1 keeps reminding; otherwise exactly `NO_RESPONSE` (a
  scheduled run ending silent posts nothing and notifies no one). The focus is escaped and only data.
- **Checks before any model turn** (`evaluateScheduledLook`, called by `wakeRoutine`): operator
  switch; the person's setting; a budget of `MYCELLIOS_PROACTIVE_LOOKS_PER_DAY` scheduled looks per
  Mico in a rolling 24 hours (default 24, maximum 96), counted from the routine's run rows with
  "Run now" (nonce `routine-test:`) never counted; 14 days without a message of the owner in any of
  their own chats pause it (`inactive`); two raised looks in a row (completed, not quiet) with no
  owner message in the main chat after them pause it (`unanswered`). A skipped look makes no model
  turn, moves the schedule on and is logged with its reason only; there is no history row for it.
  The two stops write `pausedReason`, turn the routine off and cancel its wake-up. Only the person's
  explicit update (turning it on) clears a pause and restarts the count.
- **API and screen.** `proactive.status` reports `available: false` while the operator switch is
  off; `update` is bounded (frequency enum, focus length); `runNow` queues a run through the same
  path as a routine's Run, refused while the switch is off and never held back or counted by the
  budget. The routine test run is refused for a look while the switch is off. Settings → Micos shows
  a "Proactive look" group (Mico picker, switch, frequency, focus, Run now, the day's use, the
  reason for a pause, or why it is unavailable), in 13 locales.

Switch: `MYCELLIOS_PROACTIVE_LOOKS` (and `MYCELLIOS_PROACTIVE_LOOKS_PER_DAY`).

**Not built yet (this phase)**

- **Events.** Existing routine event ingress (webhook, GitHub, messaging) waking a look with a
  condition written in the person's words, judged by one small call on the exact-zero route over
  that event alone; non-matches cost nothing, bursts coalesce, and per-owner limits (30 events an
  hour, 720 a day by default) skip and record the rest.
  TODO: out of scope for the first slice; needs its own design pass (no pre-filter exists yet).
- A look history with 30-day retention and cost per look: today the history is the ordinary routine
  run rows, and nothing is deleted.
- A dedicated "Needs you" item for a raised look: phase 3. Today a raised look is a normal routine
  message in the Mico's main chat with the standard routine notification.
- A table for looks: not needed so far; revisit only if per-look cost and "what it read" must be
  kept, and then it needs migration-owner SQL and explicit approval.

Limits worth knowing: connectors that expose only a catalog or generic tool without a declared
read-only flag give a look nothing to read; a Mico owner who adds a webhook to the managed routine
still gets a restricted turn but outside the budget; "Run now" on a Mico that raises nothing asks the
Mico for a normal report, since a person-requested run never ends silent.

Verification (local): core, contracts, adapters (watch, scheduling, executor look turns,
provisioning with a row-lock fake), API and web tests. Not verified: the real Postgres row lock, a
live turn on a real model with a real connector, and push delivery on a device; all need a staging
worker with the switch on.

## 6. Phase 3: Chief of Staff and one list

Goal: one place that says what needs the person, without opening each chat.

**Built (first slice: the merged list, read-only)**

Built locally in the Agent repository (branch `nod-11745-te-necesita`, on top of phase 2), off by
default, not deployed. Tracked as NOD-11745. No schema change and no writes in this slice.

- **One read-only procedure**, `needsYou.list` (owner role only), over the caller's own Micos in the
  request's Space. Sources, all already stored: runs waiting on the person (an approval or plan card,
  an ordinary question, a secret or other card, a takeover), failed turns that nothing replaced (as
  the sidebar counts them: newest run of its conversation, not retried, no later completed run of the
  same routine, last day), each Mico's newest raised proactive look of the last 3 days that the
  person has not answered in that chat (completed, not quiet, never a "Run now"), and open or parked
  scratchpad items untouched for a day (one item per Mico, counted per Mico, titled by the oldest).
  A Space member's turn (raised looks included), a member's conversation, an outside messaging chat,
  a group chat and archived or deleting conversations never appear; only a Mico's main chat and its
  own conversations are listed. Group chats are left out on purpose: a group is archived on the
  group, not on its thread, and the list cannot open one; the group's own rows show what it needs.
  Every read starts from what needs the person, never from a list of Micos: each query joins the
  caller's own, non-archived Micos in this Space, and the names of the Micos it found are read
  afterwards, so having many Micos never hides the one that needs attention. Every read is bounded
  (200 waiting answers, 50 takeovers, 50 failures, 200 Micos with a raised look, 200 Micos with
  forgotten items), and each bound applies only after the query has excluded what is not listed
  (replaced failures, "Run now" looks, looks the person already answered) and ordered the rest by
  the list's priority (the longest
  waiting first; the person's own failed work before routine failures). Approvals and questions are
  told apart only by the sealed ask, so every waiting answer within its bound is opened and
  classified before anything is cut: old questions never hide a newer approval. Because the ask is
  sealed, SQL cannot put approvals first, so the waiting bounds are a mixed window: half the longest
  waiting and half the newest (100 + 100 answers, 25 + 25 takeovers), ranked from both ends in one
  query and never overlapping. 200+ old questions never hide an approval from five minutes ago, and
  200+ new ones never hide an old approval; with more than the bound at both ends, the ones in
  between are left out and the list says it is incomplete (accepted residual limit). Forgotten items are
  counted per Mico, the Micos with the oldest items first, and titled by one row per Mico (ties
  broken by id). When any read has more than its bound the answer carries `truncated` and the panel
  says the list is incomplete instead of looking complete or empty (an incomplete list that came
  back empty shows only that notice, never the empty state).
  The ask of a waiting run is the newest unanswered ask of that run in its own thread, one per run
  with a stable tie-break, so activity in other chats never changes its kind. The private Leadflow
  decision card (recognised by its run checkpoint, the same rule the product uses to answer it) is a
  question whose text stays in the chat. A sealed message that cannot be opened (corrupt or without
  its key) never takes the list down: that run is a question without text (never an approval) and
  the rest is listed; a database failure still fails the read.
- **Deterministic merge and rank, no model.** The level depends only on the kind. **Now**: approval
  (a paid backup card that switches model and bills per use included), question, takeover, and
  failed work in a non-routine turn (a decision or a risk that cannot wait:
  the Mico is stopped until the person acts). **Today**: a failed routine run (the next run may still
  succeed; a routine run whose routine was deleted stays a routine failure, as the managed-routine
  classification fails closed), an unanswered raised look and forgotten items (they wait for the next pass). Inside a
  level: approval, question, takeover, failed work, failed routine, raised look, forgotten; then the
  longest waiting first; then a stable key. Pages of at most 100 (default 50); the cursor is the sort
  position of the last item shown (never an index), so items that came or went before it never shift
  the next page. An item whose kind changes between two pages moves (ahead of the cursor it is
  missed, behind it it comes again); the web never shows a key twice and rebuilds its whole visible
  extent from the first page on every refresh and every "Show more", so a moved item is back in its
  place at the next read. A stable snapshot across requests would need storage and is not built.
- **What an item says**: kind, level, the Mico that raised it, since when, a count and the chat to
  open. Its only text is what the person already sees elsewhere: an ordinary question, a routine's
  name or the oldest forgotten item's title. Approvals, secrets, the Leadflow decision card, errors
  and look results keep their content in the chat.
- **Screen**: "Everything that needs you" in the sidebar opens a panel grouped Now and Today, with an
  empty state, a "Show more" button, a notice when the list is incomplete and the chat link of each
  item, in 13 locales. Every read (refresh or "Show more") rebuilds the list from the first page up
  to what the person opened (at most 600 items); only the newest read may change anything (its
  answer, its failure, a "not offered" answer or the next timer), so a stale answer never hides or
  freezes a valid list. A failed read is retried (5 s, doubling up to the minute); "not offered" or
  lost authorization on any page hides the list and stops asking. It is absent while the switch is
  off (or the server lacks the list or the caller may not read it), and the sidebar's existing
  "Needs you" rows are unchanged.

Switch: `MYCELLIOS_CHIEF_OF_STAFF` on the API (`needsYou.list` answers `available: false` without
reading while it is off).

Verification (local): core merge/order/cursor tests, adapter tests that check the shape of every
query (owner, Space, own Micos, owner's turns, own non-group chats, exclusion and order before each
bound, the truncation flag) and the classification (paid backup cards, the Leadflow card, deleted
routines), API switch/paging/role tests, web panel tests (rebuild on "Show more", stale refreshes
that answer refused or switched off, "not offered" on any page, retries, the incomplete notice, also
on an empty answer) and
a catalog check for every panel string in 13 languages. The isolated PostgreSQL test ran on a
disposable PostgreSQL 17 with the existing migrations, both as superuser and as a role without
superuser or row-security bypass: two owners (each gets exactly their own items), two Spaces, member
turns and chats, outside, group, archived and deleting chats, archived Micos, proactive looks
(answered, "Run now", quiet, plain routines), forgotten items, and every bound at or past its row
count (an approval after 50 older questions, the 201st Mico, 201 forgotten items tied on one time,
201 waiting answers, 200 answered looks before one that waits), and a sealed backup card whose
ciphertext was tampered with, read through the real decryption (listed as a question without text
while the rest of the list stays). Not verified: the look on a real device.

**Built (second slice: done, feedback and held back)**

Built locally in the Agent repository (same branch, on top of the first slice), off by default with the
same switch, not deployed. The owner approved one new table for it; nothing else in the schema changes.

- **Storage**: one additive migration creates `needs_you_item_states` (CREATE TABLE, three indexes, the
  usual tenant and system row-security policies; the table is in the client's protected-model list).
  One row per person, Space, item key and `since`: the item's kind, its Mico (foreign key, deleted with
  the Mico), the item's count, `done` or `raised`, `useful` or `not_useful`, and their times. It holds no
  text of the item. A forgotten item's key ends in a fingerprint of its exact set of items (16 hex
  characters of a hash of their sorted ids, computed in the list's own query; never content), so the
  table needs no new column. The release before it never reads the table, so it runs unchanged beside it (checked
  with the repository's migration-compatibility check on an isolated PostgreSQL).
- **One writer, the person**: `needsYou.update` (key, `since`, action, and the kind and count the screen
  showed), owner role only, refused while the switch is off before anything is read, 30 calls a minute
  per person and Space, strict key and time format. The 30-a-minute limit is counted by each API process
  on its own, not shared between instances (accepted: the per-person lock and the row cap still bound
  the writes). The key and `since` must name an item of the caller's own list read at that moment
  (held-back items included); its Mico comes from that item, never from the caller, so another person's
  item, a gone item or an invented one is "not found" and nothing is written. The action applies only to
  the item as the person saw it, against what they see now: another kind, a larger count (things that
  arrived after they looked), another set of forgotten items (another fingerprint, even at the same
  count), another `since` of a listed item or an item already hidden by done is refused as changed, and
  the screen reads the list again and says so only once that read succeeded (if it fails, only the
  refresh error shows). Repeating exactly what the row already says changes nothing and is
  not an error. Each write runs in one transaction under a lock per person and Space, so two writes at
  once never pass the cap or decide on a row the other is changing.
  No Mico, routine, webhook or model tool can call it or touch the table.
- **Rules** (deterministic, in the core):
  - *Done* hides that occurrence: while the item keeps the same `since` and kind and its count has not
    grown past the exact count stored when it was marked. A run that asks again or any change to the set
    of forgotten items (one closed, another arrived, even at the same count and oldest time) brings it
    back. The kind is part of the occurrence: an approval that could
    not be opened for a while is listed as a question, and a done on that question never hides the
    approval once it can be opened again. Both kinds share one stored row per key and `since`: a write
    takes over a row of the other kind only if it read that row, unchanged, before reading its list; if
    it appeared or changed meanwhile (the approval was marked done while a slow rating of the question
    was reading), the write is refused as changed. A done that no longer holds (more things) leaves the item as
    it would be without it, so a held item can be raised anyway again.
  - *Useful / Not useful* only records and is shown on the item; it never hides anything.
  - *Held back*: two Not useful on items of one kind from one Mico within 14 days hold that kind from
    that Mico back, unless the newest Useful / Not useful of that kind and Mico is Useful. Only raised
    looks and forgotten items can be held; approvals, questions, takeovers and failures never are. Held
    items leave the ranked list and its counts and come in a separate `held` list (at most 50; more sets
    `truncated`).
  - *Raise anyway* (only on a held item) shows that occurrence again in its place.
- **Cleanup without a scheduler**: rows untouched for 60 days are left out of every read before anything
  is decided, so they neither hide nor hold back an item and a write never carries their old state into
  a new row. Every write first deletes the person's rows untouched for 60 days, then rows whose item is
  no longer in a complete (untruncated) list unless their feedback is under 14 days old and still counts
  towards a hold, and only then counts the cap. A row counts as gone only if the write read it,
  unchanged, before reading its list, and it was not updated after the instant the list was read at
  (compared to the millisecond): a row another write made or changed meanwhile (for an item this
  write's list may lack, such as a forgotten item that crossed 24 hours a second later) is kept. A person keeps at most 2,000
  rows; past that a new row is refused.
- **Screen**: each item has Useful, Not useful (shown as pressed) and Mark as done, with a saving notice
  and an error that keeps the item; a folded "Held back" section lists held items with "Raise anyway".
  Every change reads the whole list again with the same rebuild as "Show more". The list says
  `actions: true`; an older server omits it and the screen stays read-only. 13 locales.

Verification (local): core rule tests (done per occurrence and count, feedback never hides, never holding
approvals or questions, hold and its window, a later Useful, raise anyway, idempotency, cleanup), adapter
tests (foreign or invented keys refused without a write, kind and Mico from the item, cap), API tests
(switch off touches nothing, format checks, rate limit, owner role) and web tests (done, pressed feedback,
error kept, held section and raise anyway, read-only on older servers). The isolated PostgreSQL test ran
on a disposable PostgreSQL 17 with every migration, as superuser and as a role without superuser or
row-security bypass; with the latter the policy alone keeps another owner's rows unreadable, unchangeable
and impossible to insert, and nothing is visible without a context. Review round 1 added PostgreSQL tests,
each failing on the earlier code: a done on an unreadable approval (tampered, then restored ciphertext),
six writes at once on separate connections against the cap, rows past the cap after 60 days, raise anyway
after a done that no longer holds, the exact count on done and a stale count refused, and a new choice on
a hidden item refused while a repeat is accepted. Review round 2 added PostgreSQL tests, each failing on
the earlier code: a forgotten set that changes at the same count and oldest time ({A, B} to {A, C}: a
click from the old screen refused, a done on one set never hiding the next), a slow write whose list
was read before another connection saved a done (the done is kept), and a done untouched for 60 days
that neither hides the item nor comes back with a new rating; and a web test where the refresh after
"changed" fails. Not verified: the look on a real device.

**Built (third slice: the morning brief)**

Built locally in the Agent repository (same branch, on top of the second slice), off by default, not
deployed. No schema change: the setting lives in `Bot.micoPreferences`.

- **Switches**: `MYCELLIOS_MORNING_BRIEF` and `MYCELLIOS_CHIEF_OF_STAFF`, both required; while either is off
  nothing runs, `morningBrief.status` says unavailable, turning it on is refused (turning it off is not, also on
  the screen) and a test run of its routine is refused.
- **Who sends it**: the brief belongs to the person, not to a Mico. They pick one of their own Micos in the
  Space (the screen proposes the first one); one managed routine per person and Space, recognised by
  `MORNING_BRIEF_SOURCE` in its provenance with no credential behind it (`createdByTokenId` null; credential
  names starting with `mycellios:` are refused at issue and by the routine API), runs in that Mico's main chat.
  Its settings (`morningBrief`: switch, local hour 6 to 11, weekdays or every day, `since`, the day's attempt:
  instant, run and list fingerprint (the local date is kept for display only), and the last delivery: run,
  fingerprint and time) live in that Mico's preferences, in the strict schema, so a read never wipes it and the generic settings
  update cannot write it. Only the owner's `morningBrief.update` and the brief's own admission and turn write it.
  Every change (the brief's settings, a move, and the routine list's edit and delete) is one transaction
  under one lock order: the person's advisory lock (across Spaces), the Mico rows in id order (also in the bulk
  preferences update, and when a Mico is archived or deleted, which re-reads its runs under that lock), then
  routine rows. The routine list's edit names the routine it read, checked inside that transaction, and applies
  its on/off, name and notifications together or not at all: an edit of a brief moved meanwhile changes nothing. Picking another Mico makes the destination's routine with the whole
  record (hour, days, the day's attempt and the delivery) and removes the origin's routine and record in the same
  transaction; a refusal rolls everything back. Changes take turns, so a turn-off racing a move is never lost;
  there are no creation claims, no "busy" answer and no duplicate routines to clean up. A routine the person deleted stays deleted until they turn it on again;
  archiving the Mico pauses it like any routine. Preferences the server cannot read are never rewritten.
- **Time**: the time zone saved in the person's profile. Without one the brief is neither made nor sent (no
  UTC guess); the screen says which zone it follows. The routine's cron is the chosen hour plus a fixed minute
  from 1 to 14 per person and Space, Monday to Friday by default, and follows a changed zone from its next
  occurrence; "the same day" is judged only by instants (the record's attempt and the person's brief runs) in
  the zone in force, never by a saved date string, so a zone change never opens a second brief on one local day.
  Saving or clearing the zone in the profile realigns the person's brief routines in every Space under their
  lock: cleared, each stays on but holds no next time and its wake-up is cancelled (the screen says "no time
  zone" with no next time; a wake-up that still finds no zone clears it too and never makes a run); saved, it
  follows the new zone from now.
- **Engine**: only a Mico on the server's own model loop (Pi) sends it, because only that loop enforces the
  output ceiling below; CLI engines on a computer do not. The screen lists only those Micos and explains a pause
  when the sending Mico moves to a CLI, the API refuses another engine, and admission and the turn end quiet on one.
- **One model turn a day per person**, across all their Spaces and Micos, scheduled or asked for. A brief run
  carries its provenance in its client nonce (`mycellios:morning-brief:<person>:<admission instant>`, with `:manual`
  appended for Run now so its history says Run now; unique per Space). It never names a local date: after a zone
  change two different local days could share one, and the new day's brief would be refused by the runs' unique
  key or a Run now would return yesterday's run. A repeat Run now returns the person's run of this routine whose
  instant falls on today in the zone in force. The run stays a brief, under the brief's limits, even after its
  routine is deleted. `evaluateMorningBrief` (in
  `wakeRoutine`, no writes) checks switches, setting, time zone, the local day and a window of three hours after
  the hour (a late wake-up is skipped), the day (the record and the person's brief runs of every Space), 14 days
  without a turn the owner started (quiet; it resumes by itself after their next action, unlike phase 2's looks),
  the Space's owner, an empty merged list, or exactly the list of the last delivered brief (a fingerprint of each
  item's key, kind, `since` and count). `claimMorningBriefRun` then claims the occurrence, checks again and writes
  the run and the day in one transaction under the locks, so of two simultaneous wake-ups only one makes a run.
  "Run now" goes through the same admission (`queueManualMorningBrief`: switches, setting, engine, time zone, owner, a
  non-empty list and the person's briefs of every Space); a repeat the same day returns that day's run. A skipped
  brief makes no model turn, moves the schedule on and is logged with its reason only.
- **Attempt and delivery**: the day's attempt (its run and the list it was given) is kept apart from the last
  delivery. An attempt becomes the delivery only once its run completed with a message (not quiet); only the
  delivery makes the same list "unchanged". A failed or quiet brief is never retried, and the next day tells
  the same list again.
- **The turn**: an ordinary routine run billed to the owner through the usual run path (an account that
  cannot pay fails before the model, as every run does), classified by its provenance for any trigger. Just
  before the model, on every start or resume (`prepareMorningBriefTurn`), it checks again the switches, that it
  is the admitted attempt, that its routine is still managed and on, the engine, the owner, the time zone, the
  three-hour window of the run's own local day in the zone in force (Run now: three hours from its creation), that
  it is the person's first brief run of that local day across Spaces (a zone change between two admissions can
  admit two; the earlier, then the smaller id, keeps the day), a non-empty list and, for a scheduled run, a list
  different from the last delivery (it may have gone back since admission); otherwise the run ends quiet with no
  model call. A balance check of its own is not added: billing reserves before every model call.
  It gets only reading tools (`read_history`, `search_history`, `recall_memory`), no connector tool, enforced on
  the built-in selection, the final list and at dispatch, and an output ceiling of 4,096 tokens on the primary
  and every backup model. A brief run never counts as the later run that replaces a failure in the list or the
  sidebar, so the failure it reports stays listed (the test reads a missing nonce as empty, so an ordinary run
  without one still replaces a failure). The merged list arrives as escaped data in its
  instructions (the same `needsYouView` as the panel: done and held-back items left out; at most 12 items named,
  each with level, kind, Mico, age, count, the plain detail the person already sees and the chat path); it never
  gets a tool for the list, the stored choices or any write. Told to answer exactly `NO_RESPONSE` when nothing
  is listed, otherwise one message of at most 12 lines in the person's language, Now first, then Today, each with
  a link to its chat and, where it helps, a first step or draft the person approves or sends themselves.
- **Managed routines run only on their own schedule.** Every outside entry (signed routine events, the bot's
  webhook, GitHub, messaging, Mico scripts and API keys) refuses a managed routine by its provenance, so an older
  row that still has such a trigger switched on never starts from it; saving or turning one on switches those
  triggers off. A brief whose Mico moved to a CLI ends quiet before its PC is asked, so it never waits for an away
  PC. A managed routine's failure queues no retry: it is told at once.
- **Managed routine edits**: the generic routine edit never changes a managed routine's schedule, zone, place or
  trigger (look and brief: no watch and no prompt change; the review keeps only its pending watch); the brief
  changes there only name, notifications and on/off, the last through the brief's own update. The executor
  pauses a managed routine whose trigger does not match its kind before any watch runs. One helper decides
  "managed" on every path (reserved name and no credential); managed routines are never retried automatically
  or rerun after a reconnect.
- **Screen**: Settings → Micos → "Morning brief": switch, sending Mico (only Micos on the server's model loop),
  hour and days (locked, with a hint, while the sending Mico is on a CLI), the time zone in use, and why it does not send (server off, no time zone, two weeks without the
  person, a sending Mico on a CLI, no Mico that can send it, unreadable preferences), in 13
  locales. Until the brief exists the choices stay on screen and are sent with turning it on. A server without
  the procedures (NOT_FOUND) hides the section.

Verification (local): core gate tests (switches, weekday and local hour, the window, time zone missing or
changed, one per day, inactivity, quiet when nothing or unchanged, fingerprint, minute, escaped data), adapter
tests (gate and record write under the lock, re-check of the day, never rewriting unreadable preferences,
creation, move, status, the turn's data only for the owner), wake-up tests (no
run while off, one run with the day recorded, quiet when empty, zone realigned), executor tests (brief turns get
only reading tools and refuse any other call, webhook turns too, the data block and the output ceiling), API and
web tests and a catalog check. The isolated PostgreSQL test ran on a disposable PostgreSQL 17 with the existing
migrations, as superuser and as a role without superuser or row-security bypass, inside the owner's tenant
context: creation with the provenance and record, quiet with nothing, one run then same day, unchanged the next
morning after a completed brief, the turn's data, no time zone, unreadable preferences untouched and three
simultaneous turn-ons making one routine; after the smoke test, clearing the zone (both Spaces' routines on with
no next time, status "no time zone", no run) and saving another (realigned to it), and the "Needs you" mixed
window (300 old questions with an approval from five minutes ago, and its reverse). Not verified: a live turn on a real model (wording, links, drafts),
push delivery on a device and the screen's look; all need a staging worker with both switches on.

Review round 1 (local): one test per finding. Unit tests for the run's provenance after its routine is deleted,
the claim and Run now admission, attempt and delivery, the move order and its failure, instants across a zone
change, the turn's checks before the model, reserved credential names (contracts and routine API), the backup
models' ceiling and the screen (NOT_FOUND hides it, turning off while the server is off). The PostgreSQL test,
again as superuser and as a role without superuser or row-security bypass, adds real concurrency (each call its
own transaction and connection): three wake-ups of one occurrence make one run; three Run now presses across two
Spaces make one; the failure in the sender's main chat stays listed after the brief (it fails without the fix);
attempt and delivery over five mornings; a move with today's day, a refused move and four simultaneous changes
leaving one routine and one record; a brief run whose routine was deleted; a zone change on the same local day.

Review round 2 (local): one test per finding, each checked to fail on the round 1 code. The cut that removes a
class of failures: every brief change is one transaction under the person's lock, so claims, "busy" and duplicate
cleanup are gone. Unit tests: the day by instants (London to the Azores), first of day, the manual nonce and the
history source, the engine (screen, API, admission, turn and executor), the list rechecked before the model, the
managed edit refusals and the executor's mismatched-trigger pause, the single provenance helper (a credential's
routine with a reserved name is ordinary for retries and reruns), Micos locked in id order and the missing nonce
in the list and sidebar SQL. The PostgreSQL test now takes every date from the database's own clock and adds: a
turn-off racing a move (ten rounds), two Run now briefs admitted across Spaces around a zone change of which only
one reaches the model (ten rounds), a routine run without a nonce replacing a failure, and a scheduled turn ending
quiet when its list went back to the delivered one. It ran as superuser and as a role without superuser or
row-security bypass, ten times each.

Review round 3 (local): one test per finding, each checked to fail on the round 2 code. Cuts that remove a class:
the run's nonce names an instant, never a local date (no zone change can make two days collide), and managed
routines are refused at every outside entry instead of checking each trigger kind. Unit tests: the nonce, the
filter as the exact negation of the provenance helper, the routine list's edit (moved brief refused with nothing
changed; on/off, name and notifications in one change; rename alone touches no schedule), outside triggers
switched off on save (brief, look, review), the CLI brief quiet before the PC check, no retry job for a managed
routine, archive's lock order and the locked time and days on screen. PostgreSQL, with real concurrency where it
applies, as superuser and as a role without superuser or row-security bypass (the concurrent ones ten times each):
Tokyo then Los Angeles admits the new day and London then the Azores never returns yesterday's Run now;
archiving or deleting a Mico against turning the brief off or moving it (ten rounds each, no deadlock); the routine
list's edit racing a move (ten rounds, all or nothing); outside entries refused for older managed rows.

**Known gap (round 3, finding 1, not fixed):** deleting the Mico that sent today's brief (or its Space) deletes
its runs and its record, which cascade with the Mico; a brief turned on in another Mico the same day then passes
every check and makes a second billable turn. Closing it needs evidence per person that survives deleting the Mico
and its Space, and no existing field fits without a migration: `User.micoDefaults` is read strictly by the
released servers, which would ignore (and on their next settings save erase) the person's account settings; every
other per-person table belongs to another feature. Options: (a) one additive table keyed by the person (last
admission instant and run), written under the person's lock with the run, read by every admission: one owner
migration, its row policy and a PostgreSQL test; (b) no migration, two releases: first make the account settings
readers tolerate an unknown key, then store the person's last brief instant there: two deploys and a settings
blob that mixes kinds of data. The PostgreSQL suite keeps the scenario as an expected failure. Both switches stay
off in production until it is closed.

**Not built yet (this phase)**

- Stalled hand-offs (delegated work not started after 10 minutes) and PCs away: today they are read
  per chat (`tasks.awaitingReplies`) or from the roster; merging them needs a per-person read.
- Push within a minute for Now items; the brief's later passes ("then every 4 hours or on a schedule the person
  picks") and telling a Mico which kinds the person holds back.
- "Looks finished" (a Mico may say so; the item stays until the person confirms) and the editable list
  of what each Mico learned is worth raising. Held-back kinds are not yet told to the Micos themselves:
  looks still run and are held only in the list. Failures the person dismissed in the sidebar are
  remembered only in that browser, so the list still shows them unless marked done here.

- A **Needs you / Tasks** surface that merges: questions and takeovers (exists), failed work
  (exists), forgotten items from phase 1, items raised by phase 2, approvals waiting, hand-offs
  that stalled and routines that failed. Ranked **Now** (decision or risk that cannot wait, pushed
  within a minute) and **Today** (waits for the next brief). Each says which Mico raised it.
- **Only the person marks an item done.** A Mico may say it looks finished; the item stays,
  marked, until the person confirms or says it is not finished. An unanswered approval never
  blocks the rest of a task.
- A **morning brief**: once on weekdays shortly after 08:00 in the person's time zone, then every
  4 hours or on a schedule the person picks, one message that rebuilds the list and drafts a first
  step where it can (nothing is sent without approval). Item wording is produced by a model turn
  billed to the owner; ranking and merging are deterministic.
- **Feedback.** Useful / Not useful on each raised item, a short list of what the Mico has
  learned is worth raising (editable text), and a "held back" list with "Raise anyway".
- The brief and the looks stop after two weeks of inactivity and resume on the person's next
  action.

Switch: `MYCELLIOS_CHIEF_OF_STAFF`.

## 7. Phase 4: quality when nobody is watching

- **Routine in one sentence**: a read-only interpretation that returns ready, needs more
  information or refused (with the reason and a connect action), writes nothing until accepted,
  and offers Undo; 15-minute floor and a cap on active routines per owner.
- **Goals** with a "done when" outcome, run by routines or events, completed only by a run that
  meets the outcome or by the person.
- **Keep going?** (first item built, see 7.1) An unattended run that reaches its step limit pauses
  and asks, with a one-line progress summary and a loop warning; it never continues by itself.
- **Verify before sending**: links, addresses, quoted people and amounts in a draft that will
  reach other people are checked against what the Mico read in the conversation; unsupported
  items are held and read back once.
- **Hand-offs**: review `message_bot` against the typed, depth-limited, failure-reported model
  and close only the gaps found.

Each item has its own switch and its own short spec when built.

### 7.1 Keep going? (built)

What existed: no step limit by default (`MAX_TOOL_CALLS_PER_TURN` is an optional self-host fuse that
ends the turn), a loop guard that fails a run after 6 identical calls, and no spend cap per run (only
the wallet balance and members' daily allowance).

- **Switch**: `MYCELLIOS_KEEP_GOING_PROMPT=true`, off by default and read again on every answer. Off,
  runs behave as before; a run that already has extensions keeps its limits and stops without asking.
- **Who**: unattended runs only (routine or webhook trigger; not Test/Run now, a call or the person's
  own messages) of the owner's own Mico on the Pi engine (the only engine that dispatches tool calls
  one by one). Managed routines (looks, pending review, morning brief, evening check of open loops) are excluded: they are
  read-only, bounded by their own tool list and output ceiling, and never retried or continued.
  Member runs, outside chats and scripted runs are excluded too.
- **Limit**: 40 steps per block, at most 2 extensions per run. A step is a tool call the engine admits:
  Pi asks once for every call (catalog, questions, takeovers and helpers included) before it reports or
  dispatches it, so a held call is not a step. Every admission counts: provider call ids are never
  trusted, because they repeat (simplification: one rule, no merging by id). The only exception is a
  recovery: the calls a restored turn replays first that the attempt which saved it had already admitted
  (the saved turn lists them); they are reported as recoveries, and earlier attempts count as their reported
  calls minus recoveries. A call counts only once it is admitted, so the calls of a sequential batch that
  never started are not steps; when the turn resumes they are admitted one at a time. A question or takeover is
  counted but never held: it already waits for the person. There is no new spend cap: none exists per run, and the step
  block bounds spend; the card shows the Credits used so far when the run paid any.
- **Older Desktops** (cut): a Desktop PC must announce that its engine admits every call (a capability in its
  host environment). One that does not, never uses Keep going?: its runs behave exactly as before (no new
  limit, no pause, no card). There is no partial server-side admission, because helpers, questions and
  takeovers run inside that engine without passing through the server (simplification: one admission point,
  never two that disagree). A run already granted an extension that lands on such a PC fails with a message
  asking to update Mycellios there, before any call.
- **Pause**: at the limit the executor saves the turn with the held call, puts the run in
  `waiting_input` with the "Keep going?" card (steps, Credits, extension n of 2, loop warning after 3
  identical admitted calls in a row, the loop detector's own streak) and marks the run's checkpoint with the
  extension and expiry. The run is paused, not failed; "Needs you" lists it under Now as an approval. No
  migration. Only the owner's answer resumes it: the wakeup publisher, the run scan, the day-old stuck sweep
  and the atomic claim all skip a run with that marker, so a repeated webhook delivery, a retry, a restart or
  a message never resumes it (simplification: one condition on every path instead of a rule per path).
- **Answers**: only the Mico's owner on the card; no script, auto-start, dismissal or Desktop companion
  export, and a composer message always closes the card as cancelled, whatever it says. "Keep going" requeues the run with one more
  block (up to 40 new steps: the held call runs first) and records the extension once (idempotent per run and
  extension); "Stop" cancels it. Without Credits for a Credit-funded run (the effective balance: Credits whose
  lot expired count as gone), with the switch off, with the Mico moved off Pi, or after 7 days without an
  answer (swept by the job reconciler), it ends cancelled with that reason and spends nothing. Every answer
  and the expiry are decided under the thread lock, so exactly one terminal outcome wins. The continued run
  checks again when it starts, before the held call or any model request: a Mico moved off Pi meanwhile
  (simplification: the step limit exists only on Pi, so such a run ends instead of continuing unbounded) or
  an empty wallet ends it failed with a clear message. Stopping the conversation or any other cancellation
  closes the card as cancelled in the same transaction. The card shows only the outcome the server confirmed.
  Every path takes rows in one order: the Mico rows by id (in a mode that does not block a thread's own
  foreign-key check), then threads by id, then runs by id. Every writer of a Mico that also touches its threads
  takes the Mico first: archive, deletion, edits of its name or instructions and their restores, instruction
  proposals and their answers, busy mode, imports, retries, clearing a chat, a run's end and the Mico claim. A
  path that cancels several runs locks their threads and the runs in that order before changing any, so
  archiving or deleting a Mico while its owner answers or edits it never deadlocks.
- **Last limit**: after the second extension the refusal is terminal: one shared stop aborts the whole run
  (main agent and helpers, on every engine and on Desktop) before another model request, and the run fails
  with a clear "stopped after N steps" message and is not retried. The same stop applies to any refused call
  that cannot be saved to resume. A helper over the block while extensions remain ends at its first refused
  call (its own agent is aborted, so it makes no further inference) and the main agent goes on with its report,
  then reaches the limit itself and pauses. The terminal stop has priority over a worker shutdown or a Desktop
  update arriving at the same time: a run that reached its limit is never requeued to resume later.
- **Fail closed**: if saving the pause fails, or the admission throws or cannot decide, the turn itself fails
  (never a completed turn) and the run fails with a message saying it could not check its limit or pause to
  ask; it never goes on and is not retried. The pause saves the held call as it is; only resume checks that it
  is still offered. Catalog lookups are always valid there, and a held lookup is answered without running once
  the catalog is no longer used.
- **Not built**: a spend-based pause, a per-routine daily cap on prompts, the native engines, and a pause for
  a Mico handed to another owner between the answer and the run's start (the answer itself refuses it).

## 8. Phase 5: open loops (built)

An open loop is a question a Mico asked or a task it left open that the person did not pick up, or
(extension below) a problem the person raised that was left open when the conversation moved on.
Phase 1 reads back what the Mico wrote down; nothing made it write a loop down, and nothing brought
loops back the same day.

Switch: `MYCELLIOS_OPEN_LOOPS`, off by default. Off, the instructions, the scratchpad tools and every
read are exactly as before.

- **Standing rule (free)**: turns the owner started themselves (never a webhook, routine or introduction
  turn) in their own private chats with a Mico (its main chat and its own conversations; never a group, an
  outside chat, a Space member's or shared conversation, an archived or deleting one, or a managed
  routine's turn) get one instruction: when a question stays unanswered or a task is left unfinished,
  call `scratchpad_add` with a one-line title starting with the marker `↺`, and mark it done when it is
  resolved. Only when the turn is really offered `scratchpad_add`.
- **Marker, no migration**: the title prefix is the only marker (existing field, the tool schema is
  unchanged). The server keeps it when the Mico rewords the item. A marked item untouched for 3 hours
  counts as forgotten (instead of a day) in the pending review and in the Needs-you forgotten source,
  under the same per-Mico key and fingerprint, with the existing Done, Useful / Not useful and hold rules.
  Done hides that occurrence in the list; it does not complete the scratchpad item.
- **Evening check (paid, opt-in per Mico)**: one managed routine per Mico (provenance
  `mycellios:open-loops`, no credential) in its main chat, made and changed only from the Mico's settings
  (owner only). Settings live in that Mico's preferences (`openLoops`: on/off and hour 16..21, default 19,
  in the person's saved time zone; no zone, no schedule, never UTC). It has no outside trigger, is never
  retried, and the routine editor cannot change its schedule, trigger, place, instructions or model: it
  writes only the name and notifications, and its on/off goes through the check's own setting (switch,
  saved zone, engine), the only place its schedule is computed. A zone change realigns checks only while
  the switch and that Mico's setting are on.
- **Admission**: at most one scheduled check per local day per Mico (not per person), inside
  [hour, hour+3h) of the zone in force; paused after 14 days without the person (starts again after their
  next turn); Pi engine only. Then a deterministic pre-filter, with no model and zero cost: the owner's
  chats with this Mico active in the last day (at most 20, 12 newest messages each of the last day after
  the chat's context boundary, both limits applied in SQL before anything is decrypted; only the person's
  own messages and this Mico's own non-managed replies, decrypted on the server and never stored), keeping
  a chat whose newest Mico question in the last day (a sentence-ending question mark in prose, never one
  inside a link, a whole Markdown link or image, or code, indented code included) got no reply for 2 hours or was followed by two or more messages from the person
  (moved on; one reply counts as the answer, also a reply that is only a file or picture), plus marked
  items older than 3 hours. A chat with a message that cannot be opened or is malformed is left out (fail
  closed). Nothing found: no run,
  no message, no cost. Run now (owner, setting on) goes through the same pre-filter, starts nothing when
  nothing is open, returns an unfinished earlier Run now, and never spends the day's check.
- **Turn**: only on the server's Pi loop (never handed to a PC, no PC check; a Mico whose model lives on
  its PC ends quiet). Exactly five tools: `read_history`, `search_history`, `scratchpad_list`, and
  `scratchpad_add` and `scratchpad_update` limited to open loops (add a one-line title that always gets the
  marker, no notes; update only marked items, their title or open/parked, never notes or done); no memory
  recall, no personal memory, no connectors, the 4,096-token output ceiling, and at most 8 chats × 6 messages (a long message keeps its
  start and its end) and the stale items as escaped data in its instructions. Before every model call
  (compaction included) and again right before anything is posted, the worker checks that it still holds
  the run with an unexpired lease and that every chat it handed over is still open and every item exactly as
  handed over (only the turn's own writes move that baseline); a read that fails counts as a change. A loop
  answered in between ends the run quiet and posts nothing (the model has already read it, so the turn stops
  rather than continuing without it), and a worker that lost the run writes nothing. The publication
  re-checks its sources itself, inside its own transaction (the handed chats and items locked for sharing in
  id order after the conversation lock): an answer that arrives after the last read withholds the reply and
  the run ends quiet with no notification. Every terminal write, lease renewal, Credit reservation and
  scratchpad write of the check requires an unexpired lease, the clock read after the run's lock; scratchpad
  writes run in a transaction that holds it. A run is started once: an
  attempt that finds it already started (an earlier worker's lease expired) ends it quiet before any
  reservation or model call, and each Credit reservation re-checks the run's holder in the same transaction.
  **Private by default**: the turn is built from an allowlist rather than by removing features. The model
  provider receives exactly the allowed tools (no work plan or anything added later); the turn gets no
  general chat history, nothing saved to resume it after a restart, no quota wait, no backup model or model
  switch, no steering and no helpers; its excerpts are never written to session transcripts, telemetry
  exports only metadata, and it schedules no memory review. Any failure records, logs, notifies and
  escalates one fixed content-free message (provider errors can echo the excerpts), with no failover,
  automatic recovery or retry: each model call is one HTTP attempt (no transient retry, no recovery of a cut
  reply; a tool result still gets its next call), a failure before the model (no model, a preparation error)
  ends the same way and is never requeued, and the quiet cases (no Credits, nothing open) stay quiet. The
  provider is asked to cache none of its input; tool events use local ids and only response ids in a
  provider's own format reach usage rows. The scratchpad writes are checked from the request first, are
  never journaled, refuse a title that is only the marker and change an item only if it is still as the
  model saw it (never a fresh read; a completed item is never reopened). It writes the loops down and
  replies with one evening message of at most 5 items with links to their chats, or `NO_RESPONSE`, also on
  Run now (silent when nothing still needs the person); the server enforces the bound (five list items,
  1,200 characters, links only to the chats it was given). A completion notice follows the routine's own
  notification setting and says only that something from the chats may still be waiting. The pre-filter's prose test ignores fenced code (``` or ~~~),
  inline code of any backtick length, indented code, links and emphasis markers, and a chat with a message
  block that is not a known valid block is left out. With the switch off, the settings read nothing at
  all and say the check is off on this server, and a Run now from a page opened earlier is refused before
  anything is read. Billed to the owner like
  any routine run; a Credit-funded check with no effective balance (expired Credits count as gone) ends
  quiet before the model. Its runs never replace a failure in Needs you or the sidebar.
- **Topics left open (extension, same switch and setting, no migration)**: a problem the person raised
  that was left unresolved or half-answered when the conversation moved on. Nobody reads history freely
  to find topics: the standing rule captures them live and the evening check decides.
  - *Item*: an open loop whose title starts with `↺~` (the `↺` marker plus `~`), so every open-loop
    reader still sees it; question/task items (`↺` without `~`) keep exactly their behaviour. The kind is
    fixed when the item is added: the server keeps `↺~` (or plain `↺`) when the Mico rewords the title.
    Tool schemas and notes handling are unchanged. The person editing the item in the scratchpad (the API)
    may change anything, including renaming it away from `↺~` (accepted).
  - *Standing rule clause* (same scoping: owner-started interactive private turns offered
    `scratchpad_add`; off, the instruction is byte-identical to before): when the person moves to another
    subject while a problem they raised is unresolved or only partly answered, add one `↺~` item (the
    problem and what is still open) and mark it done when resolved. Never for the Mico's own offer or
    invitation ("would you like me to…", "let me know if…", "¿quieres que…?", "avísame si…"), when the
    person drops it ("déjalo", "no hace falta", "never mind", "forget it", "no need to remind me"), for
    small talk, or when it was actually solved.
  - *Timing*: a topic item counts as forgotten after 12 hours (questions/tasks: 3 hours) in the pending
    review and the Needs-you forgotten source; untouched for more than 7 days it is ignored by both (no
    write: it stays in the scratchpad, parked in effect). The evening check uses a narrower window: a topic
    is eligible only while its age since its last update is at least 12 hours and less than 48 hours. A
    check runs at most once a local day, so a topic is handed over on at most two consecutive evenings (at
    19:00, an item last touched the previous day gets one reminder, the next evening a second one), then it
    ages out of the check and stays only in the passive lists until 7 days. Any edit of the item, by the
    Mico or the person, moves its update time and restarts that window.
  - *Pre-filter* (zero model cost): the check also runs when this Mico has an eligible topic item of the
    owner in this Space: status open, within the 12–48 hour window, and not covered by the person's Done
    (while it holds) or Not useful on this Mico's current forgotten entry in Needs you, nor by a hold of that
    kind for this Mico. Those states exist per entry (its exact item set), not per item, so this is the same
    reading Needs you applies: once the set changes the entry is new and its topics count again. That entry
    and its states are read for this Mico directly (never through the list's bound shared with other Micos),
    under the switch the caller passes. The window is applied in SQL, oldest first, bounded by the number of
    topics handed over. Neither questions nor eligible topics: quiet, as before.
  - *Turn*: still one restricted turn with the same five tools and every safeguard above (lease, compare
    with what the model saw, re-checks of the handed items before every call and in the publication,
    content-free failures, the same server bound of 5 items and 1,200 characters with topics included). The
    server picks at most 2 eligible topics per run, oldest first, and hands over only those. Its own
    scratchpad context and `scratchpad_list` show no other topic, `scratchpad_update` changes none, and
    `scratchpad_add` refuses any new `↺~` title (topics are written down only in conversation); questions,
    tasks and other items are shown as before. The prompt says: at most 5 items overall, topics included;
    the check cannot do the work and must never claim to; one action per item (a short reminder with the
    concrete next step, or a question); never repeat a reminder it already posted in recent days (it looks
    at its own recent messages with the history tools it has); for each topic, check only what its tools
    show for a later answer, and leave it out when it was resolved or when unsure that it is still open;
    otherwise exactly `NO_RESPONSE`. Known limitation (accepted, not widened): routine history excludes the
    person's other conversations, so a topic solved only in another chat cannot be seen as solved; the
    prompt never claims otherwise. Every run of the check, scheduled or Run now (also one queued earlier
    with an older stored wording), is given the current instructions.
  - *Still current*: the handed topics are re-checked like every handed item (exactly as handed over,
    unless the turn changed them itself), and in the publication's re-check this Mico's current forgotten
    entry must not have been set aside by the person since (Done, Not useful or a hold); otherwise the turn
    ends quiet and posts nothing. Nothing is written to a topic when a reminder is delivered.
  - *Why simplified*: an earlier design recorded each delivered reminder as a server-written line in the
    topic's notes (with references `[t1]`… in the reply, parking after two reminders and a hook inside the
    publication). Review rounds kept finding races, forgery and length edge cases in that line, so it was
    removed: the 12–48 hour window and the two-topic cap bound repetition on the server, and the prompt
    covers the rest.
- **Concurrency**: the Mico row, then the routine row; the claim moves the occurrence and writes the run
  and the day in one transaction, so of simultaneous wake-ups only one makes a run. Deleting a Mico deletes
  its routine, record and runs; another Mico's day never depends on it.
- **Not built / accepted**: a topic change inside a single reply is left to the standing rule (one reply
  counts as an answer); the start-once rule is the check's own: the morning brief, looks and the pending
  review keep the generic lease recovery, which can run a turn again after a worker's lease expires
  (pre-existing, unchanged here); `scratchpad_list` returns at most 100 items (marked truncated; also in the release notes); the check has no backup model, so a failed primary fails the check with the fixed message; a message from the person during the check gets its own turn afterwards; a reservation larger than a positive balance can still fail during the turn; an
  older server reading preferences that carry `openLoops` treats them as unreadable (same accepted pattern
  as earlier phases); no push beyond the routine's own notification.

## 9. Order and gates

1. Phase 1 (done): smallest change that removes the "forgotten" failure.
2. Phase 2 (first slice built, no migration needed so far) needs a cost model per look and a
   staging check on a real connector before any default changes.
3. Phase 3 needs phases 1 and 2 data and the merged list contract (first slice built: the read-only
   list; second slice built: done, feedback, held back and raise anyway on one approved table; third slice
   built: the morning brief; push and learned notes are next).
4. Phase 4 items ship independently.
5. Phase 5 (built, no migration) needs phase 1's scratchpad reading and phase 3's list; a staging run on a
   real account with Credits before any default changes.

Every phase: spec update, tests, a staging run with the switch on, and the owner's approval before
anything is enabled for a real account.

## 10. Open questions

- Quiet hours and the person's time zone for phase 1 reminders (checks run every 12 hours from
  when the routine was created, not at a fixed local hour).
- Whether a Mico's own "Proactive" setting should also have a team-wide default for shared Micos.
- Where phase 3's list lives on mobile.
