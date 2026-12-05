# Mycellios Agent roadmap: the best of both

Status: living plan, updated as items move. Started 2026-11-28.

Goal: keep what the reference app (a desktop agent app used as a behavior reference only; its
code is PolyForm Noncommercial and nothing is copied) does best, keep what Mycellios does better,
and close the gaps. Detailed designs live in the linked specs; this file is the single list.

Status legend: **done (local)** built and tested on a working copy, not deployed ·
**ready** waits only for upload · **next** · **planned** · **parked** (decided not now).

## 1. Where we stand (verified against the reference app's code)

Mycellios ahead:
- Managed model access paid with Credits, and the contribution network to earn them (the
  reference app sells media credits only; models need the user's own subscriptions or keys).
- Phone and web with the PC off, nothing to set up (the reference app needs a paid hosted
  server per user for that).
- Automatic cloud backup and sync (the reference app has manual transfer and export only).
- Memory: semantic recall, personal memory providers and automatic review (the reference app
  has keyword search over SQLite FTS5).
- Native iMessage through Sendblue.

On par: iOS/Android/web clients, push, teams with roles and per-agent permissions, OAuth
integration catalogs, Slack/Telegram/WhatsApp, steering into a running turn, local models,
browser and computer control, local dictation and realtime voice, routines and webhooks.

Reference app ahead:
- Speed: warm engine sessions and a stable context in a long-lived process.
- OS sandbox for agent commands (own on macOS; engine sandboxes elsewhere). Ours run with the
  OS user's full permissions.
- More engines through ACP (Gemini, Cursor, Kimi and others), Discord, Apple Watch and Live
  Activities, password manager integration.
- Direct encrypted device-to-device channel (WebRTC, cloud only for signaling).
- One-command self-hosted server, and moving a whole instance to another server.
- Updates that wait for idle with no work running.

## 1b. Target design: three modes, one speed strategy

Each Mico picks where it lives. Every mode follows the same rule: keep state warm and never make
a turn wait for a slow source when a recent answer exists.

| | Cloud | This PC | Private |
|---|---|---|---|
| Conversations stored | cloud | cloud | PC only, encrypted |
| Turn prepared by | cloud, warm | cloud, warm | PC |
| Tools run on | server computer | the PC | the PC |
| Model path | cloud → provider | cloud → provider, streamed to the PC | PC → provider, or local model |
| Works with the PC off | yes | work that needs no PC; the rest waits for it (`specs/pc-away-work`) | no |
| Offline | no | no | yes, with local models |
| First token target (warm) | ~2–3 s | ~2–4 s | ~1–3 s |

How a choice is shown: Cloud versus This PC is the Mico's computer assignment (as today);
Private is one switch per Mico that states its trade-offs. Moving content between modes is
always an explicit, confirmed transfer.

### Speed layers

| Layer | Applies to | What it keeps warm | State |
|---|---|---|---|
| L1 Warm turn context | Cloud, This PC | per thread, 30 min: history window, compaction state, memory notes; reads only newer or changed rows | history rows, memory notes, opened secrets, model resolution, bounded recall and overlapped post-tool reads done (local, `specs/warm-turn-context`); built tools and instructions measured (`run.warm_tools`, `run.warm_instructions`), not kept: discovery is warm in L2 and the rest is per-run |
| L2 No waiting on slow sources | Cloud, This PC | Composio lists, the PC's environment, external memory: last known answer, refreshed behind the turn | done (local) |
| L3 Model prompt cache | all Pi turns | stable system prompt and history reused between turns; only the new message is processed | done (local) |
| L4 Warm engines | This PC, Private | Codex and Claude Code idle 30 min; session opened as soon as the turn is claimed | idle 30 min and early open (`agentWarm`) done (local) |
| L5 Fast, fair queue | Cloud, This PC | turn starts in < 300 ms; per-account fairness; workers scale on demand | parallel claim reads and per-account fairness done (local); worker scaling is an operator rule |
| L6 Survive cuts | This PC | resume after a lost PC channel or a deploy instead of failing | done (local), specs/desktop-relay-resume |
| L7 Local session pool | Private | live session and context per conversation on the PC; nothing to fetch | planned (track 4) |

### A message, step by step

**Cloud / This PC (target):**
1. The client sends; the cloud stores the message and admits the run in one write.
2. The run is claimed at once (L5); for This PC the cloud tells the PC to open its session (L4).
3. The worker takes the thread's warm context (L1) and adds only the new message; late inputs
   (recall, connectors, the PC's environment) come from L2 or join the next model call.
4. The model call reuses the cached prefix (L3); the reply streams to every open device.
5. Tools run on the server computer (Cloud) or the PC (This PC); a cut resumes (L6).
6. The cloud writes the transcript, settles Credits and notifies other devices.

**Private (target):**
1. The desktop app stores the message in its encrypted store and queues it in the Mico's lane.
2. The pooled session (L7) already holds the context; the engine is open (L4).
3. The model is the PC's own engine sign-in, a local model, or the user's key from the OS
   keychain; nothing reaches the Mycellios cloud unless the user chose Credits.
4. Tools run on the PC inside the OS sandbox (track 3); the reply is written locally.

Not done on purpose: preparing Cloud and This PC turns on the PC. It costs months and a second
code path for a gain that L1–L6 mostly deliver (see section 11).

## 1c. Implementation phases

Every phase ships as several small pull requests behind capability flags, keeps older Desktops
and APIs working, and ends with a measurement or acceptance gate before the next one starts.
Estimates are rough working time, not calendar promises.

| Phase | Delivers | Depends on | Gate | Estimate |
|---|---|---|---|---|
| F0 Ship and measure | Section 2 in one PR; Nucleus deploy; Desktop release with the new runtime MSI pin | — | one day of `run.first_response_ms`, stages and `model.usage`; Windows contribution on a clean PC | 1–2 days |
| F1 Warm speed | L1 warm turn context (history, tools, instructions, model resolution, essential notes; rebuilt after deploys), bounded recall, fast claim, early PC session open, thinking defaults | F0 | benchmark p50 ≤ 3 s warm, ≤ 6 s cold | 1–2 weeks |
| F2 Reliability | relay that survives deploys, resume after a lost PC channel, proactive compaction, memory-bounded concurrency, per-account fairness and worker scaling, fast runtime MSI upgrades | F0 (overlaps F1) | kill channel mid-turn and mid-tool with no lost or duplicated work; deploy during a turn | 1–2 weeks |
| F3 Security | sandbox spec; macOS profile, Windows restricted token in the Job Object, Linux namespaces; engine sandboxes; password manager integration | — (parallel to F1–F2) | escape attempts blocked; normal workspace work unchanged | 2–3 weeks |
| F4 Private Mico | encrypted local store, local lane and session pool (L7), chat on the local store, own engines / local models / keychain keys, encrypted export, confirmed moves between modes | F2 (concurrency), F3 (sandbox) | content never reaches the cloud (traffic check); works offline with a local model | 3–5 weeks |
| F5 Reach | direct end-to-end channel phone/web ↔ PC, more ACP engines, Discord, account and Mico transfer between cloud, PC and self-hosted, light self-hosted server, Apple Watch and Live Activities | F4 (private from the phone) | Private Mico from the phone on mobile data with the PC on | 4–8 weeks |
| Side track: contribution | GPU phases 2–3, macOS development contribution, power levels end to end | F0 | real GPU work measured on each supported device | in parallel |

Order of work: F0 → F1 (with F2 and F3 in parallel) → F4 → F5.

## 2. Done today, waiting to be uploaded (ready)

Speed (`specs/local-first-turns/spec.md`):
- Composio tool lists cached per user and connected accounts (10 min fresh, 20 min stale
  while refreshing behind the turn).
- The PC's environment answer reused up to 30 min when the fresh one is late (it hit the 5 s
  timeout on about half of the turns).
- Personal memory backoff doubles on repeated failures up to 60 min.
- Prompt cache fixed: memory notes, tickets and recalled memory moved out of the instructions
  and the start of the history into the turn's message; one cache mark at the end of the stable
  history; system prompt stable across turns.
- Codex and Claude Code idle processes kept 30 min (was 5).
- New measurements: `model.usage` (cache read/write tokens), `run.pickup_ms`,
  `run.claim_stages`.

Contribution (`specs/contribution-gpu-autosetup/spec.md`):
- Windows repair of a kept identity whose program or service is missing (resume, never a new
  identity); clear error codes from the elevated installer; installer runs the MSI when the
  service host or job broker is missing.
- New runtime MSI published with the service host and job broker
  (`desktop-runtime-97ccce7e…`); Desktop release pin updated in `desktop-windows-release.yml`.
- Wallet card redesign, connecting/installing states, power levels (needs the Agent API
  deployed), device indicator, setup timeout raised to 90 min.

Interface:
- Dictation on Desktop downloads the local model on first use with progress.
- Routine "Open" and conversation links switch in place without a reload.
- Welcome screen centered; localized copy; Mico idle animation; preview sign-in fixes.

## 3. Ship and verify (next)

1. One pull request with section 2 and a changelog note; CI; merge; deploy through Nucleus.
2. Measure one day: first token p50/p90, preparation stages, claim stages, cache hit rate.
3. Confirm Windows contribution on a clean PC with the new MSI pin and a Desktop release.

## 4. Track 1: speed for every Mico (planned)

Targets: first visible token p50 ≤ 3 s, p90 ≤ 6 s for a short message to a warm Mico; ≤ 6 s
cold. A reproducible benchmark (same short prompt, cold and warm, every mode) runs before and
after each step, and against the reference app on the same PC when installed.

1. Warm turn context in the worker: per thread, 30 min, history window, compaction state and
   memory notes; read only newer or changed rows; invalidate on delete, edit, reset, branch,
   compaction and account change. Rebuild active conversations after a deploy. **Done (local)**,
   `specs/warm-turn-context/spec.md`. Built tools and stable instructions are measured per turn
   (`run.warm_tools`, `run.warm_instructions`) but not kept: the slow part, discovery (0.9–3.8 s,
   Composio), is already warm in L2, the tool objects are bound to their run, and the provider
   caches the stable instructions (L3). The reads after the tools now overlap recall.
   Measured stages after the slow sources were fixed: `loaded` 0.2–0.7 s, `recall` 0.4–1.5 s,
   model resolution 0.4–1.5 s, the rest ~0.1 s.
   - **Model resolution in the warm context:** opened secrets, billing switch and catalog kept
     warm; the key resolves while recall runs. **Done (local).**
   - **Memory without the wait, keeping our better memory:** notes (essential first) come from the
     warm context with a row-version check; semantic and personal recall get a ~300 ms deadline,
     with search kept as a tool. **Done (local).**
2. Faster claim path guided by `run.claim_stages` (parallel reads, fewer writes before start).
3. Earlier PC start: open the PC session as soon as the run is claimed.
4. Model: verify cache hits; default thinking for short chat turns reviewed and kept at `medium`
   (never high implicitly) until `model.usage` shows reasoning dominating first-token time
   (`specs/warm-turn-context/spec.md`).
5. Tool definitions: a core set shown directly and the rest behind search, only if cold calls
   still dominate (105 built-in tools, ~28k tokens today).
6. Shared capacity: per-account fairness when claiming runs; scale workers on `run.pickup_ms`.
   **Done (local)**: `specs/capacity-and-idle-compaction/spec.md`.

## 5. Track 2: reliability (planned)

1. Relay survives deploys (handoff without 502s; in-flight turns finish on the old process).
   **Done (local)** in `specs/desktop-relay-resume/spec.md`: a restart hands resumable runs to
   the next API process, which re-admits them from the worker and the PC; drain unchanged.
2. Resume a turn after a lost PC channel instead of `desktop_disconnected` (lease grace,
   resume by sequence, no replay). **Done (local)**, same spec; needs an installed-Desktop
   network cut and a real deploy to qualify.
3. Proactive compaction of large idle threads before the prompt cache expires.
4. Turn concurrency bounded by available memory (worker and Desktop), queue held instead of
   failing.
5. Faster runtime upgrades: MSI `MajorUpgrade` scheduled after install with file hashes so an
   upgrade replaces only changed files (today ~30 min); lower the Desktop setup limit again.

Items 3–5 are **done (local)**: `specs/capacity-and-idle-compaction/spec.md` (proactive
compaction behind `MYCELLIOS_PROACTIVE_COMPACTION`; the MSI upgrade needs a physical Windows check).

## 6. Track 3: security (phase 1 done (local), behind a flag; `specs/agent-command-sandbox/spec.md`)

1. OS sandbox for agent commands on the PC: macOS `sandbox-exec` profile; Windows low-integrity
   token in the existing Job Object with Low-labeled writable folders; Linux bubblewrap with a
   visible fallback warning. Writes limited to the Mico's workspace and granted folders; network
   per turn policy, enforced on macOS and Linux; Windows cannot enforce it without an
   administrator, so a command that must run without network is refused there (done (local)).
   Per-PC owner setting behind `MYCELLIOS_COMMAND_SANDBOX`, off by default, with switches in
   Settings → Computer (done (local)). Windows qualified on a development PC; macOS and Linux
   need a physical run; Git Bash cannot run sandboxed on Windows (PowerShell instead).
2. Engines' own sandboxes: Codex already runs with its read-only, no-network permission profile;
   Claude Code gets its sandbox settings behind the flag. Both keep their command tools disabled.
3. Password managers: 1Password/Bitwarden CLI adapter with per-item owner approval and
   redaction forms, the `password_search`/`password_use` tools (This PC, owner's own turns,
   separate opt-in), the native Desktop prompt for every use, the native Bitwarden unlock
   prompt (session in main memory only, at most 30 minutes) and the Open 1Password guidance are
   done (local). Next: qualification in the installed app with real accounts.

## 7. Track 4: Private Mico (non-physical scope done (local); `specs/private-mico/spec.md`)

One switch per Mico: "Private: everything stays on this PC".
- Done (local): encrypted local store (OS keychain key), local lane and session pool, chat on
  the local store with attachments copied into the Mico's folder, a roster entry beside cloud
  Micos, engines on the PC's own sign-in, local models or the user's keychain keys, local stdio
  MCP servers enabled per Mico, `shell` through the OS command sandbox, encrypted export and
  confirmed moves between Cloud and Private.
- Revoking computer access keeps Private Micos for the same signed-in account; sign-out and
  another account delete them.
- Credits (done, local): per-Mico consent in a native dialog, then each model call goes
  through `POST /api/desktop-relay/private-model` on the hosted Credits path (hold,
  settlement, no retries, no conversation or run rows, per-account rate limit). Older servers
  answer 404 and Desktop keeps its refusal. A real Credit turn on a funded deployment is next.
- Fixed scope: no cloud connectors, Space sharing, push or cloud routines.
- Next: physical qualification (packaged `node:sqlite`, keychains, real turns, traffic check)
  and Private Micos from the phone (F5).

## 8. Track 5: reach and parity (planned)

1. Direct end-to-end encrypted phone/web ↔ PC channel (signed ticket, cloud signaling only,
   relay fallback), so Private Micos work from the phone while the PC is on. Phase D1 done
   (local, flags off): `specs/direct-device-channel/spec.md`; physical NAT/mobile-data
   qualification pending.
2. More engines through ACP: Gemini CLI, Cursor, Kimi and others, with per-engine adaptations.
   Gemini CLI, Cursor and Kimi Code done (local, `specs/native-engines/spec.md` phase 5a);
   registry installs of verifiable distributions (npm, `.tar.gz`, `.zip`, bare programs) with
   updates, ACP sign-in and model lists done (local, 5b). A physical sign-in/install remains.
3. Discord as a messaging platform. Done (local): the deployment's bot from `DISCORD_BOT_TOKEN`
   (`specs/discord-messaging/spec.md`) and people's own bots behind `DISCORD_INSTALLS_ENABLED`
   (`specs/agent-discord-channel/spec.md`): Interactions `/ask`, then phase 2 with gateway DMs and
   @-mentions, `/link`, `/new`, `/stop`, channel names and the Expo settings. Real Discord
   acceptance and reading connected chats remain.
4. Move a Mico or a whole account between modes and servers (cloud ↔ private ↔ self-hosted).
   **done (local)** for cloud ↔ self-hosted: passphrase-sealed, owner-only, idempotent
   `transfer.*` with Settings → Transfer (`specs/mico-transfer/spec.md`); Private uses the same
   file once track 4 lands.
5. Light self-hosted server (minimal install) in addition to the full stack. **done (local)**:
   single process with embedded PostgreSQL, one owner, `docker-compose.light.yml`
   (`specs/light-self-host/spec.md`); the container is not yet run.
6. Apple Watch and Live Activities. **done (local), behind `MYCELLIOS_APPLE_COMPANIONS=1`**:
   widget, watch app, native module, APNs payloads, encrypted session-bound activity and
   push-to-start tokens, the run lifecycle hook with a durable outbox, the owner's previews
   setting on the phone, and answers to ordinary waiting questions from the Lock Screen or watch
   (labels only with previews) (`specs/apple-live-activities/spec.md`); needs the migration applied, an
   APNs key, an EAS build and devices.

## 8b. Track 6: work while the home PC is away (phase 0 done, phase 1 in progress)

`specs/pc-away-work/spec.md`, decided 2026-12-05. A This PC Mico's work waits for its home PC
instead of failing or moving to a server workspace without its files, and the same rule applies
whatever the owner's other PCs are doing. Pi Micos start on the server and pause only at the
first step that needs the PC. Missed routine times coalesce into one late run that reports them.
Alerts come only when a PC stays away longer than usual. Desktop can keep the PC awake and wake
it for its routines. Phases 0–5 are in the spec; phase 0 (one "Needs you" row per PC away
for a day) is done. Phase 1 is in progress: unattended work already waits for its PC, is
released when it returns, coalesces and reports the missed times.

## 9. Contribution follow-ups (in progress)

1. Phases 2 and 3 of `specs/contribution-gpu-autosetup/spec.md`: adapter ranking is on;
   the DirectML fallback and the ROCm/DirectML choice are behind an administrator
   rollout until physically qualified; Linux CUDA has its code path but no pinned
   artifacts; new nodes start at Medium. Staged setup progress (`DesktopRuntimeStatus.setup`,
   percent only when measured) and a single administrator prompt for setup and repair are
   implemented and covered by tests; physical Windows/Mac runs are pending. Updater-driven
   upgrades (phase 3 item 5): the sidebar's owner consent for verified updates replaces the
   package hop on installs with the signed updater; it activates after the owner's stable
   key ceremony and release setup (node-runtime-auto-update "Activation"), and Linux/macOS
   wait for the supervisor under systemd/launchd.
2. Native contribution on macOS development builds (component descriptor and PKG path)
   and macOS repair of a kept identity: implemented, physical Mac verification pending.
3. Power levels end to end: command contract, coordinator queue, node applicator and
   the pending/applied/refused states in the sidebar are covered by tests; a live check
   waits for the Agent API deployment.

## 10. Housekeeping

- Root `npm run typecheck` after the `src/contracts/desktop-runtime.ts` change.
- Clean up ~26 GB of test models and the old `local-models-phase1` worktree (ask first).
- Mac development copy at `~/dev/mycellios-local-first` (keep or remove after testing).

## 11. Parked

- Running ordinary This PC Micos fully on the PC (home runtime for all Micos): months of work and
  two code paths; revisit only if measurements after track 1 show the relay hop or cloud
  preparation still dominate.
- Per-user hosted runtimes replacing the shared cloud.

## Related specs

`specs/local-first-turns/spec.md` · `specs/warm-turn-context/spec.md` · `specs/home-runtime/spec.md` ·
`specs/turn-preparation/spec.md` · `specs/desktop-agent-channel/spec.md` ·
`specs/contribution-gpu-autosetup/spec.md` · `specs/agent-command-sandbox/spec.md` ·
`specs/mico-transfer/spec.md` · `specs/light-self-host/spec.md` · `specs/apple-live-activities/spec.md` ·
`specs/pc-away-work/spec.md`
