# Home runtime: This PC Micos run on their PC

Status: design base for the Private Mico mode (track 4 of `specs/local-first-turns/spec.md`):
its local store, lanes, session pool and security sections apply to Private Micos, whose content
never reaches the cloud. Running ordinary This PC Micos this way remains a long-term option, not
scheduled. Parent: `specs/local-first-turns/spec.md`, whose
decision (warm cloud, thin PC) comes first. Open this only if measurements after that plan show
the relay hop or cloud preparation still dominate the first token. Its main costs: a second
implementation of turn preparation or a very large extraction of `continueRun`, and a synced
local projection because the PC cannot read the database or decrypt Space content.

The reference app (behavior and architecture reference only; its code is PolyForm
Noncommercial and nothing is copied) keeps one backend per user inside its desktop app: a local
database, a mailbox drained by lanes, warm engine sessions and a cloud that only signs tickets.
A message goes from the UI to an engine that is already open, and the model call is the only
network hop. This spec gives Mycellios the same shape for Micos whose home is This PC, while the
cloud stays the authority for history, Credits, credentials and every device that is not that PC.

## Goals

- A This PC Mico's turn is prepared and run by the Desktop app ("home runtime"). With the PC
  online, the first token waits only for admission, the model and local work.
- The cloud remains the source of truth: transcript, run state, approvals, Credits, sync to phone
  and web, routines, messaging channels and offline fallback.
- Every step ships behind a negotiated capability; older Desktops and APIs keep today's path.

## Non-goals

- No provider key, OAuth token or Mycellios credential is ever stored on or sent to the PC
  (unchanged invariant). Pi on cloud credentials keeps billing on the API (see Model access).
- No direct phone ↔ PC channel (that is `local-first-turns` phase 5, parked).
- No change for server-computer Micos (phase 6) or shared Space member turns (they stay on Pi in
  the cloud, as `specs/space-members` requires).

## Reference behavior to reproduce

| Reference app | Home runtime equivalent |
|---|---|
| Backend in the desktop main process | `HomeRuntime` module in Desktop's main process, next to the existing agent host |
| SQLite event log with projections, WAL, integrity check after unclean exit | Encrypted local store with projections of the PC's own Micos, checked on start, rebuilt from the cloud when doubtful |
| Mailbox: one delivery per recipient, idempotent by client message id | Cloud admission stays the mailbox (message + run, client nonce); the PC receives admitted runs on its agent channel |
| Drain scheduler: lanes (main chat, each task, messaging), people first, holds | The PC drains the same lanes `claimMicoRun` defines; people before automation; holds for update, low memory, missing consent |
| Steering into a running turn | Existing steering rows, delivered to the PC's live session |
| Warm engines, one live session per thread, model/effort change in place | Session pool per conversation (30 min idle), Pi and native engines |
| Tool manifest fingerprint | Fingerprint of Mico settings revision, connections, MCP revisions and environment; reuse the built tool set and session |
| System prompt once per session, per-turn context only when changed | Same; built from the local projection |
| Essential memories local, the rest by search tool | Local memory notes from the projection; remote recall as a late input or tool |
| Streaming batched to the DB, then the UI | Events batched to the cloud transcript (authoritative), live UI fed locally |
| Boot recovery against the engine's own history, idempotent requeue | Segment receipts and run fences already in place; resume by sequence |
| Server installs updates after idle with no work | Desktop keeps its update guards; a turn in flight blocks restart |

## Today (what moves and what stays)

Today the shared worker runs `continueRun`: claims the run, reads the Mico, thread, history
(decrypting up to ~250 rows), policies, memory, connectors, the PC's environment, builds tools
and instructions, then sends `agentRun` over the relay. Desktop already owns the agent loop for
This PC (`DesktopAgentRuntime`, agentExecution v1): it runs tools locally, while model batches,
checkpoints and callbacks travel back through the worker.

Moves to the PC: run claim (as a lease holder), context assembly, tool set, session reuse,
lane draining, turn lifecycle and the live UI feed.

Stays in the cloud: admission, transcript writes, run state and fences, approvals judge,
Credit quotes/holds/settlement, provider credentials and calls for Pi on cloud credentials,
connector execution (Composio, MCP, Pipedream: their sessions and secrets live there), push and
messaging delivery, routines' clock, memory review jobs and offline fallback.

## Architecture

### Components on Desktop

- **Local store.** One SQLite database per account and server in the Desktop profile, encrypted
  at rest with a key held in the OS keychain (`safeStorage`); deleted on sign-out, account change
  or revoked consent. It holds projections only of the Micos bound to this PC:
  - Mico settings snapshot with its revision;
  - per thread: `contextStartSeq`, compaction generation and summary, and the recent message
    window by `seq` (the same window the worker selects today);
  - memory notes and scratchpad for those Micos;
  - tool manifest and its fingerprint; teammate directory.
  It is a cache: any gap or mismatch (sequence, revision, generation) falls back to a full read.
- **Sync.** On start and on each realtime event for a bound Mico, the PC pulls deltas by
  `(threadId, seq)` and by settings/memory revision through owned RPCs that already enforce
  account, Space and Mico ownership. Deletes, edits, resets, branches and compaction invalidate
  the affected projection (the events that already invalidate summaries and native sessions).
- **Lane drainer.** Receives admitted runs on the agent channel, claims each through the cloud
  (lease owner = this PC session, fenced as today), runs one turn per lane, people first.
- **Session pool.** One live Pi session or native engine process per open conversation, keyed by
  account, Space, Mico, conversation, binding, settings revision and tool fingerprint; 30 minutes
  idle; dropped on any key change.
- **Context assembler.** Builds instructions, history and tools from the projection, adding late
  inputs (remote recall, connector tools, personal memory) when they arrive within a short
  deadline; what misses it joins the next model call.

### Turn flow

1. **Send.** Unchanged: the client sends with its nonce; the cloud writes the message and run in
   one transaction (admission, Credit admission, policies).
2. **Route.** If the Mico's home is This PC, the PC that ownership rules select is online and it
   advertised `homeRuntime: 1`, the cloud offers the run on that PC's agent channel instead of
   queueing a worker job. Otherwise today's worker path runs it.
3. **Claim.** The PC claims the run (one cloud write: lease, fence, `startedAt`). A claim that
   loses the race does nothing.
4. **Assemble.** From the local projection, plus late inputs. No history download on a warm
   conversation; only the new message.
5. **Run.** In the pooled session. Tools run locally; connector tools are called through the
   cloud, as today.
6. **Model access.** Native engines on the PC's own sign-in call their provider directly.
   Pi on cloud credentials opens one stream to the API model gateway with a run-scoped token
   bound to run, segment, model and a cost ceiling; the API holds the key, quotes, holds,
   settles and tags usage. The PC never reports usage.
7. **Stream back.** Events and the final reply go to the cloud in batches (100–500 ms or 8 KiB);
   the cloud writes the transcript and notifies other devices. The PC's own UI renders from the
   local feed at once.
8. **Finish.** The cloud finalizes the run (`finalizeRun`), with the same reports, markers and
   notifications as today.

### Failure and recovery

- **Lease.** The PC renews its lease while working. A lost channel starts a grace period
  (e.g. 2 minutes) during which the run stays the PC's; the PC reconnects and resumes from the
  last acknowledged sequence. Nothing is replayed: uncertain tool calls keep their receipts and
  are checked first.
- **After grace.** The run ends as `desktop_disconnected` exactly as today, never silently moved
  to a cloud runtime (unchanged rule). Fresh turns admitted while the PC is offline use the
  worker, as today.
- **Crash.** On start the home runtime reconciles its in-flight runs with the cloud by run id
  and fence before taking new work.

### Security and privacy

- Only Micos bound to this PC are projected; another account's or Space's data never reaches it.
- Plaintext history at rest is new on the PC: encrypted store, OS keychain key, removed on
  sign-out and revocation; never in logs.
- The cloud keeps checking ownership, consent and approvals on every claim and write.
- Run-scoped model tokens expire with the lease and are refused after revocation, account change
  or a new binding.

## Phases

| Phase | Delivers | Flag |
|---|---|---|
| H1 | Local store and sync for bound Micos (read-only cache); assembler builds context but the worker still runs the turn, comparing digests in shadow | `homeStore: 1` |
| H2 | PC-side assembly used for real on admitted runs: worker sends a thin `agentRun`, the PC fills context from its projection | `homeContext: 1` |
| H3 | Model gateway stream with run-scoped token for Pi on cloud credentials | `homeModelStream: 1` |
| H4 | PC claims and drains its lanes; cloud routes This PC runs to the PC | `homeRuntime: 1` |
| H5 | Lease grace and resume by sequence after a lost channel | `homeResume: 1` |
| H6 | Routines, messaging turns and Mico requests enter the PC's lanes when it is online | `homeUnattended: 1` |

Each phase is measured (`run.first_response_ms`, `run.prepare_stages`, `run.claim_stages`,
`model.usage`) before the next.

## Open questions

- Window size for the local projection per thread, and memory budget on small PCs.
- Whether approvals answered on the PC can be judged locally for read-only tools, or always in
  the cloud (default: cloud, unchanged).
- How a second online PC of the same owner behaves when the binding moves mid-turn (default: the
  current turn finishes on its PC; the next one follows the binding).

## Verification

- H1: digest parity between the PC assembler and the worker on real turns (shadow), zero sends.
- H2–H4: first-response comparison on the same Mico; transcript, billing and notification parity
  on isolated PostgreSQL; mixed-version tests for every flag.
- H5: kill the channel mid-turn and mid-tool; no duplicate effects, correct resume or failure.
- Physical: installed Desktop on Windows and macOS, cold and warm turns.
