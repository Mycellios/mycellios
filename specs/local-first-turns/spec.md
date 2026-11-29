# Local-first turns: run each Mico where it lives

Status: analysis and decisions behind `specs/roadmap/spec.md`, which is the single living plan
(statuses are kept there). Phase 0, the prompt-cache fixes and warm engines are built locally,
not deployed.

The reference app (a desktop agent app used as a behavior and architecture reference
only; its code is PolyForm Noncommercial, so nothing is copied, every line is our own) answers
a short message in about 2–4 s. A This PC Mico takes 12–19 s. This spec adopts its
architecture, adapted to what Mycellios must keep: Credits, the contribution network, phone
and web access with the PC off, Spaces with members and provider credentials kept off PCs.

## Measured today (one Pi Mico on Claude Haiku, 2026-11-28)

| Stage | Typical | Cause |
|---|---|---|
| Queue | 0.7–1.6 s | job claim and run admission on the shared worker |
| Server preparation | 4–11 s | Composio discovery 2–5 s every turn; the PC's `environment` hit its 5 s timeout on about half of the turns; automatic memory waited 2.5 s for a failing server every 5 minutes; model resolution waits for recall |
| Start on the PC | ~1 s | relay dispatch of `agentRun` |
| Model to first token | ~4 s | provider latency, pulled through the worker and relayed |

The same Mico lost several long turns to `desktop_disconnected` that day.

## Plan of record: the best of both (2026-11-28)

Each Mico chooses where it lives, and every mode gets the reference app's strengths:

| Mode | Content stored | Turn prepared / run | Works with the PC off | Offline | Cloud outage |
|---|---|---|---|---|---|
| Cloud | cloud | cloud | yes | no | stops |
| This PC (today) | cloud | cloud warm / PC | yes (cloud computer fallback rules) | no | stops |
| Private (new) | PC only, encrypted | PC | no | yes, with local models | keeps working |

Checked against Mycellios code before planning: messaging already covers Slack, Telegram,
WhatsApp and iMessage (Sendblue), not Discord; steering into a running turn exists
(`claimSteering`, `watchSteeringDuringTool`); engines are Pi, Codex, Claude Code, OpenCode and a
generic ACP agent. Agent shell commands on the PC run with the OS user's permissions and no OS
sandbox (documented in `src/agent/AGENTS.md`); the reference app sandboxes them on macOS.

### Tracks, in order

1. **Speed for every Mico (warm cloud, option B below).** Ship A, measure; warm turn context in
   the worker; faster claim path; earlier PC session open; model cache and thinking defaults.
2. **Reliability.** Relay that survives deploys (handoff without 502s), resume a turn after a lost
   PC channel instead of failing it, proactive compaction of large idle threads before the prompt
   cache expires, and turn concurrency bounded by available memory instead of a fixed count.
3. **Security.** OS sandbox for agent commands on the PC: a macOS sandbox profile and a Windows
   restricted token inside the existing Job Object, limiting writes to the Mico's workspace and
   granted folders and network to what the turn allows. Needs its own spec; behavior today
   (full user permissions) is a documented gap.
4. **Private Mico.** Encrypted local store, local lane, chat reading the local store, engines on
   the PC's own sign-in, local models or keys in the OS keychain; explicit, confirmed moves
   between modes; encrypted export as backup. Replaces the home-runtime migration as the way to
   offer privacy and offline use. `specs/home-runtime/spec.md` becomes its design base.
5. **Reach.** Direct end-to-end encrypted phone/web ↔ PC channel (signed ticket, cloud only for
   signaling, relay fallback) so Private Micos work from the phone while the PC is on; Discord
   as a messaging platform; a light self-hosted server later.

Each track ships behind capability flags and is measured before the next step.

### Review corrections (same day)

- **Success is measured, not estimated.** Targets: first visible token p50 ≤ 3 s and p90 ≤ 6 s
  for a short message to a warm This PC Mico; ≤ 6 s cold. A reproducible benchmark (same short
  prompt, cold and warm, Cloud / This PC / Private) runs before and after each track, and
  against the reference app on the same PC when it is installed.
- **Private Mico has a fixed scope**, so it never becomes a second copy of the cloud: it reuses
  what Desktop already runs (the Pi loop of `DesktopAgentRuntime`, native engines, local models,
  local computer tools and local MCP). Out of scope by design: cloud connectors (Composio,
  Pipedream), Space sharing, Credits-funded turns without explicit consent, push, cloud routines.
  New code is limited to the encrypted store, a reduced context assembler and the local lane.
- **Shared capacity.** The reference app gives every user their own machine; the Mycellios worker
  is shared (four concurrent turns per process). Measure queue wait under load
  (`run.pickup_ms`), add per-account fairness in run claiming, and scale worker processes on
  that signal. This is where Mycellios can beat the reference app rather than match it.
- **Warmth survives deploys.** After a worker starts, rebuild the warm context of recently active
  conversations in the background, and keep the existing admission barrier so in-flight turns
  finish on the old process.
- **Simple choice for people.** Cloud versus This PC stays the existing computer assignment.
  Private is one switch per Mico ("Private: everything stays on this PC") that states the
  trade-offs where it is turned on; moving content between modes is always an explicit,
  confirmed action.

## Decision (2026-11-28): warm cloud, thin PC

Options compared:

| Option | First token (est.) | Effort | Risk | Code paths |
|---|---|---|---|---|
| A. Remove waits and fix the prompt cache (built) | 4–6 s | days | low | one |
| B. A + warm turn context in the worker + earlier PC start | 2–4 s | weeks | low–medium | one |
| C. Home runtime with a local projection (`specs/home-runtime`) | 2–4 s | months | high | two (worker and PC) |
| D. Extract a storage-agnostic turn engine, then C | 2–4 s | many months | high | one, after a large refactor |
| E. Per-user hosted runtimes as the reference app | 2–4 s | rewrite | very high | one, new data ownership |

Facts behind it:

- The reference app is fast because its engine stays warm (live session, tools and context in a
  long-lived process), not because of where it runs. The Mycellios worker is also long-lived
  (one production container, four concurrent turns) but rebuilds every turn from the database.
- `continueRun` is ~6,300 lines with 164 direct database calls over 19 tables and 37
  dependencies, and Space content decryption happens only in the cloud. Running it on the PC
  needs either a second implementation (C) or a very large extraction (D), and both still need
  a synced local projection, because the PC cannot read the database or decrypt Space content.
- Moving to the PC removes server preparation and one relay hop (roughly 1.5–3 s after A), but
  adds claim writes and cloud reads for late inputs. B removes most of the same time in place.
- C, D and E all cost months and add failure modes (two state copies, lease handoff, sync)
  before any user-visible gain beyond B.

Chosen: **B**. The home runtime (C, `specs/home-runtime/spec.md`) stays the long-term option,
taken only if measurements after B show the relay hop or cloud preparation still dominate.

### Plan

1. **Ship A and measure one day**: `run.first_response_ms`, `run.prepare_stages`,
   `run.claim_stages`, `run.pickup_ms`, `model.usage` cache read/write tokens.
2. **Warm turn context in the worker** (the reference app's warm session, server side): keep per
   thread, for 30 minutes, the selected history window, compaction state, built tool set and
   stable instructions, keyed by thread, `contextStartSeq`, compaction generation, last message
   `seq` and Mico settings revision. A new turn reads only newer messages. Deletes, edits,
   resets, branches, compaction and account changes invalidate (the events that already
   invalidate summaries, checkpoints and native sessions). Target: preparation under 300 ms.
3. **Claim path**: run the independent claim reads in parallel and move what does not gate the
   claim after it, guided by `run.claim_stages`. Target: queue under 300 ms.
4. **Earlier PC start**: as soon as a This PC run is claimed, send the PC a session-open message
   on the agent channel so its runtime and engine are ready when `agentRun` arrives.
5. **Model call**: verify cache hits in `model.usage`; review default thinking for short chat
   turns; trim tool definitions only if cold calls still dominate.
6. **Resume on reconnect**: a lease grace period and resume by sequence after a lost channel,
   instead of failing the turn (`desktop_disconnected`), with existing segment fencing.
7. **Re-measure**; open the home runtime only if the remaining gap justifies it.

## Recommended strategy (after review)

Where the remaining time goes after phase 0 decides the order, not the architecture diagram:

- Queue ~1 s, preparation 1–3 s and the PC start ~1 s are overhead that cheaper steps remove.
- The ~4 s "model to first token" is not transport. The worker → API → PC hop adds a few
  hundred milliseconds; the rest is the provider: prompt size, prompt-cache hits and thinking
  before the first visible word. Moving the loop to the PC does not change it, and the
  reference app pays it too. Phase 3 is therefore a small win for a large change.
- Turns lost to `desktop_disconnected` hurt more than seconds of latency.

Order:

1. **Phase 0** (built): deploy and measure one day.
2. **Measure the model call**: prompt tokens, cache read/write tokens and thinking per call
   for This PC turns. Fix what it shows (cache breakpoints, tool set size: expose a small set
   and reach the rest through search, as the reference app does; thinking level defaults).
3. **Prepare before Send**: when the composer gets focus or text, a read-only warm-up
   prepares the turn context (history window, tool set, environment, credential) and keeps it
   for 60 s, keyed by thread, sequence and settings revision. Send then finds it ready. The
   same request opens the PC engine. Nothing is sent, charged or written.
4. **Phase 1** (start the PC in parallel) and a faster run claim for the queue second.
5. **Resume instead of failing** on `desktop_disconnected` (from phase 4).
6. Re-measure. Phases 2–6 only for the gap that remains; the home runtime migration is the
   long-term direction, not the next step.

Expected after steps 1–5: about 3–5 s to the first word for a This PC Mico, most of it the
model itself.

### Step 2 findings (built locally, not deployed)

- **The history was never reused from the prompt cache between turns.** Pi marks the tools,
  the system prompt and the last user message. Recalled and personal memory were inserted
  before the whole history, and the turn prompt carries per-turn notes that the next turn
  stores differently, so every turn re-read the full conversation (about 250 rows on the main
  chat measured). Fixed by moving both memory blocks into the turn prompt and adding one cache
  mark at the end of the stable history (`anthropic-history-cache.ts`, wired in `pi-usage.ts`;
  OAuth's first system mark is given up to stay within Anthropic's four marks).
- **`model.usage`** now logs input, cache read/write, output and reasoning tokens per model
  call (numbers only), so the effect can be measured after deploy.
- **Tool definitions:** 105 built-in tools, ~98 KB (~28k tokens) at most per call; the largest
  are `schedule_create` (13 KB) and `create_child_routine` (9.5 KB). Connector tools above 20
  already go behind search. Next: expose a core set directly and put the rest of the built-in
  tools behind the same search, as the reference app does (~18 direct tools).

### Step 3 as built: answer from the last known value (built locally, not deployed)

A warm-up while typing would need an API → worker job and a second copy of how the executor
builds each Mico's context, with a real risk of warming the wrong keys. The slow sources are
served stale-while-revalidate instead, so a turn never waits for them when a recent answer
exists:

- Composio tool lists: fresh for 10 minutes, then answered at once for another 20 while one
  refresh runs behind the turn.
- The PC's environment: the last answer stands in for up to 30 minutes when the fresh one is not
  back in 300 ms; a failed read forgets it.

### Engines and context (built locally, not deployed)

- **Warm engines:** one idle Codex or Claude Code process now waits 30 minutes
  (`NATIVE_IDLE_REUSE_MS`, was 5) with the same scope keys. Starting engines before a turn is
  not done: a process is bound to account, Space, Mico, conversation and workspace, which are
  only known when the turn is admitted.
- **Stable system prompt (the "context sent once" effect):** local memory notes and tickets are
  chosen for each message, so they moved from the instructions to the turn's message with the
  recalled memory. The untrusted-data sentence stays fixed while memory is configured. Without
  this, the cache broke at the system prompt and nothing after it (history included) was reused.

### Deferred until measured

- **Core tools behind search:** tool definitions sit at the start of the now-stable cached
  prefix, so after the fixes above they are read from cache on most calls. Putting built-in
  tools behind search touches approvals, budgets and disabled-tool rules keyed by tool name;
  do it only if `model.usage` shows cold calls still dominate.
- **Start on the PC in parallel and resume on reconnect:** need the new `run.pickup_ms`,
  `run.claim_stages` and relay timings first, and their own protocol design (segment fencing,
  receipts, no replay) before code.

## How the reference app is built

1. **One backend per user, in the app process.** The agent service, its SQLite database (WAL)
   and the engine clients run inside the desktop app's main process. The UI talks to it over
   typed IPC. Nothing sits between a message and the engine.
2. **The same backend runs headless on a server.** The Linux build starts in a server mode
   (virtual display, control socket, memory-based turn limits). Hosted servers sleep after
   15 idle minutes and are woken for routines and messaging.
3. **Clients connect to the backend directly.** Desktop, phone and web reach a remote backend
   over WebRTC (direct when possible, TURN relay otherwise). The cloud only signs short
   tickets and relays signaling; it never sees the data. Both sides then authenticate with
   their own keys. One `rpc` channel tunnels the local HTTP API, an `events` channel streams
   numbered, permission-filtered events (a client that falls behind resynchronizes), and a
   `files` channel moves chunked files.
4. **Event log as the source of truth.** Every change is an event with an idempotent command
   receipt; threads, messages, turns, mailbox, deliveries and memories are projections.
5. **Mailbox and lanes.** A send is idempotent by client message id and becomes one delivery
   per recipient. A scheduler drains lanes (main chat, each task, messaging): one active turn
   per lane, people before automation, holds for usage limits, an unready engine, compaction
   or low memory. A message to a busy agent steers the running turn when the engine allows it.
6. **Warm engines.** One process per engine (a separate one per account or restricted
   workspace), started when the app opens, kept idle 5–30 minutes, restarted with backoff.
   Claude keeps one live query per thread; model and effort change without a restart. Each
   account has its own CLI home; keys are in the OS keychain.
7. **Tools found once.** A small set of built-in tools is exposed directly and the rest is
   reached through search/describe/call. MCP servers, permissions, environment and the
   instruction file form a fingerprint; while it matches, the session is resumed.
8. **Context sent once.** The system prompt is built when the session starts; each turn
   carries only the context blocks that changed. Essential memories (up to 8 KiB) are a local
   read; the rest is a search tool. Compaction at 80 % of the window, and early for large
   idle threads before the prompt cache expires.
9. **Streaming written in batches** every 100–500 ms or 8 KiB, to the database first and then
   to the UI, off the critical path.
10. **Unattended work runs in the backend.** Routines tick every 60 s and enter as mailbox
    deliveries; webhooks and Slack/Discord/Telegram arrive through the signaling service and
    wake a sleeping hosted server.
11. **Recovery and updates.** On boot, half-finished deliveries are reconciled against the
    engine's own history and only idempotent work is requeued. Servers install updates after
    5 idle minutes with no work running. Clients negotiate a protocol version and capabilities.

## What Mycellios keeps that the reference app does not need

- **Credits and the network.** Paid model calls are quoted, held and settled by a trusted
  server; Mycellios credentials and account keys never reach a PC.
- **A shared multi-tenant cloud.** Micos answer from phone and web with no PC on, server
  computers run for users without hardware, and Spaces share Micos with members.
- **Existing contracts.** Durable transcript, run leases, segment fencing, approvals,
  privacy rules and every product behavior already specified in `src/agent/AGENTS.md`.

Many product behaviors already follow the reference app (memory review cadence, Mico
messaging and groups, side tasks, natural style, engine idle reuse, MCP list TTL). What
differs is the **architecture**: every turn is prepared by the shared worker and relayed to
the PC, so a This PC turn crosses the internet several times before its first token.

## Target architecture

**A Mico's turn runs in its home runtime.** The home runtime is the Desktop app for a This PC
Mico and the computer's runtime for a server computer Mico. The cloud keeps accounts, the
authoritative event log, Credits, sync, wake-ups and everything a PC cannot be trusted with.

| Reference app piece | Mycellios today | Target |
|---|---|---|
| Backend in the app process | Shared worker prepares every turn | Desktop home runtime prepares and runs This PC turns; the worker keeps cloud and offline turns |
| Event log + projections in SQLite | PostgreSQL in the cloud | Cloud stays authoritative; the home runtime keeps a local projection of its own Micos (threads, recent messages, memories, tool manifest) synced by sequence |
| Mailbox, lanes, steering | Runs, `claimMicoRun` lanes, steering rows | Same model, admitted by the cloud in one quick write; the home runtime drains its lanes |
| Warm engines | Pi runtime kept; Codex/Claude Code idle 5 min | Start on app open and on chat open; idle 30 min; one live session per conversation |
| Tool fingerprint | MCP list TTL, built tools rebuilt per turn | Fingerprint of Mico settings, connections, MCP revisions and environment; reuse the built tool set and the engine session while it matches |
| Context deltas | Full instructions and history every turn | System prompt per session; per-turn blocks only when their digest changes |
| Local memory read | Several reads plus remote personal memory | Essential notes from the local projection; remote memory only as a tool or a late, bounded input |
| Direct client ↔ backend (WebRTC) | Every hop through the API relay | Phase 5: phone/web to the home runtime over a direct channel when it is online; the relay remains the fallback |
| Streaming batches | Model batches relayed through the worker | Model stream from the API gateway straight to the home runtime; transcript written in batches |
| Boot recovery, idle updates | Segment receipts, manual update guards | Unchanged rules, applied by the home runtime |

## Credentials and billing (the one deliberate difference)

- **Engines with the PC's own sign-in** (Codex, Claude Code, OpenCode, local models): the model
  call already happens on the PC. The home runtime calls them directly, as the reference app.
- **Pi with Mycellios Credits or account keys**: the home runtime opens one authenticated
  stream to the API model gateway with a run-scoped, short-lived token (like the existing
  ephemeral token for owned Desktop shell commands). The API keeps the key, quotes, holds,
  settles and tags usage to the run. The PC never sees a key and never reports usage.

## Phases

### Phase 0: stop waiting on slow sources (built, not deployed)

- Composio tool lists reused 10 minutes per user and exact connected-account set.
- The PC's environment answer reused up to 5 minutes when the fresh one is not back in
  300 ms; a failure forgets it.
- Personal memory backoff doubles on consecutive failures up to 60 minutes.

Target: preparation 1–3 s, first response ~7–9 s.

### Phase 1: start on the PC first

Admit the run and dispatch `agentRun` at once; the PC opens its runtime while the worker
finishes. Recall, connectors and the environment become late inputs with a short deadline
that join the next model call instead of blocking the first. Model resolution stops waiting
for recall. Target: first response ≈ queue + model latency + ~1 s (~5–6 s).

### Phase 2: warm sessions and context deltas

One live session per open conversation in the home runtime (bounded pool, 30 minutes idle),
keyed by thread, `contextStartSeq`, compaction generation and last sequence. The cloud sends
the new message and the context blocks whose digest changed. Engines start on app open and
chat open. Tool fingerprint reuse. Any delete, edit, reset, branch, compaction or account
change invalidates (the events that already invalidate summaries, checkpoints and native
session reuse). Target: ~4–5 s.

### Phase 3: model stream to the home runtime

The run-scoped gateway stream above, replacing the worker-relayed model batches. Target:
first token ≈ provider latency (~2–4 s total), as the reference app.

### Phase 4: the home runtime drains its own lanes

The Desktop keeps a local projection of its Micos and runs their turns end to end: admission
is one cloud write (idempotent, as today's send), then the home runtime prepares, runs,
streams and writes results back in batches. The worker only takes This PC turns when the PC
is offline (today's fallback rules). Approvals, routines and Mico messaging enter the same
lanes. Reconnects resume by sequence instead of failing the turn (`desktop_disconnected`).

### Phase 5: direct device channel

Phone and web reach an online home runtime over a direct encrypted channel (signed ticket
from the API, signaling only through the cloud, TURN fallback), with numbered,
permission-filtered events and resync. The API relay stays the fallback and the cloud copy
stays authoritative.

### Phase 6: server computers as home runtimes

Run the same home runtime headless on server computers, so Docker Micos get the same warm
path. Sleep and wake rules follow existing routine and webhook ingress.

## Invariants (every phase)

- The cloud event log is authoritative; the home runtime's projection is a cache that falls
  back to a full read on any sequence, digest or generation mismatch.
- No replay of uncertain work; segment fencing and receipts unchanged.
- Keys and endpoints never reach the PC; Credits are settled only by the cloud.
- The PC still checks its own consents; approvals keep their current flow.
- Every step is negotiated in `account` registration; older Desktops and APIs keep today's
  protocol.

## Risks

- **Two copies of state.** Mitigated by sequence-checked projections and cloud authority.
- **Token scope.** Bound to run, segment, model and a ceiling; expires with the lease;
  refused after revocation, account change or a new binding.
- **Several PCs online.** Only the PC the ownership rules select is the home runtime.
- **Scope.** Phases 4–6 are a large migration; each must ship behind its capability flag and
  be measured before the next.

## Verification

- Per phase: `run.first_response_ms` p50/p90 and `run.prepare_stages` on the same Mico,
  before and after, plus relay operation counts.
- Phase 2: invalidation tests for every invalidating event.
- Phase 3: billing parity against the worker path on isolated PostgreSQL; revoked and
  expired token refusal.
- Phase 4: crash and reconnect recovery without duplicate effects.
- Physical: an installed Desktop on Windows, cold and warm turns; a phone on mobile data for
  phase 5.
