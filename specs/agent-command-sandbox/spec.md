# Agent command sandbox and password managers

Status: phase 1 built locally behind `MYCELLIOS_COMMAND_SANDBOX`, not deployed and off by
default. Roadmap track 3 (`specs/roadmap/spec.md`, F3). Windows is qualified on a development PC
with unit and real escape tests; macOS and Linux have code and tests that only run on those
systems and still need a physical run. The Settings switches, the password manager tools with
their native prompt and the fail-closed Windows network rule are also done (local), behind the
same flag.

## Problem

Commands that a Mico runs on the owner's PC (Desktop's native computer,
`DesktopSandboxProvider`) run with the OS user's full permissions. The Windows Job Object owns
and kills the process tree, the path checks keep the working directory inside the Mico's folder
or a granted folder, but nothing stops a command from writing anywhere the user can write. The
reference app (behavior reference only, no copied code) runs its agent commands inside an OS
sandbox on macOS and relies on the engines' own sandboxes elsewhere.

## Goals

- Writes limited to the Mico's workspace, the folders the owner granted (the linked project, a
  group's shared folder), private temporary folders and tool caches.
- Reads stay broad, so builds, `git`, package managers and searches keep working.
- Network per turn policy: allowed by default, deniable by the owner's setting or the turn
  (`CommandRequest.network = "deny"`; a deny from either side wins).
- No change while the sandbox is off: same argv, environment, receipts, streaming and teardown.
- Fail closed when a restriction was requested and cannot be applied; fall back with a visible
  warning only when the platform has no sandbox tool at all.

Non-goals for phase 1: a deny-default macOS profile, enforced network denial on Windows (such
commands are refused instead, see below), AppContainer, per-Mico settings, and sandboxing the
engines' own (already disabled) tools.

## Design

`packages/adapters/src/command-sandbox.ts` plans; `desktop-command-sandbox.ts` resolves real
paths, probes tools and labels folders; `desktop-sandbox.ts` applies the plan in the existing
`streamLocalCommand`. The command journal fingerprint is still computed from the original
argv, so a retried delivery reattaches to the same receipt regardless of the sandbox wrapper.

Writable roots are filtered by `safeWritableRoots`: the file system root, the OS home itself and
any ancestor of it are never writable. In particular the OS home fallback that the native
computer uses as a starting folder when no project is linked stays read-only.

Each Mico gets `<computers>/command-sandbox/tmp/<hash>` as `TMPDIR`/`TEMP`/`TMP` (always
overrides) and, on Windows, `<computers>/command-sandbox/cache/<hash>` for npm, Yarn, pip, uv
and `XDG_CACHE_HOME` (only when the command did not choose its own).

### macOS: `sandbox-exec`

`/usr/bin/sandbox-exec -p <profile> -- <argv>` (fixed path, never PATH). The profile:

```
(version 1)
(allow default)
(deny file-write*)
(allow file-write* (subpath "<each writable root>") <tty, null and fd devices>)
(deny appleevent-send)
(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd"))
; when network is denied:
(deny network-outbound (remote ip)) (deny network-inbound (local ip)) (deny network-bind (local ip))
```

Writable roots on macOS add `/private/tmp`, `/private/var/tmp`, the real `os.tmpdir()`, and
`~/Library/Caches`, `~/.cache`, `~/.npm`, `~/.cargo/{registry,git}`, `~/go/pkg/mod`.
Paths are resolved with `realpath` (`/var` → `/private/var`) and quoted; a path with a newline or
NUL is refused. Apple Events and LaunchServices are denied so a command cannot ask another app
(Terminal, Finder, `open`) to write on its behalf.

Known gaps to close before default ON: `(allow default)` still allows other Mach services;
`launchctl` job submission and other XPC brokers have not been audited. The next step is a
deny-default profile with an explicit service list, measured against common tools.

### Linux: bubblewrap

When `bwrap` exists at a fixed path (`/usr/bin`, `/usr/local/bin`, `/bin`) and a probe with the
same namespaces succeeds (distributions can forbid unprivileged user namespaces):

```
bwrap --die-with-parent --new-session --unshare-pid --ro-bind / / --dev /dev --tmpfs /dev/shm
      --proc /proc --bind <root> <root>... [--unshare-net] --chdir <cwd> -- <argv>
```

Later binds win, so the read-only root comes first. Missing bind sources (an absent cache) are
dropped; only the options before `--` are inspected, never the command's own words. The
sandbox dies with its parent, so the existing process-group kill still ends the whole tree.
Writable roots add `/tmp`, `/var/tmp`, `~/.cache`, `~/.npm`, `~/.cargo/{registry,git}` and
`~/go/pkg/mod`. Without a usable `bwrap`, the command runs as today after the stderr notice
"Command sandbox unavailable: bubblewrap (bwrap) is not installed…".

### Windows: low integrity inside the existing Job Object

`spawnOwnedCommand` already starts a small wrapper that waits on a private pipe until Desktop
assigns it to a kill-on-close Job Object. With the sandbox on, Desktop then lowers the waiting
wrapper's primary token to the Low mandatory level (`SetTokenInformation(TokenIntegrityLevel)`
through Koffi, no new native binary) before sending the command; the command and every
descendant inherit that token. Lowering cannot be undone by the child, and a failure kills the
Job and refuses the command ("could not restrict this command; it did not run").

Windows' No-Write-Up policy then refuses writes to everything with the default (Medium) label:
the user's profile, documents, other drives' user folders, HKCU (except `AppDataLow`) and other
processes (no handle injection, no window messages to higher windows). The allowlist is the
folders' own ACL: Desktop labels each writable root with the inheritable Low label
`S:(ML;OICI;NW;;;LW)` through `SetNamedSecurityInfoW`, which also propagates to existing children.
`LowIntegrityLabelStore` (`<computers>/command-sandbox/labeled-folders.json`) records only the
folders Desktop labeled; turning the setting off restores them (explicit Medium label), and a
folder the owner had labeled Low already is never tracked or restored.

Measured on a Windows 11 development PC (low token in a Job): `cmd`, Windows PowerShell 5.1,
PowerShell 7, Node.js and Git for Windows' `git.exe` run normally; writes in the labeled
workspace and its subfolders succeed; writes beside it and in the profile fail with access
denied; receipts, streaming and kill-on-close are unchanged.

What stays open on Windows (the strongest safe subset without new native code):
- Git Bash and every MSYS2 program cannot start at Low integrity (the MSYS runtime cannot create
  its object directory). With the sandbox on, the native computer reports `powershell.exe` as
  its shell and refuses MSYS executables with a clear message instead of running them
  unrestricted. Git hooks that need `sh` fail.
- Network denial cannot be enforced, so it fails closed: a command whose policy is
  `network: "deny"` (the owner's setting or the turn) is refused before it starts ("This
  command must run without network access… It did not run."), never run with network access.
  Assessed options, none usable without administrator rights inside the existing launcher:
  WFP filters (`FwpmFilterAdd0`) and Windows Firewall rules need an administrator; a Low or
  restricted token does not limit sockets; an AppContainer without the `internetClient`
  capabilities would block the network but must be chosen at `CreateProcess` (the launcher
  lowers an already started wrapper, and Node's `spawn` cannot pass the attribute), and it
  also blocks ordinary reads of the owner's profile and projects unless each folder gets an
  AppContainer entry. The host reports `networkControl: false` on Windows, refuses to save a
  new network block there, and Settings hides that switch unless an earlier stored block has
  to be turned off. AppContainer stays the phase 2 option for both network and reads.
- Reads are not restricted, as on the other platforms.
- Any Low-integrity process on the PC (rare: some document viewers' protected modes) could write
  in a labeled folder. AppContainer with a per-Mico capability SID would remove that and add
  network control, but needs `CreateProcess` with a security-capabilities attribute, which
  Node's `spawn` cannot pass; it is the phase 2 option.
- Brokered escapes through COM servers that accept Low callers have not been audited.

### Engines' own sandboxes

Mycellios already starts Codex and Claude Code without their command tools: Codex's app server
runs every thread and turn with `approvalPolicy: "untrusted"` and a named permission profile
whose filesystem is read-only and whose network is disabled; Claude Code runs with
`--tools ""` (or `--restricted`), `--permission-mode dontAsk` and only the app's MCP tools. All
commands therefore pass through the app's executor and this sandbox. Behind the flag, Claude
Code also gets `--settings {"sandbox":{"enabled":true,"allowUnsandboxedCommands":false},
"permissions":{"disableBypassPermissionsMode":"disable"}}` (`--settings` still applies in
restricted mode) as defense in depth. Codex keeps its existing profile, which is already its
most restrictive mode; nothing is relaxed.

### Owner setting

Per PC: `command-sandbox.json` in Desktop's user data (`{ enabled, network }`, default
`{ false, "allow" }`). `startHostComputerServer` honors it only when
`MYCELLIOS_COMMAND_SANDBOX=1`; otherwise it reports `available: false` and refuses to enable.
IPC `desktop.computer.commandSandbox` / `setCommandSandbox` (preload `computer.commandSandbox`,
`computer.setCommandSandbox`) read and change it; a change applies to the next command, never a
running one. Turning it on only restricts the Micos, so no native confirmation is needed.
Settings → Computer shows "Restrict commands" (and "Block network for commands" where the PC
can enforce it) only when Desktop reports the sandbox available; a pending save blocks leaving
Settings, and a failed save keeps showing the state Desktop confirmed, with an error. Default
ON for new installs only after each platform's qualification below passes.

## Password managers

`packages/adapters/src/password-manager.ts` reads credentials from the 1Password CLI (`op`) or
the Bitwarden CLI (`bw`) already installed and signed in on the PC, instead of secrets pasted into
chat.

- Discovery: PATH lookup of `op`/`bw`; on Windows only real executables (`op.exe`, the standalone
  `bw.exe`), since npm's `bw.cmd` cannot run without a shell.
- Status and search return metadata only (id, title, vault, field labels). Bitwarden's list
  returns whole items; values are dropped as soon as they are parsed.
- `read(item, field, purpose)` calls the owner approval first, for that exact item and field;
  refused, malformed ids or field labels never reach the CLI. 1Password reads use the exact
  `op://<vault id>/<item id>/<field>` reference; Bitwarden uses `bw get <field> <id>` or the
  item's custom field.
- Values never travel in arguments, errors or logs. CLI stderr is drained and dropped (it can
  quote item data). The CLI gets a minimal environment (no backend or unrelated secrets).
- The result is a `RevealedSecret`: printing or serializing it shows `[redacted]`; `reveal()`
  returns the value; `redactions` holds the raw, base64, base64url, URL-encoded and per-line
  forms that the caller registers with the existing redaction path (`registerRedactions` /
  command-journal secrets) before the value reaches a command or model.
- Bitwarden unlock: the master password goes to `bw unlock --raw --passwordenv` through one
  environment variable; the session stays in memory for at most 30 minutes, until `lock()` or
  quit. `lock()` also runs `bw lock` for a session Mycellios opened, so the vault returns to the
  locked state it was found in.

Original plan (kept for reference; the built tools below replace it):
1. A Mico calls a `credential_request` tool with a manager, a search text, the field and a
   purpose. Desktop answers with matching titles only.
2. Desktop shows a native dialog (not the web page): Mico name, item title, vault, field and the
   Mico's purpose as quoted untrusted text, with "Allow once" and "Deny". 1Password's own app
   prompt (Windows Hello, Touch ID) appears on top when its desktop integration is on.
3. On Allow, the value goes into the same path as a saved command credential: an environment
   variable for the next command, redacted from output, never written to the transcript. It is
   sent to the cloud only when the owner picks a destination that needs it (for example a
   connector login), through the existing encrypted secret handling.
4. Every approval is per item and field; "remember for this conversation" can come later.
5. Locked or signed-out managers show a native action: open 1Password, or a native Bitwarden
   unlock prompt.

### Mico tools (built, behind the flag)

`password_search` and `password_use` (`packages/adapters/src/password-manager-host.ts`, host
method `passwordManager`):

1. Offered only when the PC's environment reports `passwordManager: 1`: flag on, a CLI
   installed, and the owner's separate opt-in (Settings → Computer, "Passwords from your
   password manager"; turning it on needs a native confirmation, and it is bound to the PC
   consent like app control). The executor offers them only to the owner's own turn with their
   own Mico on This PC: never routines, workflows, webhooks, background runs, channels, member
   turns, groups, task conversations or isolated project work. Older Desktops never advertise
   it, so they never receive the method.
2. `password_search` returns titles, vault names and field labels; the host keeps the item
   metadata (including the vault id) for that run. `password_use` names an item from that
   run's search, a field, a purpose and an upper-case variable name (reserved names such as
   `PATH`, `NODE_*`, `LD_*` and `MYCELLIOS_*` are refused).
3. Desktop shows a native dialog over its window (not the web page), one at a time: the Mico's
   name, the item title and vault as the manager reported them, the field, the variable and
   the Mico's purpose as quoted untrusted text (control and direction characters removed),
   with "Deny" (default, also Escape) and "Allow once". It closes when the request ends.
4. On Allow the value stays on the PC: it becomes that environment variable for the same run's
   later journaled commands only, left out of the command fingerprint, and the command journal
   redacts its raw, base64, base64url, URL-encoded and per-line forms from output and
   receipts. The tool result only says that the variable is set. A workspace file that
   contains the value cannot be read back with `read_file` and is left out of workspace copies.
5. Values end with `cancelRunWork`, stop, after 30 minutes, when the opt-in or PC access is
   turned off, on an account change and when Desktop quits; turning the opt-in off also locks
   Bitwarden again. A denial or an ended turn returns a clear tool error and reads nothing.

6. Locked Bitwarden: a search or use that finds the vault locked opens Desktop's native unlock
   prompt (a small modal window owned by main, with a local page and its own preload, never the
   web app), at most once per run and one prompt at a time. It names the Mico, takes the master
   password, hands it straight to `bw unlock` and keeps nothing; three wrong passwords, Cancel,
   Escape or the end of the request close it. Only that window's webContents can answer. The
   session lives in native main memory only (never logged, sent or written), for 30 minutes at
   most, and is locked again when the run that opened it is cancelled or stopped, and on every
   event that clears password values (opt-in or PC access off, account change, quit). The
   owner can also unlock from Settings → Computer ("Unlock Bitwarden"), which lasts until the
   tools are turned off or the 30 minutes end. A signed-out Bitwarden gets guidance to run
   `bw login` once in the owner's own terminal; Mycellios never signs in for them.
7. 1Password locked or without CLI integration (`op whoami` fails): the tool result carries
   guidance, and Settings → Computer shows "Open 1Password", which opens the app through its
   URL scheme (`onepassword://settings`; the scheme is not documented beyond opening the app).
   The owner unlocks it and turns on Settings > Developer > Integrate with 1Password CLI, after
   which `op` asks through the app's own prompt. Mycellios never types credentials.

Still open: a command the owner allowed can use the value as it likes (including sending it
over the network), and the prompt says so; "remember for this conversation"; qualification in
the installed app with real 1Password and Bitwarden accounts.

## Qualification before default ON

- Windows: `desktop-command-sandbox.test.ts` real tests pass (writes outside the workspace
  blocked, workspace/temp writes kept, receipts kept); repeat in the installed Desktop (Electron
  as Node for the wrapper) with a linked project on another drive, `npm install`, `git commit`
  (hooks), Python venv creation and a long-running server stopped by Stop.
- macOS 13+: the darwin real test, then the same list in the installed app on Apple Silicon and
  Intel, plus `open`, `osascript` and `launchctl submit` escape attempts.
- Linux: the bubblewrap real test on a distribution that allows user namespaces and the warning
  path on one that does not (for example Ubuntu 24.04 with its AppArmor restriction).
- Normal workspace work unchanged: the Mico's usual build/test commands on each platform.

## Verification

`npx vitest run packages/adapters/src/command-sandbox.test.ts
packages/adapters/src/desktop-command-sandbox.test.ts
packages/adapters/src/password-manager.test.ts
packages/adapters/src/password-manager-host.test.ts
packages/adapters/src/host-computer-command-sandbox.test.ts
apps/desktop/src/password-approval.test.ts
apps/desktop/src/password-unlock.test.ts
apps/web/src/pages/settings/ComputerUseSettings.test.tsx` plus the existing
desktop-sandbox-command, desktop-process-tree, native-command-journal and host-computer tests.
