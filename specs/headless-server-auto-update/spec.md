# Headless server publication and automatic update

Status: implemented and tested locally on branches, not merged, not active.
Agent side (`apps/desktop/server-updater`, status fields, packaging) and Engine
side (`headless-server-release.yml`, `scripts/sign-server-release.mjs`, installer)
are committed locally. Nothing is published and no host has the updater yet.
Not yet qualified on a real host or with a real release.

## Problem

The headless Linux server (`mycellios-server`, Agent Micos hosted on
nc-agents-01) is installed by hand. CI builds and boots its tarball but never
publishes it, and nothing on the host updates it. On 2026-12-14 the host still
ran a bundle copied by hand on 2026-12-11. Codex 0.177 started rejecting the
permission profile that bundle passes at launch (the fix, `default_permissions`,
was already in Agent), so every Codex Mico failed with "Native agent exited
before completion (1)" until the bundle was rebuilt and copied by hand again.

The same drift will recur with any Agent release or any CLI upgrade unless the
server follows releases by itself.

`deploy/linux/install-server.sh` already assumes a published tarball at
`releases/download/desktop-v<version>/mycellios-server-<version>-linux-x64.tar.gz`.
No such asset exists (release tags are `desktop-v<version>-windows-preview`),
so that default URL has never worked.

## Goals

1. Every released product version publishes a verified headless server package.
2. A host updates itself to the latest published package, without SSH and
   without anyone remembering to do it.
3. A failed update never leaves the host without a working server.

## Non-goals

- No change to the installer publisher, the installer catalog or the public
  download pages. `scripts/publish-installer-release.mjs` and
  `scripts/write-platform-release.mjs` enforce an exact platform set (two
  Linux files); a third artifact there would weaken a deliberately strict gate.
- No automatic update of Desktop packages (EXE/MSI/DMG/PKG/DEB). This design
  only touches the headless server, which has no installer UI.
- No change to Codex/Claude CLI versions on the host.

## Design

### 1. Separate server release

A new workflow, `headless-server-release.yml`, runs for a main revision once
the coordinated installer release is public and verified (the installer
workflow's `server-package` job dispatches it, so the optional signed node
components approval never holds the server back), or by hand for recovery,
from that exact revision. The completed-run trigger remains as a redundant,
idempotent path.

- It rebuilds nothing new: it runs the existing
  `package-headless-server.mjs` from the sealed Agent tree, the same step CI
  already runs and boots (`Package and boot the isolated Linux server`).
- It publishes a GitHub release tagged `server-v<version>` (not the installer
  tag) containing:
  - `mycellios-server-<version>-linux-x64.tar.gz`
  - its `.sha256`
  - `server-release.json`: version, source revision, tree, tarball SHA-256 and
    size, and the minimum host Node version.
  - a detached Ed25519 signature over `server-release.json`.
- It is idempotent: an existing tag with the same digests is a success; one
  with different digests is a hard failure. It never overwrites assets.
- Publication needs the exact revision's CI summary, like installer
  publication.

Why a separate tag: installers and the server have different consumers and
different qualification. Keeping them apart avoids coupling a server fix to the
installer publisher's strict asset set and its owner-approved Windows rules.

### 2. Trust

A SHA-256 published next to the tarball only detects corruption. It does not
protect against a compromised release. The updater therefore requires:

- the Ed25519 signature over `server-release.json`, verified against a public
  key pinned on the host (`/etc/mycellios-server/update-key.pub`), installed
  once by an operator;
- the tarball SHA-256 and size matching the signed document;
- the signed version being strictly newer than the installed one (no downgrade
  except an explicit operator rollback).

Signing happens in the release workflow with an environment secret and fails
closed if the secret is missing, as for node components. The key is never
generated, committed or printed by this change.

**Decision (owner, 2026-12-14):** a new Ed25519 key used only for the headless
server. It is not shared with node components, so a compromise of one cannot
sign the other.

Key handling:

- The key pair was generated on 2026-12-14 and stored in the 1Password `IA`
  vault as "Mycellios headless server release signing key (Ed25519)". Local
  copies were destroyed. It is never committed or printed. Public key (also to
  be installed on the host at `/etc/mycellios-server/update-key.pub`):

  ```
  MCowBQYDK2VwAyEASnwZnstmOwAPXNBcJebWjcAmh0F6pgpMJijrA0yWoMw=
  ```

- When the release workflow is implemented, the private half is copied from
  1Password into a protected GitHub environment secret limited to `main`
  without passing through the chat or a repository. The write-capable
  1Password service account is the owner's, delivered once through a private
  secret card and deleted afterwards.
- Rotation is cheap and supported: sign with the new key, ship the new public
  key in the package, and have the updater accept a key change only when the
  new key is signed by the old one. If the private key is lost before such a
  rotation, hosts need the new public key installed once by an operator.

### 3. Host updater

Behaviour reference: a comparable desktop agent product updates its hosted Linux
servers in two steps and lets the running app say when a restart is safe. Only the
behaviour is taken as a reference (its licence forbids copying code, and none is
copied). Mycellios adopts these ideas:

- **The server decides when it is safe, a privileged unit does the swap.** The
  server (unprivileged) checks for a newer signed release and writes request
  files; a root systemd `.path` unit reacts to them. Root never polls the
  network on its own schedule and never decides about running work.
- **Stage first, install later.** `update-stage` downloads, verifies and
  extracts the new package and records the staged version in a marker. It can
  run at any time and does not touch the running server. `update-install` only
  runs once the server reports it is safe.
- **Readiness lives in the server.** `status.json` already exists; it gains
  `safeToRestart`, `idleSince`, an activity generation counter that increases
  whenever a run starts or finishes, and a heartbeat timestamp.
- **Idle grace and recheck.** The install request is accepted only after the
  server has stayed continuously idle for a grace period (for example two
  minutes), and the generation counter is checked again immediately before the
  stop. Any new run resets the clock.
- **Launch gate during the swap.** While an update is `installing` or `failed`,
  the server refuses to start new Mico runs instead of racing the swap.
- **No downgrades.** Only a strictly newer version is staged.

Implementation notes (differences from the first draft):

- The updater and its four units live in Agent (`apps/desktop/server-updater`), shipped in the
  package as `bin/mycellios-server-update.mjs` and `systemd/`. The installer in Engine
  installs and enables them and pins the public key.
- Two timers instead of request files: an hourly `stage` as the service user and a
  five-minute `install` as root. The server only publishes readiness in `status.json`.
- Before copying the staged tree, root recomputes its digest and discards it if the
  service user changed it after verification.
- Not in v1: refusing new runs during the swap (the install is gated on a fresh idle
  status and an unchanged activity counter, and Micos resume their sessions), and in-band
  key rotation (an operator installs a new key).

Flow:

1. Hourly (with jitter) the server fetches the latest `server-v*` metadata over
   HTTPS from the public repository, without credentials. If the signed
   version is not newer than the running one, stop.
2. It writes `update-stage`. The root unit downloads to a staging directory
   under the state directory, verifies signature, size and SHA-256, extracts,
   runs the package's own smoke check with the host's Node, and writes the
   staged-version marker. Download, verification and extraction run as an
   unprivileged user; root only moves files.
3. When the server is idle past the grace period it writes `update-install`.
4. The root unit swaps atomically: current `lib/` becomes `lib.previous`, the
   staged one moves in, and the service restarts.
5. Health gate: within a bounded time the service must be active and
   `status.json` must report `online` with the new version and a fresh
   heartbeat. Otherwise restore `lib.previous`, restart and record the failure
   as a content-free code. The Telegram alert drop-in already present on
   nc-agents-01 is called on failure.
6. Logs carry only versions, digests and outcomes.

The updater refuses non-HTTPS URLs, unexpected hosts, archive paths outside the
extraction root and symlinks, as the installer already does for its own
download.

An operator switch (`/etc/mycellios-server/update.conf`, `auto=off`) pauses
automatic updates, and a pinned version in the same file holds a host on a
given release.

### 4. Launch compatibility guard (defence in depth)

The incident was a CLI version drift, not only a stale bundle. The server
should not depend on a host-side workaround file. Add a startup check that
launches `codex app-server` with the exact arguments used for runs against an
empty temporary profile and reports a content-free `codex_launch_incompatible`
status (visible in the Agent) instead of surfacing "exited before completion
(1)" on every run. This part is independent and can ship first.

## Open questions

1. **What counts as a run in flight.** The design above needs the server to
   report readiness. Confirm in `cli.ts` and `server-host.ts` what happens to
   in-flight runs on SIGTERM today (drained or cut) and where to count them
   (Claude Micos resume by session; Codex runs may not). The activity counter
   must cover every engine.
2. **GitHub environment secret**: creating it needs repository admin rights; confirm the `gh` identity has them when the workflow lands.
3. **Version source of truth for the Agent cloud.** Hosts should not run a
   server newer than the Agent API they connect to. Decide whether the signed
   document carries `minApiVersion` / `maxApiVersion`, or whether servers always
   track the cloud version (current practice, simplest).
4. **Multiple hosts.** Only nc-agents-01 exists today. The updater is per-host
   and needs no fleet coordination; a staged rollout is out of scope.

## Verification plan

- Unit tests for the release manifest, signature verification (valid, wrong
  key, tampered document, tampered tarball, older version) and the updater's
  decision logic (newer, equal, older, auto off, pinned, quiet window).
- A disposable Debian 13 container run of the updater: successful update,
  failed health gate that rolls back, interrupted download, and power loss
  between steps leaving either the old or the new tree complete.
- `node --test` for the workflow script, plus a dry run of the release
  workflow against a test tag that never reaches the public repository.
- Physical qualification on nc-agents-01 with a Codex Mico answering after an
  update, reported separately from container results.

## Rollout

1. Compatibility guard (section 4) and updater, shipped in the next server
   tarball and installed by hand once.
2. Release workflow publishes `server-v<version>` for the next product release.
3. Enable the timer on nc-agents-01 and observe one real update end to end.
4. Update `deploy/linux/install-server.sh` default URL to the `server-v` tag and
   document the one-time key installation in `docs/DEVELOPMENT.md`.

## Not done by this spec

No workflow, script, key, release or host change. The manual bundle installed on
nc-agents-01 on 2026-12-14 (Agent 0.104.5) remains the working state.
