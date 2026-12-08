# Work for a Mico whose PC is away

Status: decided 2026-12-05; phases 0 and 1 done (waiting, release, coalescing, the missed-run
note, `whenPcAway`, the event bound, the roster state, "Needs you" for waiting work, the
`pc_away` push at 24 h and `whenLimitReached`); phase 2 done (unattended Pi turns start on
the server and pause at their first computer call, as does a native turn's backup answer);
phase 5 done (the person's own Pi turns
start on the server and wait visibly in the chat; native and PC-model turns wait, with the
composer notice and the one-message backup); phase 3 done (presence with reasons, its
history, the learned absences of the `pc_away` push and of "Needs you", and the Devices
panel); phase 4 built
(keep awake in Settings → Computer and in the routine editor, the quit warning and wake timers
on Windows and macOS); a real wake on physical PCs is not yet qualified.
Builds on `specs/desktop-mico-ownership/spec.md`
(home PC) and changes what happens to a This PC Mico's work while that home is away.

## Problem

A This PC Mico lives on its home PC. When that PC is asleep, closed or switched off, the
fate of its unattended work depends on things that have nothing to do with the work
(verified on main, 2026-12-05):

- Another of the owner's PCs online: the relay probe answers `unresolved` with
  `homeOffline`, and every turn fails with `DESKTOP_HOME_OFFLINE_ERROR`
  (`packages/adapters/src/desktop-agent-runtime.ts`). A routine that runs every 30 minutes
  fails, and notifies, every 30 minutes.
- No PC online: `selectRunCloudWorkspace` (`packages/adapters/src/offline-cloud-workspace.ts`)
  pins a server workspace that does not hold the PC's files. A native-engine Mico without
  the server grant switches to its saved Pi model or the account's main model
  (`piFallback`), which may spend Credits where the PC used the owner's subscription.
  Without a server sandbox, or for a turn bound to the PC, it fails with "Your Desktop is
  offline".
- Nothing waits for the PC: no retry, the miss is not counted (`runs.missedReason` covers
  only a stopped server and a busy earlier run), and the next time fires as usual.
- The server cannot tell when a PC left or came back. Presence lives only in the API
  process (90 s lease, `packages/adapters/src/desktop-relay.ts`); `desktop_devices.lastSeenAt`
  is written at most every 15 minutes and no transition is recorded. "Needs you"
  (`computer.homeAlerts`) therefore works only while another PC is online, and it lists
  every Mico of the away PC, idle ones included, so switching a PC off fills the list
  with "Move" rows.

## Goals

1. A Mico works where it lives. Nothing moves, and nothing switches to the cloud, behind
   the owner's back.
2. No work is lost. What needs the PC waits for it, coalesced, and says what was missed.
3. Work that does not need the PC is not held back by it.
4. The owner is told only when they need to act.
5. The PC stays available for its routines when the owner allows it.
6. No files are stored on the server; the cost stays near zero for free accounts.

## Reference behavior

The reference app (behavior reference only; its code is PolyForm Noncommercial and
nothing is copied) keeps every agent on one host and never fails over. Work with the
computer off needs an explicit move to a hosted server. A computer that slept runs each
overdue routine once on wake, after the network is back. A routine missed while the app
was closed follows its own policy, "Skip" (default for recurring routines) or "Run once
when the app opens" (default for one-time routines). Misses are one history row ("3
skipped: did not run at the scheduled time"), and the next run gets a note telling the
agent to open its answer with how many runs did not happen, why, and what to change.
Missed runs never notify; failures always do. Prevention: "Keep this computer awake"
while plugged in (off by default, separate battery switch), a quit guard while agents
work, and planned updates never counted as misses. Its routines also choose what to do at
a usage limit: wait for the reset or skip.

Scheduler precedents agree: launchd, systemd `Persistent=true`, Windows `StartWhenAvailable`,
anacron and Kubernetes run at most one catch-up for the most recent missed time; GitHub
self-hosted runners keep a job queued until a matching runner returns.

Mycellios has one advantage the reference app does not: its server is always on and owns
the schedule, so work can wait for the PC whether it slept or was closed, events can be
kept, and work that needs no PC can still run.

## Decision

### 1. One rule, whatever the other PCs are doing

A This PC Mico's work belongs to its home PC. Whether another of the owner's PCs is online
never changes the outcome, and the offline cloud workspace is no longer used for This PC
Micos (Team, isolated and server computers keep their current behavior). Moving a Mico
stays explicit (`computer.moveHome`, Desktop `move: 1`), and the move dialog states that
the Mico's files stay on the old PC.

### 2. Unattended work

Unattended work is routine runs (timer, webhook and event), Mico-to-Mico messages, task
reports and work returns.

**Pi Micos** (engine `pi`; their model is already served from the cloud):

- A fresh turn whose home is away starts on the server with the Mico's normal model
  selection, memory, connectors and Credit policy, and no workspace. Its computer stays
  the home PC, and computer tools (`COMPUTER_REQUIRED_TOOL_NAMES`: files, shell,
  `command_status`, page browser, screen, app control and the rest) are still offered.
  The instructions say the PC is away so the Mico can do what does not need it first.
- The first computer call while the home is away pauses the turn before any effect. It
  takes the path a PC update already uses: the turn checkpoint is saved
  (`pauseForRestart`, `saveRunTurnCheckpoint`), and the run becomes waiting for its PC.
- When the PC returns, the run continues from that checkpoint. It keeps the loop on the
  server (recorded on the run, so a resume never jumps to Desktop execution), performs the
  paused call on the PC through the relay, and the model receives a note such as "This
  step waited 7 h for MAC".

Implementation (phase 2): `checkPcAway` takes `serverStart` for a Pi Mico whose model the
server serves (never a `device` model) and records `runs.serverLoop` under the claim's lease
fence before the turn starts. That attempt keeps the PC as its computer without asking it
(no provisioning or environment read, no Desktop warm-up), and `DesktopAgentRuntime` runs
any `serverLoop` turn on its server fallback. Its instructions name the PC
(`pcAwayStartInstruction`, the name from `desktop_devices`, sanitized and at most 48
characters). Its first offered computer call saves the Pi checkpoint captured before the
call and parks the run (`pauseForAwayPc`, a new 7-day wait with `startedAt` kept), answering
the call with a terminating `pcAway: "paused"` result that the Pi runtime treats like an
approval pause; parallel calls of the same turn share that pause. A helper's call has no
turn checkpoint of its own and gets an error saying the PC is away. If the PC answers while
the turn pauses, the run is released 5 s later. A claimed paused run (`pausedForPc`) asks
for its PC: it waits again in the same wait while the PC is away, and otherwise continues
from the checkpoint with `pcStepWaitInstruction` ("The step waited 7 hours…"), which also
counts the routine times folded into it. A `serverLoop` turn that its PC answered when
claimed asks again before each offered computer call (`createPcPresenceCheck`: the relay's
presence for the home, a connected answer reused for 30 s, a relay with no answer never
taken as away). When the PC has left again, that call pauses the turn the same way (second
pause), before any effect. A routine time due while such a run waits folds
into it (`foldIntoPcPause`, `missedReason = pc_away`); pausing or deleting the routine,
Stop and the 7-day expiry cancel it and clear its saved turn.

**Native engines** (Codex, Claude Code, OpenCode, ACP agents) and device models:

- The engine exists only on the PC, so a fresh turn whose home is away does not start; the
  run waits for its PC before its first attempt.
- A routine may choose "Answer from the server" while the PC is away (`whenPcAway: backup`,
  offered for native engines with a note that it uses the Mico's saved model, else the main
  model, waits for the PC at its first step that needs it, and that Credits may apply; the
  web does not know the account's main model, so with neither model the run waits instead).
  It then runs as a Pi Mico with that model on the phase 2 server loop (done): the run
  records `serverLoop` and `pcAwayBackup` under the claim's fence, so every later attempt
  and the resume after a pause stay a Pi turn; the PC stays its computer, no server
  workspace is taken, and the chat gets one note ("MAC is away, so this turn answers with
  this Mico's saved model instead of Codex…"). The person's one-message backup (phase 5)
  takes the same route.

**Coalescing and freshness:**

- Each routine gets `whenPcAway`: `run_once` (default) or `skip`, plus `backup` for native
  Micos. `skip` records the time as missed and runs nothing: the claimed run goes back to the
  queue and is cancelled through the expiry path with "Skipped. This Mico's PC was away at
  its time.", which the routine history shows as "Skipped: its PC was away", with no chat
  line and no push. The choice governs the routine's scheduled and signed-event runs; the
  editor offers it only for This PC Micos without a separate browser.
- At most one waiting run per routine. A scheduled time that comes while one waits is
  folded into it (`missedRuns + 1`, `missedReason = pc_away`), never a second run. This
  extends `findPendingRoutineTick` (`routine-coalescing.ts`) from unstarted runs to runs
  parked at a computer call. As in the reference app, a time is skipped while the previous
  run is open.
- The released run gets a note with the scheduled time, the actual start, the count and
  the reason. It asks the Mico to open its answer with what was missed and what the owner
  could change. The routine history shows "Ran late at 11:40" and "3 skipped: PC away".
- Event routines keep one run per delivery, since each carries different data, up to 50
  waiting deliveries per routine and 7 days. A delivery beyond that is recorded as skipped
  (`pc_away`) in the routine history and starts nothing (`claimRoutineEvent`, under the
  routine row lock; test events are never refused).
- A Mico-to-Mico message or work return waits the same way; the sender's "Waiting for
  replies" shows "Waiting for MAC".
- Each routine also gets `whenLimitReached`: `wait` (default, also for null) or `skip`, the
  reference app's usage-limit policy, useful for Codex and Claude Code on the owner's
  subscription. The owner quota wait covers only turns the owner started, so routines have
  their own (`routine-limit.ts`), for their scheduled and signed-event runs only (Test and
  Run fail as before). It applies when the turn's own model hits a limit with a known reset
  within 7 days, before any reply, effect, checkpoint or helper:
  - `wait`: the run goes back to the queue under its lease fence with `wakeAt` one minute
    after the reset and `limitResetAt`, and starts again as a fresh turn. It waits once; a
    second limit fails it as before. On Desktop the restart uses the second segment
    (`nativeSignInBackup`), so the PC's receipt never replays the first one, and no backup
    model is tried on that segment. Times due meanwhile fold into the waiting run
    (`missedReason = usage_limit`) and its note asks the Mico to say what was missed.
  - `skip`: the same parked run is cancelled at once with `USAGE_LIMIT_SKIPPED_MESSAGE`
    through expireStuckRun, with no chat line and no push; if that fails it waits instead.
  The routine history shows "Waiting for the usage limit (resets …)" and "Skipped: usage
  limit reached". Pausing or deleting the routine cancels a waiting run. Stuck-work
  reconciliation counts a queued run from its `wakeAt`, so neither this wait nor the owner
  quota wait is reminded or cancelled before it wakes.

### 3. The person's own messages

- Pi: the Mico answers at once from the server and pauses at its first computer call with a
  visible state, "Waiting for MAC; continues when it is back", which Stop ends. (Done.)
  - The person's own turns (a message, a reaction, a queued message) take the phase 2 route
    while the home is away, also when another of the owner's PCs is online. With no home,
    several online PCs still ask the owner to choose its PC.
  - The pause appends `run.checkpointed` (`reason: pc_away`, the PC's name, when it began to
    wait); thread snapshots mark queued runs that wait with `waitingForPc` {name, since}.
    The chat shows the wait, still and with its time, and `run.started` ends it.
  - A person's turn that waits holds the conversation like any active turn: a new message
    steers it and is answered when it continues. Unattended work that waits never holds a
    message back.
- Native: before sending, the composer shows "MAC is away. {Mico} will answer when it is
  back." with "Answer with {backup model} this time" when a backup exists. The choice
  applies to that message only. Sent messages wait like routines. (Done.)
  - The person's turns of a native engine, and of a Pi Mico whose model lives on the PC,
    park before any attempt while the home is away (with no home, while none of the owner's
    PCs is online) and append the same `run.checkpointed`, so the chat shows the wait.
  - The notice reads the Mico's home PC every 30 s. The backup is the Mico's saved model,
    else the account's main model, as for a routine's `backup`; a model on the PC never
    stands in. The switch sends `pcAway: "backup"` with that one message and clears itself
    after the send or when the person changes chat.
  - The choice is stored on the run (`pcAwayBackup`), so every attempt of that turn keeps it.
    Choosing it while a turn of the person waits unstarted marks that turn and wakes it, and
    the new message steers it. When the server cannot serve the backup, the turn waits.

### 4. Releasing waiting work

- When an account registration opens a new session for a device (the broker had no
  current session for it), the API releases the runs waiting for that device key, or for
  any PC, by moving their `wakeAt` about 90 s ahead so the PC settles. No separate job is
  needed: each released run asks for its PC again when it is claimed and waits again if
  the PC left meanwhile, and an older worker after a rollback still respects `wakeAt`.
- An API restart makes every PC look returned. The release is idempotent and reads an
  indexed set of waiting runs, so it costs almost nothing.
- As a fallback, the job reconciler checks the PCs with waiting runs every 5 minutes, with
  one bounded probe per device (asked for its oldest run's Mico). A turn that finds its PC
  connected also releases the rest of the work waiting for it.
- Moving the Mico releases its waiting runs, which ask again and wait for the new home if
  it is away. Pausing or deleting the routine, archiving the Mico and Stop cancel them;
  deleting a conversation still needs Stop first while a run waits there. A run whose
  computer call has started on the PC never moves.

### 5. Presence the server can trust

- After the account response carries `presence: 1`, Desktop says why it leaves. `release`
  carries the reason `quit`, `update` or `sleep`; sleep is reported on the operating
  system's suspend event, as a best effort. Desktop also reports its next scheduled wake.
- The API records transitions on `desktop_devices` (`state`, `stateReason`, `stateAt`,
  `nextWakeAt`). It keeps a bounded history in `desktop_device_presence` (the last 60
  transitions per device, at most 30 days), owner/Space scoped.
- A lease that expires without a reason is `away` (crash, network, or a sleep that could
  not report).
- An update never counts as away for alerts or missed runs, like the reference app's
  planned-restart hold.
- A Devices panel lists each PC with its state, its next wake, its Micos and what waits for
  it.
- Implementation (phase 3, first part):
  - Desktop sends `quit` (explicit quit) or `update` (restart to install) with `release`.
    On suspend it sends `release` with `sleep` but keeps its connection; the API records the
    state and keeps the lease, so a PC that wakes within it carries on with its runs.
  - The API records `online` on the first registration of a PC that was not online here, and
    `offline` with the reason on a release that ends its last session (no reason from an older
    Desktop or a revocation). It records `away` when the last session's lease expires and the
    PC had not announced sleep. A relay that handed its PCs to a newer version records nothing.
  - Writes for one PC run in order, after its registry row. The row changes only when its state
    or reason does and never goes back in time; only a change adds a history row.
  - A PC that leaves while the API restarts keeps `online` until it returns. Readers therefore
    treat an `online` row whose `lastSeenAt` is older than the 15-minute registry write (plus a
    margin) as away since `lastSeenAt`.
  - `nextWakeAt` stays empty until phase 4.
- Implementation (Devices panel): `computer.devices` lists the owner's PCs in the Space (32 at
  most, online first, then by last seen) with `state` (`online` while connected here, else
  the recorded `offline` with its reason or `away`, and a stale `online` row as `away` since
  `lastSeenAt`), `since`, `lastSeenAt`, `nextWakeAt`, the Micos homed there with their waiting
  runs, and every run waiting for the PC. Settings → Computer shows it as "Your PCs",
  read-only: moving a Mico stays in that Mico's PC choice.

### 6. Notifications without noise

- Switching a PC off notifies nothing. The roster row of each affected Mico shows a clock
  with "Waiting for MAC · 3" (the roster summary gains `waitingForPc {count, deviceName}`,
  from one grouped read of the waiting runs; work and conversation states come first, and
  a Mico without a home reads "Waiting for its PC"). The routine history and the Mico's
  computer settings list the waiting items.
- `computer.homeAlerts` lists a Mico of an offline home only while its work waits for that
  home (with the `waiting` count), whether or not another of the owner's PCs is online.
  Older web clients therefore stop listing idle Micos without any change on their side.
- "Needs you" and push alert only when the owner should act. Each alert is one row and one
  notice per PC, in these cases:
  - the PC has waiting work and has been away longer than its usual absence (learned from
    its presence history: usual return plus 2 h, once at least 7 returns are recorded);
  - the same, but without that history and after 24 h;
  - its key never registered with this account (for example an old Mac key) and work waits
    for it.
- The alert's actions are "See what waits" and "Move Micos", plus "Run with backup now" for
  native routines that have a backup model. The notice closes when the PC returns.
- A new notification kind, `pc_away`, belongs to "If I'm needed". Older clients receive it
  as `failure` with a `detail`, the existing pattern. It is deduplicated per device and
  absence.
- Phase 1 sends it from the worker's reconciler pass (`pc-away-notices.ts`) with the 24 h
  rule; phase 3 adds the learned absences:
  - A registered PC with at least 7 returns of 10 minutes or more in its history is due after
    the 80th percentile of those absences plus 2 h (at most 6 days, so it comes before the
    work's 7-day wait ends); otherwise after 24 h. Leaving with `update` never starts an
    absence, and a PC whose current state is `offline`/`update` counts only from an hour after
    it left. The history is read only for PCs away at least 2 h.
  - "Needs you" on the web uses the same moment: `computer.homeAlerts` gives each blocked
    entry of a registered PC `alertAfter` (`pcAwayNoticeAt`: the start of its absence,
    after an update's grace, plus that threshold), read once per away PC from its history.
    The web lists the PC from then; without it (an older server, a failed history read) it
    keeps the 24 h rule, and a key that never registered is listed at once.
  - `pc_away_notices` (system-only RLS) holds one row per PC and absence, keyed by a hash of
    user, Space, device key and `lastSeenAt` (`never` for a key that never registered). The
    row is the claim across workers and the reason an absence never notifies twice.
  - A registered PC counts from its `lastSeenAt`; a key that never registered counts from its
    oldest waiting work. Work of a Mico without a home (`*`) names no PC and is not pushed.
  - The notice opens the conversation of the work that waited longest. With previews it
    names the PC and the waiting count; without, each channel shows fixed copy.
  - Nobody to notify claims nothing and is decided again later; unreachable channels release
    the claim; a notice the settings dropped (paused, off) still counts for that absence.
  - It closes once the PC is seen after the absence began or nothing waits for it: the row
    is resolved, then devices whose push service accepted it get the existing close message
    (web and Android; Expo keeps it until opened). Closed rows are kept 30 days.
- Real failures keep notifying as today. A run that waits is not a failure.

### 7. Keeping the PC available (Desktop)

- **Keep awake:** Desktop holds `powerSaveBlocker` (`prevent-app-suspension`, so the
  display may sleep) while the PC is plugged in. A separate switch covers battery. The
  option appears when the owner creates the first routine of a This PC Mico homed on that
  PC, and in Settings → Computer.
  - Implementation: Desktop already had both switches (`keepAwake`, `keepAwakeOnBattery` in
    `app-behavior.json`, Settings → General). `KeepAwakeGroup` shows the same native settings
    in Settings → Computer, and `KeepAwakeOffer` sits under "If this Mico's PC is away" in the
    routine editor of a This PC Mico, opened in Desktop while keep awake is off (not on the
    web or Linux). It shows for every such routine, not only the first, and disappears once
    keep awake is on.
- **Wake for routines:** Desktop reads the next run times (48 h, bounded) of the routines
  of Micos homed on it. It sets operating system wake timers a couple of minutes before
  each:
  - Windows: a wake-capable waitable timer through the existing native bridge, subject to
    the power plan's "Allow wake timers";
  - macOS: `pmset schedule wake`, which needs administrator approval once;
  - Linux: not offered.

  Waking is off by default and offered together with keep awake. Every platform needs
  physical qualification.
  - Implementation (Windows): the `wakeForRoutines` Desktop setting (`app-behavior.json`; null
    elsewhere, absent from older Desktops) shows as "Wake up for routines" in Settings → Computer.
    While it is on, `RoutineWake` keeps one waitable timer of the app (`CreateWaitableTimerW` and
    `SetWaitableTimer` with resume, through Koffi) set 2 minutes before the earliest time from the
    quit warning's `upcoming` lists. It checks again every minute, on a setting change and on
    resume. A resume within 5 minutes of the time set holds `prevent-app-suspension` for 10
    minutes, so the routine can run before Windows' unattended sleep. A closed Desktop sets
    nothing. Isolated development profiles never set a timer.
  - Implementation (macOS, `macos-wake-timer.ts`): the same setting and `RoutineWake`. Turning it
    on asks once for an administrator password (osascript's prompt) to install a root-owned
    helper, `/Library/PrivilegedHelperTools/com.mycellios.wake`, and the sudoers rule
    `/etc/sudoers.d/mycellios-wake`, which lets only this user (by uid) run only that helper
    without a password. Both contents travel as base64 inside the root script and visudo checks
    the rule before it takes effect. The helper accepts only `check`, or `set`/`cancel` with one
    `MM/dd/yy HH:mm:ss` date, and runs `pmset schedule [cancel] wake <date> Mycellios`. Desktop
    keeps one such wake: it cancels the previous date before setting the next, saves the date
    in the profile (`routine-wake-macos.json`) and cancels it on quit or on the next start.
    Turning the setting off cancels the wake and offers to remove the helper and the rule.
    A refused `set` clears the reported time (`RoutineWake.forget`).
  - After the account response's `wake: 1`, Windows and macOS Desktop send `nextWakeAt` (the time set, or
    null) with each account registration. The API writes it to `desktop_devices.nextWakeAt`
    only when it changes, and clears it when Desktop quits. The Devices panel shows it only
    while it is still ahead.
- **Quit warning:** quitting Desktop with routines due in the next 12 h asks first: "MAC has
  3 routines today; if you quit they will wait."
  - Implementation: after the account response's `upcoming: 1`, Desktop asks
    `POST /api/desktop-relay/upcoming` per Space every 5 minutes, in the background. The answer
    holds only run times (48 h, at most 64 in all, one list per routine): the active routines of
    the Desktop Micos homed on that PC, except separate-browser ones. A failed read keeps the
    previous lists. Quitting from the menu, the tray, Cmd/Ctrl+Q or the last window counts the
    routines due within 12 h and asks "MAC has 3 routines in the next 12 hours. If you quit, they
    wait until Mycellios is open on this computer again.", offering to keep running in the
    background where a window closes. Active work asks first and its answer covers the
    routines. Restarting for an update does not ask.

## Data and compatibility

All schema changes expand only:

- `routines.whenPcAway` and `routines.whenLimitReached`: nullable text, with null meaning
  the default.
- `runs.waitingForDevice` (the hashed device key), `runs.waitingSince` and
  `runs.serverLoop`: nullable, plus a partial index on `(spaceId, waitingForDevice)`.
- A waiting run stays `queued`, and its `wakeAt` holds the expiry (`waitingSince` + 7 days).
  Current workers skip rows whose `wakeAt` is in the future, so after a rollback an older
  worker leaves waiting runs alone until the expiry instead of failing them. A release
  sets `wakeAt` to now; an expired run is recorded as skipped.
- `runs_missed_reason_check` widens to accept `pc_away`, and later `usage_limit`. Replacing a
  CHECK constraint carries the contract marker, so Nucleus takes a snapshot; the change only
  widens the constraint.
- `runs.limitResetAt`: nullable, the reset a routine run waited for or was skipped at. The
  previous release never reads it.
- `desktop_devices` gains nullable `state`, `stateReason`, `stateAt` and `nextWakeAt`.
  `desktop_device_presence` is a new table with owner/Space RLS.

Compatibility:

- Capabilities `presence: 1` and `wake: 1` go in the account response. Desktop sends reasons
  and wake times only after seeing them, and stops on a refusal.
- Older Desktops get lease expiry only, with no reasons and no wake timers.
- Older web clients ignore the new roster fields.
- Existing routines keep the default, except native-engine routines that ran through
  `piFallback` in the last 30 days, which get `backup` so they keep working. A run of the
  routine pinned to a server workspace (`cloudComputerId`) on a native This PC Mico
  identifies them.

## Phases

Each phase ships as small pull requests and is useful on its own.

0. **Interim "Needs you" (done):** one row per PC, only for PCs not seen for 24 h (from
   `lastSeenAt`) or never registered. Idle Micos leave the list. Web only: the API's
   `computer.homeAlerts` already returned each Mico's home key and `lastSeenAt`, so the web
   groups them (`PC_AWAY_ALERT_MS` in `apps/web/src/lib/needs-you.ts`). The row counts the
   Micos that depend on the PC and opens its first Mico's PC choice, which can move the
   others too. Alerts still need another of the owner's PCs online until phase 1. Phase 3
   replaces the fixed 24 h with the server's learned `alertAfter`, keeping it as fallback.
1. **Waiting work:**
   - unattended runs of a This PC Mico wait for the home PC before they start, for every
     engine;
   - release on return, coalescing and the missed-run note;
   - the routine history, `whenPcAway` (run_once, skip, backup) and `whenLimitReached`;
   - the roster's waiting state, and the `pc_away` alert at 24 h.

   This phase removes both the failure on a home that is offline while another PC is
   online and the silent cloud workspace for This PC Micos.
2. **Pi starts on the server (done):** Pi Micos start on the server and pause at their first
   computer call (server loop recorded on the run, resume through the relay).
3. **Presence with reasons (done):** the presence history, learned usual absences for the
   push and the Devices panel.
4. **Desktop prevention:** keep awake, wake timers and the quit warning.
5. **The person's own messages (done):** the Pi pause state in chat and the native composer
   banner with the per-message backup.

## Rejected

- Syncing Mico files to the cloud. Storage grows with users who pay nothing, and a PC's
  files belong to it. A Mico that changes PC must not pretend to have them.
- Running on another online PC of the owner. The files are not there. Moving a Mico is
  explicit (`specs/desktop-mico-ownership/spec.md`).
- The silent cloud workspace used today with no PC online. It splits files, switches the
  engine or model, may spend Credits, and the owner does not know.
- Notifying each missed or waiting run. It is noise. Missed runs are reported once, inside
  the run that catches up.
- Skipping by default, as the reference app does for recurring routines missed while its
  app was closed. Here the Mico explains the delay; owners choose `skip` per routine.
- Running every This PC turn's loop on the server, which is parked in
  `specs/roadmap/spec.md` section 11. Phase 2 does it only for Pi turns that start while
  the home is away.

## Limits

- Native engines cannot work while their PC is away unless the owner allows the backup
  model.
- Wake timers cover sleep; a PC switched off completely wakes only on some hardware.
- Presence history belongs to a device key. A key that never registered has none, so its
  alert uses the never-registered rule.
- Waiting runs keep their turn checkpoint (a few kB) in the database for up to 7 days.
- A turn that started while its PC was away pauses at every computer call of that attempt,
  even when the PC came back meanwhile; it then restarts 5 s later with the PC. A resumed
  server-loop turn whose PC leaves again pauses again at its next computer call; a PC that
  leaves during a call, or within 30 s of its last connected answer, still fails that call.
- A helper (subagent) of such a turn cannot pause: its computer calls fail with a note that
  the PC is away.
- A native turn's backup answer continues on its PC as a Pi turn with the backup model after
  a pause, never with the PC's CLI.
- Alerts are read on demand and pushed at most once per absence; the roster state is not
  pushed.

## Verification

- Executor:
  - the waiting path for Pi and native turns;
  - the pause before any effect at the first computer call;
  - resume on the server loop with the waiting note;
  - expiry recorded as skipped.
- Routines:
  - coalescing and `missedReason = pc_away`;
  - the `skip` and `backup` options;
  - `whenLimitReached`;
  - the bounds on event deliveries.
- Release: on a new PC session (idempotent across API restarts), the reconciler fallback,
  and re-targeting on move.
- Cancellation: pause, delete, archive, Stop and conversation deletion.
- Interface and notices: the roster summary, "Needs you" rows per PC, the `pc_away` notice
  with old-client fallback and closing on return, and the run-error and composer states.
- Desktop: presence reasons, keep awake, wake timers and the quit warning.
- Migration: the migration compatibility gate on PostgreSQL, including the widened CHECK.
- Physical acceptance, separate from fixtures: a routine due while the PC sleeps, is closed
  or updates, with one and with two PCs, and wake timers on Windows and macOS.
