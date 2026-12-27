# Contribution: use the GPU on more PCs, with less setup

Status: in progress. Phase 1 (a development-only way to try the native runtime from the
production-API preview) is implemented, including macOS development builds. Phase 2 is
implemented behind an administrator opt-in until each backend is physically qualified;
phase 3 has its Medium default, staged setup progress, a single administrator prompt and
owner-consented verified updates for installs with the signed updater (active once the
stable signing key exists). See "Implementation state" at the end.

## Goal

A person presses "Earn credits" in Desktop and their PC contributes on its best
device without further choices: the most capable GPU when one can run the work,
otherwise the CPU. Setup downloads and verifies whatever that device needs, shows
progress, and asks for as little as possible. The sidebar shows which device works
(GPU name or CPU) and lets the person pick a power level (Low, Medium, High).

## Where things stand (measured from the code, not from releases)

- Detection (`src/worker/hardware.ts`) finds GPUs on Windows (CIM plus registry
  memory), macOS (`system_profiler`) and Linux (`lspci`, no memory figure).
- Execution packs (`src/node/accelerator-runtime.ts`) exist only for:
  Windows x64 NVIDIA (CUDA, about 2.4 GB), a fixed list of Windows 11 AMD GPUs
  (ROCm, about 1.4 GB), Intel Iris Xe and two older NVIDIA GPUs (DirectML, about
  210 MB), and Apple Silicon (MPS, already in the base runtime).
- Everything else runs on the CPU: other Intel GPUs (UHD, Arc) and most AMD GPUs on
  Windows, and every GPU on Linux. The Python side already resolves CUDA/ROCm, XPU,
  MPS and DirectML (`python/distributed_runtime/device.py`), but no pack installs
  the Linux or general Windows variants.
- A pack is used only after a physical FP16 probe confirms the device; otherwise the
  node offers CPU capacity.
- The Radeon 890M is on the automatic ROCm list, while the recorded evidence ran it
  on DirectML (`docs/STATUS_AND_EVIDENCE.md`). Which backend is better there is open.
- Setup needs one administrator prompt and account pairing; an enrolled older Windows
  install that is otherwise working still takes its one-time upgrade as a separate action.

## Phase 1 (done): try the native runtime from the local preview

Native contribution calls are accepted only from the official Mycellios page. A
development build (never a packaged one) may also accept exactly one loopback page
through `MYCELLIOS_DEV_CONTRIBUTION_ORIGIN`, and borrow an installed Desktop's verified
runtime manifest through `MYCELLIOS_DEV_CONTRIBUTION_RESOURCES`. Tests cover that
packaged builds, other hosts, credentials in URLs and subframes stay refused.

## Phase 2: use the GPU on more PCs

1. DirectML as the general Windows fallback. A Windows GPU without a CUDA or ROCm
   pack (other Intel and AMD GPUs, NVIDIA without a usable CUDA driver) gets the
   DirectML pack instead of the CPU, still gated by the physical probe.
2. Pick the faster backend where two apply. For GPUs with both ROCm and DirectML
   (the 890M today), measure the same probe on both once and keep the faster
   verified one. Record the choice in the node's diagnostics.
3. Choose the most capable adapter, not the first. Rank detected adapters by
   supported pack, then dedicated memory, then shared memory; ignore virtual and
   remote-display adapters. The browser worker already asks WebGPU for the
   high-performance adapter.
4. Linux: ship the CUDA pack for NVIDIA first (the code path exists), then ROCm for
   supported AMD GPUs. Keep the CPU fallback.
5. Report the working device. The node snapshot already carries `runtime.backend`
   and the primary accelerator's name; the Agent API exposes them as
   `device { kind: gpu|cpu, name }` and the sidebar shows them.

Constraints: the portable-runtime policy, the accelerator probes and the three
hashed wheel locks must agree (repository AGENTS.md). New packs are pinned by hash,
generated from reviewed pip reports with `scripts/generate-portable-runtime-wheel-locks.mjs`,
and never edited by hand. Each new backend needs physical qualification on that
hardware before it is enabled automatically; a CI or loopback run is not evidence.

## Phase 3: less setup for the person

1. One action. "Earn credits" installs the runtime, pairs this PC with the signed-in
   account and starts, in that order, with no separate pairing step.
2. Visible progress. The pill shows each stage (downloading N of M MB, verifying,
   testing the GPU, ready) instead of a single spinner; failures name the stage and
   offer Retry. The GPU pack download resumes after interruptions.
3. Fewer prompts. Ask for administrator rights once, only for the system service,
   and explain why in the app first. Keep existing owner consent and pause rules.
4. Sensible defaults. Start at the Medium power level; offer GPU memory as a share of
   the detected memory (see the power levels) instead of a fixed figure.
5. Older installs upgrade themselves through the signed component updater instead of
   a manual one-time upgrade, when that updater is present.

## Power levels (implemented in the Agent web/API, pending deployment)

Low, Medium and High map to the node's existing owner limits through a `set-limits`
command: CPU ceiling 30/60/90 %, GPU memory offered 35/60/90 % of the detected
memory, parallel work 1/1/2. RAM, disk and temperature keep the owner's values. The
CPU ceiling stops admitting new work above that use; it does not slow work already
running. The browser worker maps them to its own low/balanced/maximum levels (pause
between tasks and task size).

## Verification

- Unit tests: origin guard, power presets and command shape, device reporting,
  adapter ranking, backend choice.
- Physical: each newly enabled backend on real hardware (Windows Intel UHD/Arc and
  non-listed AMD on DirectML; the 890M on both ROCm and DirectML; Linux NVIDIA on
  CUDA), with steady serving and output parity recorded in
  `docs/STATUS_AND_EVIDENCE.md`. Report unavailable hardware as not run.

## Implementation state (measured from the code)

Rollout. Newly enabled backends stay off until physically qualified. An administrator
opts a node in with `MYCELLIOS_ACCELERATOR_ROLLOUT` (comma list) or
`accelerator-rollout.json` beside the node's protected configuration
(`{"schema":"mycellios-accelerator-rollout/1","enable":[...]}`); names are
`directml-fallback`, `backend-race` and `linux-cuda` (`src/node/accelerator-selection.ts`).
Without it every adapter gets exactly the single certified pack it got before.

Phase 2:

1. Done behind `directml-fallback`: other Intel (UHD, Arc) and AMD GPUs on Windows get
   the existing pinned DirectML pack; NVIDIA and listed Radeon GPUs try DirectML when
   their CUDA/ROCm pack fails. Every candidate still passes the physical FP16 probe.
2. Done behind `backend-race`: the probe now also reports the mean synchronized
   512 x 512 FP16 matmul time (`accelerator-probe-timing.ts`, a ranking signal only).
   Where ROCm and DirectML both apply, both are prepared once, the faster verified one
   is kept, the other runtime copy is removed (the package cache stays), and the choice
   is written to `accelerator-backend-choice.json` and the node's progress log; later
   starts reuse it without measuring again.
3. Done (always on): adapters are ranked by pack (CUDA/ROCm/MPS, then DirectML, then
   none), dedicated memory, then shared memory; virtual, remote-display and software
   adapters are ignored (`src/node/hardware-selection.ts`). Linux detection now takes
   nvidia-smi's adapters over lspci's chip names and reads amdgpu VRAM from sysfs.
4. Linux NVIDIA x64 uses the pinned PyTorch 2.13.0+cu126 CPython 3.12 pack
   behind the administrator's `linux-cuda` opt-in. Before issuing a pairing bundle,
   run the installed `bin/node app/node/install-main.js --prepare-linux-cuda`
   from the installation root on an idle GPU with the same configuration as the
   service. This installs the isolated pack and requires a physical FP16 probe.
   It creates no identity and starts no service. Keep rollout off by default
   pending physical qualification. Linux ROCm has no pack yet.
5. Already done before this phase: `device { kind, name }` in the Agent API and sidebar.

Phase 3:

- Done: new nodes start at Medium (CPU ceiling 60 %, one task). GPU memory stays "all
  detected" (`maxVramMiB: 0`) until the owner picks a level, because the coordinator's
  desired limits are seeded from the first snapshot and a later local change would be
  reconciled away. The presets live in `src/contracts/contribution-power.ts`, shared by
  the Agent API and the node bootstrap.
- Power levels end to end: the Agent API command is validated against the shared
  node-command contract; the coordinator queue, desired state and node applicator are
  covered by `tests/contribution-power-flow.test.ts`. The applicator now builds on the
  persisted configuration, so a change awaiting its restart is not lost. The API
  reports `powerTarget`, keeps `powerPending` until the node's snapshot shows the
  applied limits (at most three minutes after the ACK) and reports `powerRejected`; the
  sidebar shows the requested level while pending and an error after a refusal.
- Done (item 2, staged progress): `DesktopRuntimeStatus.setup` (optional, so older
  Desktops and pages keep working) carries the stage of the setup or repair running now
  (`DESKTOP_RUNTIME_SETUP_STAGES` in `src/contracts/desktop-runtime.ts`): downloading the
  runtime, verifying, waiting for the administrator prompt, installing the runtime,
  preparing system components (Windows C++ runtime), pairing, starting the service,
  downloading/installing/testing GPU support and finishing. Desktop measures the first
  three itself; the elevated script and `install-main --progress` (`src/node/install-progress.ts`)
  write the rest to `<pairing file>.progress`, a content-free record (stage plus an
  optional whole percent, at most 512 bytes, strictly parsed; no paths, names or pairing
  data). Each write is a new exclusive file renamed into place, so a planted file or link
  is replaced, never written through. A percent exists only for measured bytes (the runtime
  component download, the GPU pack download); the accelerator's fixed phase steps are not
  shown as a percent. While setup runs, `status()` answers from the status taken when it
  started plus the stage, instead of probing the installation being changed. The sidebar
  polls it every 1.5 s only while its own setup call runs and shows the stage, the percent
  and a bar only when measured, and the plain message for an older Desktop. Desktop removes
  the progress file, its leftovers and the result code with the pairing grant.
- Done (item 3, one prompt): a setup or repair needs at most one operating-system prompt.
  Everything privileged runs inside the single elevated script: the MSI/PKG, the C++
  prerequisite, service and firewall registration, the GPU pack and the public descriptor.
  Two paths used to need a second one and are folded in: a retained Windows program without
  signed component updates (an unpaired runtime, or a repair whose program survived) is
  lifted by the same run (`install-runtime.ps1 -UpgradeLegacy`, only when the pinned MSI
  is not the legacy one; the service is stopped first and a failed MSI restarts it), so no
  separate "Update this computer" prompt follows; and a run that fails after the identity
  exists (for example a GPU step that must retry) still publishes the public node ID, so
  reading it needs no second "Verify this computer" prompt. The resume-only rule for kept
  identities is unchanged: a repair never creates an identity and a fresh setup never
  replaces one. The explicit one-time upgrade of an enrolled, working legacy node stays a
  separate action with its own single prompt.
- Starting compute is still never automatic: setup and repair begin only from the owner's
  click, and polling the stage reads status only.
- Done up to the owner and physical boundary (item 5, updater-driven upgrades): an
  installation that carries the signed component updater
  (specs/node-runtime-auto-update) updates itself instead of taking the one-time package
  hop. The Agent API reports `updates { runtime: manual|unsupported|ready, automatic,
  available, updating, failed }` from the node's own `updates` snapshot field, the
  owner's consent (`GET /v1/nodes/auto-update`, read only for a node with the updater; an
  unreadable consent is `null`, never "off") and the latest `update` command. The new
  `contributionAutoUpdate` RPC records the owner's consent through `PUT
  /v1/nodes/auto-update` after confirming the node is the caller's own; it queues no
  command and installs nothing. The sidebar shows an "Automatic updates" switch only for a
  node with the updater (`ready`), says the consent covers all the owner's computers, and
  hides "Update this computer" for such a node even if Desktop still sees no trust anchor.
  An older runtime (`manual`) keeps that explicit one-time package update, which is never
  run automatically. The coordinator scheduler, signed `node-app`/`python-product`
  manifests with pinned Ed25519 keys, SHA-256/files checks, the canary, boot-health
  rollback and the pause/drain/maintenance/lease rules are unchanged and still decide
  every update.
  Boundary (not done, by design): no stable signing key exists, so nodes report
  `capable: false` and no release is published until the owner's offline key ceremony,
  the release-job secrets and the coordinator environment of the node-runtime-auto-update
  "Activation" steps 1 to 4; no key is generated here. Linux and macOS services do not run
  the supervisor yet (they stay `unsupported`), because adopting it under systemd/launchd
  needs its own physical qualification. Not run: a physical node receiving a published
  release, and physical Windows/Apple Silicon runs of the staged progress and the single
  prompt.

macOS development and repair. `MYCELLIOS_DEV_CONTRIBUTION_RESOURCES` in a development
Desktop accepts an installed Desktop's resources directory or a bare PKG component
descriptor (`runtime.json`, `mycellios-desktop-runtime/2`), run through this source
tree's own privileged scripts. Apple Silicon Desktop now reports `repairable` when the
identity is kept but the program or the `io.mycellios.node` launchd daemon is gone, and
repairs it with `install-runtime-macos.sh --resume` and the launchd resume in
`src/node/installation-service-resume.ts`. Physical Mac verification is pending.
