# Route each Mico to the PC that holds it

## Problem

One account can keep several Desktops connected to the same Space. The relay
broker bound a Mico that no PC had connected explicitly only when exactly one
Desktop was online. With two PCs online such a Mico had no binding, the relay
probe answered "unavailable", and the worker read that as "the PC is offline":
it pinned a cloud workspace to the turn. A native-engine Mico (Codex, Claude
Code, OpenCode) then failed on the server with "not authorized to use the
server's native agents", although both PCs were online and the Mico's files sat
on one of them. Every API restart drops all bindings, so this recurred for
every Mico that nobody reconnected by hand.

## Decision

Desktop reports which Micos it holds. A Mico's folder name on the PC is the
SHA-256 of its bot id (`host-computer-server` `ref()`), so each Desktop sends
the hex keys of the Mico folders that exist on it (at most 256, visible
folders first) with its account registration. The broker binds a Mico that
has no binding to the single online PC whose report holds its key.

Rejected: remembering the last PC that bound each Mico. The broker is volatile,
so that memory disappears on every API restart — exactly when bindings must be
rebuilt — and a Mico that was never connected by hand has no last PC. A
persistent column would need a migration for a value only the PCs can know.
The report is rebuilt on every account poll, survives restarts and needs no
schema change.

Amended 2026-11-23: the folder report cannot settle a Mico held by both PCs,
which is the normal state of a main Mico used from each of them. After any API
deploy or Desktop restart that Mico was unresolved again, and its unattended
turns (a routine every 30 minutes) failed until the owner sent a message from
Desktop. The broker now also uses the owner's last explicit choice, saved by
the API when a Desktop bind puts the Mico on a PC it was not on
(`desktop_bot_devices`, keyed by account, Space and Mico, holding a SHA-256
device key rather than the raw device id). The folder report stays the rule for
Micos nobody chose.

Amended 2026-12-04: a remote chat with a saved PC moved to a different computer
when that one was the only PC online. The saved choice is now read whenever a
PC of the scope is online, and Team/This PC Micos without a saved PC can use a
unique server-confirmed match among already assigned PCs.

Amended 2026-12-04 (home PC): a Mico whose saved PC was a Mac stayed
unresolved for good. The Mac's device id hashed its executable path, so running
the app from another folder (a new install folder, macOS App Translocation)
gave it a new key and the saved choice pointed at a PC that no longer existed.
Meanwhile every send or chat opened from another Desktop silently moved the
saved PC, so routines and remote chats followed whichever PC was used last.
The reference app's agent hosts (behavior reference only) avoid both: an agent
belongs to one host, offline hosts are shown as such and an agent moves only by
an explicit transfer. Mycellios now does the same for Desktop Micos:

- Stable identity: Desktop computes its instance id once and freezes it in
  `desktop-instance-id` beside `desktop-device-id`, bound to the profile path.
  Upgrades reproduce the earlier id exactly, so WhatsApp, paired AntSeed,
  update-resume and saved choices keep their keys. Moving the executable keeps
  the id; a profile copied to another path (the only way two instances run at
  once) still computes its own.
- Home PC: the saved choice is the Mico's home. A Desktop bind from another PC
  answers `home: "elsewhere"` and changes nothing; the turn runs on the home,
  and that PC prepares nothing for it. Only an explicit move changes the home:
  choosing This PC, "Move to this PC", Mycellios Dev or a project folder on that
  PC (Desktop sends `move: 1`), or "Move here" in the Mico's computer settings
  (`computer.moveHome`, any device). Without a home the first explicit bind
  sets it, as before.
- Names: after the server's `homes: 1`, Desktop reports its host name and
  system; the API keeps them with a last-seen time in `desktop_devices`
  (additive migration, owner/Space RLS, written at most every 15 minutes per
  PC). `computer.homes` lists the home, the bound PC and the owner's PCs.
- Home offline: when the home is offline and another PC is online, the probe
  adds `homeOffline: true` and the turn fails with its own message
  (`DESKTOP_HOME_OFFLINE_ERROR`, run-error kind `home`, also for the unresolved
  message), whose recovery "Choose its PC" opens the Mico's own settings at its
  PC choice. It never moves by itself.
- Alerts before a turn fails: `computer.homeAlerts` lists the Space's Desktop
  Micos whose home is offline while another of the owner's PCs is online (the
  same condition as the failure), with the home's last name and time, and the
  PCs online now. "Needs you" shows one row per PC that has been away for a
  day or never reported ("{n} Micos depend on it"), so a PC switched off for
  the night lists nothing (2026-12-05, `specs/pc-away-work/spec.md` phase 0);
  the row opens its first Mico's PC choice and the web reads the alerts every
  minute. When moving one Mico
  away from an offline home, the owner can also move the other Micos waiting
  for that same PC (one `moveHome` per Mico, each with its own checks).

Planned 2026-12-05 (`specs/pc-away-work/spec.md`): the failure on an offline home and the
offline cloud workspace for This PC Micos give way to work that waits for the home PC, the same
whether or not another PC is online. "Needs you" then lists a PC only when it stays away longer
than usual with work waiting, instead of one "Move" row per Mico. The rules below stay in force
until that spec's phases land.

Rejected: following the last PC used (the earlier rule). It is convenient at a
desk, but unattended and remote turns then depend on which PC happened to be
used last, and a move silently changes the Mico's files and native sessions.
Rejected: a fully server-chosen home without a first-use default. A new This PC
Mico would need an extra step before its first message.
Rejected: moving a Mico automatically when its home key looks gone (no PC has
reported it, and only one online PC holds the Mico's folder). The server cannot
tell a key that will never return from a PC that is switched off, renamed or
reinstalled; such a guess would move files and native sessions without the
owner. A gone home and a sleeping one are warned about and moved the same way.

## Rules

- Any online PC: bind only to the PC the owner last chose for the Mico, even
  when a different PC is the only one online (then it stays unresolved).
- Without a saved choice: the only PC that holds the Mico's folder; when
  several hold it, leave it unresolved. With no folder report, a Team/This PC
  Mico may go to the one online PC whose saved assignments share its computer
  mode, only when every online PC already holds owned Team/This PC assignments;
  otherwise a sole online PC takes it. Sessions of one PC count once.
- An explicit binding still wins and is never moved automatically. Automatic
  placements are not saved; the first explicit bind on such a placement is.
  With a saved home, only a bind with `move: 1` or `computer.moveHome` changes
  it; other binds from another PC leave the Mico on its home. A move is refused
  while the Mico has open work on another PC, and to a PC the account never
  registered.
- A failed lookup of the saved choice leaves the Mico unresolved, never guessed;
  a Desktop bind then answers 503 for a retry, and so does a move whose new home
  could not be saved.
- Probes add `unresolved: true` when the Mico has no binding while a PC of the
  scope is online. The worker never pins a cloud workspace for an unresolved
  Mico; Desktop execution fails the turn with a translated message asking the
  owner to open the chat in Desktop on the PC they want to use and try again
  (the recovery opens the Mico's computer settings).
- The offline cloud workspace applies only when no PC of the scope can be
  reached for the Mico. A native-engine Mico gets one only when the server's
  native agents are granted to that user and Space (`nativeHostAccess`);
  otherwise it keeps the existing "Your Desktop is offline" message.
- Consent, owner/session/generation checks, run fences and the rule never to
  replay uncertain commands are unchanged. Nothing is rebound while a binding
  has open work.

## Compatibility

- The account response carries `ownership: 1`. Desktop sends `workspaces` only
  after it has seen that flag from the server, and stops sending it when an
  account poll is refused, so a new Desktop never trips the strict parser of an
  older API (including the old/new overlap during a deploy).
- Older Desktops (0.16, 0.17) send no report. They keep working; with two of
  them online an unbound Mico is reported unresolved instead of moving to the
  cloud.
- Older workers ignore `unresolved`; older APIs never send it.
- Home PC: the account response carries `homes: 1`. Desktop sends `deviceName`,
  `platform` and `move` only after seeing it and stops on a refusal. Older
  Desktops send no move: with a saved home elsewhere their binds no longer move
  the Mico, and the owner moves it from the computer settings. Older workers
  ignore `homeOffline` and show the unresolved message.

## Limits

- A Mico held by both PCs (it ran on each at some point) or by neither (it has
  never run) stays unresolved until the owner sends it a message from Desktop on
  one of them, once: the choice survives later restarts and becomes its home.
- A home saved under an id from before the frozen identity (a Mac whose key
  changed) shows as "A PC that has not connected recently", also in "Needs you"
  while another PC is online; the owner moves the Mico once to the PC that
  should keep it.
- Alerts appear only while one of the owner's PCs is online in that Space (the
  relay knows nothing else); with every PC off, turns take the offline path and
  the existing failure notices remain the only signal. They are read on demand
  (every minute while the web is open), not pushed.
- A saved choice whose PC is offline does not move the Mico to another online PC;
  the folder rule applies, which may leave it unresolved.
- If the saved choice cannot be read, the probe falls back to the folder rule; a
  failed save leaves the volatile binding working.
- Right after an API restart, the first PC to register is briefly the only one
  online and binds every Mico probed in that moment, as the single-PC rule
  requires.

## Verification

Broker (several PCs, ambiguity, holder binding, explicit choice, remembered
choice, compatibility), API probe/registration/remembered choice across a
restart, home PC (no move on send, explicit move, home offline, PC names,
unknown PC refused, alerts for sleeping and unknown homes), "Needs you" and
composer recovery, Desktop relay client capability handling and frozen
instance id, web admission without a local grant, run-error, Mico folder
listing, offline-cloud-workspace and DesktopAgentRuntime tests. The
`desktop_devices` migration is checked by the migration compatibility gate on
PostgreSQL. Physical two-PC acceptance with installed Desktops is separate
from these fixtures.
