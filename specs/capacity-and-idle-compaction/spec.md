# Capacity, idle compaction and incremental runtime upgrades

Status: built locally (roadmap phase F2b: track 2 items 3–5 and track 1 item 6 in
`specs/roadmap/spec.md`). The hosted Agent image opts into idle compaction for managed Muse only. Self-hosted defaults are unchanged except
the dispatch order and the Desktop setup bound, both described below.

## 1. Proactive compaction of large idle threads

Problem: a long Pi conversation that goes quiet keeps its whole history. When the person
returns after the provider prompt cache has expired, the next turn pays a full cache write
and the latency of the whole prefix.

Design: when a Pi turn finishes and no automatic compaction batch is due, the executor
(re)schedules `history.compact` with `idle: true` and the thread's snapshot (`generation`,
`nextSeq`, `cursor`) under its own key `history.compact.idle:<thread>`, due after the idle
delay. Every later turn replaces that job with a fresh snapshot, so only a thread that stays
idle for the whole delay compacts. The separate key never delays or replaces a due automatic
or manual compaction.

When it runs, `compactIdleHistory`:

1. rechecks the snapshot (same `nextMessageSeq`, cursor and generation; not archived,
   deleted or external; no active run; no unclaimed queued message);
2. estimates the tokens the next turn would send (local summary plus the messages after
   it, or the legacy window) and stops below the threshold;
3. runs the existing manual compaction path: the same guards again before summarizing and
   in the compare-and-set that saves the summary, eight recent messages kept verbatim, a
   bounded summary (2048 output tokens), usage recorded as `compaction` like every other
   compaction, Pi Micos only, no export to semantic memory.

It serves every context policy (like a manual summary), one attempt per idle period.

Configuration (worker):

| Variable | Default | Meaning |
|---|---|---|
| `MYCELLIOS_PROACTIVE_COMPACTION` | off | `muse` for managed Muse only, `1` or `true` for all eligible Pi chats |
| `MYCELLIOS_PROACTIVE_COMPACTION_IDLE_MINUTES` | 4 | idle delay, clamped to 4–50 |
| `MYCELLIOS_PROACTIVE_COMPACTION_MIN_TOKENS` | 24000 | Muse uses 15600 (65%) unless an explicit minimum is set. Floor 4000 |

The delay follows the provider prompt cache: 4 minutes sits inside the short (5 minute)
cache; deployments that request one-hour retention can use up to 50 minutes. A person who
returns within the delay keeps the warm cache; one who returns later sends a compacted
prompt. Logged as `history.compact.idle` with the estimated tokens.

Not done: the summary call does not reuse the turn's cached prefix (it sends the transcript
as its own prompt, as manual compaction does). Measure `model.usage` for `compaction` before
widening the threshold.

## 2. Memory-bounded concurrency

Worker: direct run dispatch already admits runs by memory, not by count
(`RunExecutionHost`, `run.admission_wait` / `run.admission_resumed`). The free-memory floor
was fixed at the attachment buffer (40 MB). `MYCELLIOS_RUN_ADMISSION_MIN_FREE_MB` now raises
it, for example to what one typical turn grows by, so a claim stays queued instead of pushing
the container into the OOM killer. It never drops below the attachment buffer; with no
resident run a run is still admitted (no deadlock on memory that is not reclaimed yet). The
Graphile concurrency still bounds legacy queue deliveries.

Desktop: `NativeProcessSlots` (default 6 CLI processes per PC) also holds a free slot while
free memory is below `MYCELLIOS_NATIVE_MIN_FREE_MB` (default 1024 on Windows and Linux; off
on macOS, where `os.freemem()` excludes reclaimable cache) and another turn still runs. The
turn shows "Waiting for this PC: it is low on free memory…", keeps its place in line, starts
when a turn finishes or a one-second recheck sees memory free, and leaves the line if
stopped. `native.process_memory_wait` and `native.process_memory_resumed` log each hold once.

## 3. Per-account fairness and scaling

Every dispatch scan offers runnable turns round-robin by account (`runs.userId`, the paying
owner), accounts already at their share of live turns (`MYCELLIOS_ACCOUNT_RUN_SHARE`,
default 8, `0` turns fairness off) last. While memory admission is declining runs, an account
at its share also yields: its new turns stay queued for a later scan while another account
has a turn to try, so freed capacity goes there first. With capacity to spare, or with nobody
else waiting, nothing is held. Resumptions always keep their place. `claimMicoRun` and its
lanes are unchanged; the share is soft across worker processes (each counts live leases with
one grouped query, only when two or more accounts are runnable in the batch).
`run.fair_share_hold` / `run.fair_share_released` log each hold once per lane.

Scaling rule for operators (`src/agent/docs/run-execution.md`): `run.pickup_ms` on
`run.execution_started` is the time from run creation to its claim. Add a worker replica
when its p90 for interactive turns stays above 1 s for 15 minutes while
`run.admission_wait` or `run.fair_share_hold` appear; remove one when p90 stays under
300 ms for an hour with no admission waits. When the waits report `heap` pressure, raise the
Node heap limit or the container's memory first. No infrastructure is changed here.

## 4. Incremental runtime MSI upgrades

`scripts/build-node-msi.mjs` now schedules `MajorUpgrade` with
`Schedule="afterInstallExecute"`: the new product installs over the old one and Windows
Installer removes only the components the old product had and the new one lacks. Component
rules hold because each file is its own component whose GUID derives from its path only and
whose key path is the file. light keeps the default `MsiFileHash` table (never `-sh`), so an
unversioned file with the same hash is not rewritten. `REINSTALLMODE=demus` rewrites every
versioned file whose installed version differs from or equals the package's, so a rebuilt
binary that keeps its version (the .NET job broker defaults to 1.0.0.0) or a rolled-back
dependency is never left stale. Desktop's setup bound drops from 90 to 45 minutes (reason in
`INSTALL_TIMEOUT_MS`).

## Verification

- Agent: `history-compaction-idle`, `history-compaction`, `background-job-handlers`,
  `run-fair-share`, `run-wakeup`, `wakeup-graphile-host`, `native-process-slots`,
  `contribution-runtime` (Desktop); adapters, adapter-kit and Desktop typechecks.
- Root: `tests/node-msi-source.test.ts`.
- Needs a real environment: build the MSI with WiX on Windows, then upgrade a PC that runs
  the previous runtime and confirm the duration, that unchanged files keep their timestamps,
  that changed and versioned files are replaced, that removed files disappear and that the
  service and identity survive. Turn proactive compaction on in a staging worker and compare
  `model.usage` and `run.first_response_ms` for returning conversations.
