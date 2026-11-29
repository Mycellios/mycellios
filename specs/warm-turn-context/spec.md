# Warm turn context (roadmap F1: L1, L4 early open, L5 claim)

Status: built locally, not deployed. Part of `specs/roadmap/spec.md` track 1; follows phase 2 of
`specs/turn-preparation/spec.md` and step 2 of `specs/local-first-turns/spec.md`.

## Problem

After the slow sources were fixed (L2), production turns still spent, before the model started:
`loaded` 0.2–0.7 s, `recall` 0.4–1.5 s, model resolution (from `recall` to `model` in
`run.prepare_stages`) 0.4–1.5 s and 0.7–1.3 s between the handler and `run.execution_started`
(`run.claim_stages`). The worker rebuilt each of these from the database on every turn, and
model resolution waited for recall although it does not depend on it.

## What the worker keeps warm

### History rows (L1)

`WarmTurnContext` (`packages/adapters/src/warm-turn-context.ts`) keeps, per Space, user and
thread, the decrypted history rows the last turn read on this worker. A turn then:

1. reads which rows the window holds with exactly the filter of a full read
   (`runHistoryWhere`, shared with `loadRunHistoryMessages`), ids only, no content;
2. reads each row's PostgreSQL row version (`xmin`) and the version of the message it replies to,
   before any content;
3. reads and decrypts only the rows that are new or whose version changed, and returns copies
   in the window's order.

Any update of a row (edit, status change, re-encryption, a reply target set to null by a delete)
gives it a new version; a deleted row leaves the window; a changed `contextStartSeq` (reset) or
`historyCompactionGeneration` (compaction) drops the thread's rows. Because every row is checked
on every turn, correctness does not depend on catching each invalidating event: a missed signal
can only cost a re-read, never serve stale content. Versions are read before content, so a row
that changes in between is at worst read again next turn. A failed check falls back to the
ordinary full read and keeps nothing.

Bounds: 30 minutes idle, 128 conversations and 32 MiB of estimated row content (least recently
used leave first; one conversation larger than the budget is not kept). Rows are never shared
across Spaces or users; the database is still the authority for what each turn may read.
`run.prepared` logs `run.warm_history` as `state:reused/read` (`off`, `cold` or `warm`).

### Memory notes (L1, "memory without the wait")

Local memory notes (essential and searchable; the query ranking runs in process over the same
read) are encrypted rows read on every turn. The worker's `MarkdownMemoryStore` reads them
through the same warm context (`loadMemoryDocuments`): the caller's filter and order are read
again every time (ids only), then each note's `xmin`, then content only for notes that are new or
changed. An edit, a new revision, marking a note essential or not, a re-encryption or a delete
gives another version or no row; a note moved out of the filter is not listed. Notes are keyed by
Space, user and id, idle 30 minutes, within a quarter of the content budget; copies are handed out
and a failed check falls back to the plain read. `run.prepared` carries `memory.warm_reused` and
`memory.warm_read` (counts only). The API keeps the plain read.

### Built tools and stable instructions (measured, not reused)

Production on 2026-11-28 (before L2 was deployed): `tools` (from `host`) took 30–650 ms and the
reads after it about 150 ms, while tool discovery inside `recall` took 0.9–3.8 s, almost all
Composio. Discovery is already warm (L2: Composio and MCP lists reused for 30 minutes). What is
left in the `tools` stage is reads bound to this run (turn checkpoint, approved effects, shared
browser tabs, owner defaults, workflow answers) and an in-memory selection. The tool objects carry
this run's executor, lease and approvals, so they are never kept; keeping only the definitions
would need a key as large as the selection's inputs to save a selection that costs less than its
key. The stable instructions are likewise a string assembled from this turn's reads; the provider
already caches them (L3, `stable-system-cache.ts`) and only their stable part binds a native
session (#818).

What changed instead:
- the reads the prompt and instructions need after the tools (reply context, time zone, routine
  schedule, teammate and group directories, backup models, previous native turn) start during
  recall, each taken and failing where it was read before;
- `run.prepared` logs `run.warm_tools` and `run.warm_instructions` (`off`, `cold`, `same`,
  `changed`): whether the tool definitions and the stable part of the instructions equal the
  conversation's previous turn on this worker, by digest only. Every `changed` rewrites the
  provider's cached prefix, so this is the number to watch before building more.

### What invalidates what

Nothing kept is served without the database check of the turn that uses it. Delete, edit and
re-encryption change or remove a row version (history and notes); reset and compaction change
`contextStartSeq` or the compaction generation (history); a branch is a new thread, so a new key;
an account or Space change is a different key (Space and user are part of every key). Mico
settings, assigned tools and skills, connections, MCP revisions, the computer, approvals and the
model are read for every turn, because tools, instructions and model key are not reused across
turns (only the opened-secret and catalog caches above, each bound to its own record or lifetime).

### Opened secrets and model resolution

- Opening a locally sealed secret runs scrypt on the shared thread pool, several times per turn
  (model credential, the Mico's environment, command secrets, login redactions).
  `withSecretLoadCache` keeps an opened value for 10 minutes keyed by record id and a digest of
  the sealed value. Callers still read the secret row every turn, so a deleted or revoked
  credential is never opened and a rotated one has a different sealed value. Remote (Infisical)
  references keep their own cache and invalidation; reads that fence a write against the current
  row (an OAuth refresh being persisted, a credential being retired) always open again
  (`uncachedSecretStore`). Failures are never kept; any change notice clears the cache.
- The deployment Credits switch (`modelCreditBillingEnabled`), read up to four times per turn,
  answers from one read for 5 seconds. A failed read is not kept.
- The Mycellios model catalog (limits and served ids) is answered from the last good read, at most
  30 minutes old, once its 5-minute lifetime ends, while one refresh replaces it behind the turn;
  before, every turn after expiry waited up to 15 s for the coordinator.
- The model is chosen before recall from what is already loaded, and its key is resolved while
  recall runs. The checks that can end the run before the model keep their place and order after
  recall; the key is resolved early only for a run that passes them, and a resolution failure is
  handled exactly where it was.

Not cached on purpose: the per-organization Credits mode and credit observer (a stale "credits"
answer would fail a turn or hold against an account after a switch), OAuth material and the
resolved key object, which carries refresh and retirement fences bound to the current row.

### Bounded recall

Local memory notes (essential notes and the in-process query ranking over the same read),
scratchpad, tickets and tool discovery are awaited as before. Automatic semantic recall and
personal memory recall get a deadline (`MYCELLIOS_RECALL_DEADLINE_MS`, default 300 ms, `off`
waits as before) measured from when each started:

- semantic recall is taken in the recall stage; a late answer is treated as a recall that found
  nothing, so the larger legacy history window is kept (no lost conversation context);
- personal recall does not change the history window, so it has the rest of setup (model,
  computer, PC answer, tools) to arrive and is taken when the prompt is built, waiting only for
  what remains of its deadline.

A late input is not injected into a later model call of the same turn: the prompt is fixed when
the runtime starts and adding text mid-turn would change the transcript and the cached prefix.
Instead the turn logs `run.recall_late` (`recall.late`: `semantic`, `personal`), the late call
keeps running behind the turn (personal memory backoff still sees its outcome), and when personal
recall was late and `recall_memory` is available the turn's prompt says so in one sentence, so
the model can search. Search tools are unchanged.

## Faster claim path (L5)

Guided by `run.claim_stages`: right after the claim, the event-demo check and the Mico's lease
target read start together with the run reread and the `running` write, instead of after them.
Once the target is known, the PC presence check (inside cloud workspace selection), the task
project lease key and the private-lane thread read run in parallel. Each result is taken, and
each check made, where it was before; fences, writes and their order are unchanged. A computer
switch that starts in between still sees the run as active (it was leased before any of these
reads).

## Early PC session open (L4)

When a run whose Mico is assigned to This PC is claimed, the worker sends the PC `agentWarm`
(best effort, 5 s, never awaited, no run id) through the existing relay. It is sent only when the
PC's last environment answer (kept up to 30 minutes, `HOST_ENVIRONMENT_REUSE_MS`) offered
`agentWarm: 1`, so older Desktops never receive an unknown method. Desktop answers it before any
workspace step (it never creates or opens a Mico folder) by creating the account's runtime and
receipt folder when none exists yet (`createDesktopAgentEngine().warm`). It writes no receipt,
starts no engine process bound to the turn and never replaces a runtime in use; `agentRun` still
checks everything itself. Native engines keep their 30-minute idle reuse; starting one for a turn
before `agentRun` would need the turn's full scope (account, Space, Mico, conversation,
workspace) and is not done.

The capability travels in the environment answer, like `engineAccount` and `engineInstall`,
rather than in relay registration: the worker already keeps that answer per PC and Mico, and the
relay broker needs no change. Mixed versions: an older API refuses the new method (ignored), an
older Desktop never offers it, and an older worker never sends it.

## Rebuild after deploy

`MYCELLIOS_WARM_CONTEXT_PREWARM_MINUTES` (default unset, off): after the worker starts, the history
of conversations with runs in the last N minutes (at most 32) is read into the warm context one at
a time, 50 ms apart, in the background. Rows are kept by id and version, so any later run's window
reuses them.

## Default thinking for short chat turns (reviewed, not changed)

Pi uses `medium` for every reasoning-capable model when neither the Mico, the model role nor the
connection sets a level (`REASONING_MODEL_THINKING_LEVEL` in `pi-runtime.ts`; never `off`, which
some OpenRouter endpoints refuse). No turn gets a high level implicitly. Reviewed again for F1 and
not changed: lowering it alters answers for every Mico without a saved level, a message's length
does not say how much reasoning its answer needs, and production has no measurement yet of
reasoning tokens against first-token time (`model.usage` is not deployed). Next step: after
deploy, read reasoning tokens and first-token time for short `user` turns per provider; only if
thinking dominates there, add a `low` default for those turns behind a flag, never replacing a
level the Mico, its role or its connection sets.

## Switches

| Variable | Default | Effect |
|---|---|---|
| `MYCELLIOS_WARM_TURN_CONTEXT` | on | `off` disables kept history, memory notes, turn shape and opened-secret reuse |
| `MYCELLIOS_WARM_TURN_CONTEXT_IDLE_MS` | 1800000 | idle time before a conversation is forgotten |
| `MYCELLIOS_WARM_TURN_CONTEXT_MAX_THREADS` | 128 | conversations kept |
| `MYCELLIOS_WARM_TURN_CONTEXT_MAX_BYTES` | 33554432 | estimated content kept |
| `MYCELLIOS_RECALL_DEADLINE_MS` | 300 | recall deadline; `off` waits as before |
| `MYCELLIOS_WARM_CONTEXT_PREWARM_MINUTES` | unset | rebuild after start |

## Verification

- `npx vitest run packages/adapters/src/executor packages/adapters/src/warm-turn-context.test.ts
  packages/adapters/src/secret-load-cache.test.ts packages/adapters/src/mycellios-model-limits.test.ts`
- Host and Desktop: `host-computer.test.ts`, `host-computer-environment-cache.test.ts`,
  `desktop-agent-engine.test.ts`, `desktop-relay.test.ts`.
- `packages/memory/src/index.test.ts` and `executor-agent-tasks.test.ts` (turn shape).
- After deploy (not verifiable locally): `run.warm_history` hit rate, `memory.warm_reused`,
  `run.warm_tools` and `run.warm_instructions` (`same` share), `run.prepare_stages` (`loaded`,
  `recall`, `model`, `tools`) and `run.prepare_ms` minus the `tools` mark, `run.claim_stages`,
  `run.recall_late` frequency, and on an installed Desktop the time from claim to the first
  `agentRun` event, cold and warm.
- Real PostgreSQL: the `xmin` reads run against the real `messages` and `memory_documents` tables
  only there; the unit tests use stores that bump a version on every write.
