# Headless Linux server execution host

Status: in progress.

## Overview

Allow an account owner to run Mycellios Agent's local execution host on a headless Linux server (target: Debian 13 trixie and Ubuntu 24.04+, `x86_64`, `systemd`, no X11/Wayland display and no Electron) so their Micos can execute their agent loop and local tools (shell, files, workspaces, native CLIs) on that server while the user interface stays on their PC, Mac, phone, or browser.

The host connects to Mycellios exclusively over the existing outbound Desktop relay (`POST /api/desktop-relay/*`). It opens no public listening ports and requires no reverse proxy, domain, or TLS certificate on the Linux server.

## User flow

1. In the signed-in Mycellios Agent app (web, Desktop, or mobile) under **Settings → Computer use → Your PCs**, the owner clicks **Add Linux server**.
2. The app creates a short-lived, single-use enrollment claim via `computer.createServerClaim` and presents one copyable shell command:
   ```bash
   { echo MYCELLIOS_CLAIM=<claim>; curl -fsSL <install-url>; } | sudo bash -s
   ```
   (When the active Agent origin is not the default hosted URL `https://www.mycellios.com/agent`, `-- --server <origin>` is appended after `bash -s`.)
3. On the Linux server, running that command:
   - Installs or updates the headless runtime under `/opt/mycellios-server` (isolated from `/opt/mycellios`, which may host the contribution node) and links `/usr/local/bin/mycellios-server`.
   - Creates a dedicated unprivileged system user (`mycellios-server`), private state directory `/var/lib/mycellios-server` (`0700`), and workspace directory `/var/lib/mycellios-server/micos` (`0700`).
   - Passes the claim to `mycellios-server login --claim-stdin` on stdin (never argv or exported environment), redeeming it for a long-lived, revocable device credential bound to the account and this server's `deviceKey`.
   - Installs and starts `mycellios-server.service` under `systemd`, waits until the server reports `online`, prints confirmation, and exits `0`.
4. The Linux server appears in **Your PCs** (platform `linux`, hostname or custom name set via `mycellios-server name <name>`) and in each Mico's **Home PC** selector (`MicoHomePc`). Selecting it routes that Mico's `This PC` turns and tools to the Linux server.
5. The owner can revoke the Linux server at any time from **Your PCs** (or from the server via `mycellios-server logout`), immediately cutting its relay connection and invalidating its stored credential.

## Architecture

### Model credentials and display independence

- **Hosted / account Pi models**: The cloud worker wraps `AgentRunRequest.model` in `desktopModelAccess` (`DesktopAgentRuntime` → `DesktopAgentHost` → `PiAgentRuntime`). Provider API keys, OAuth tokens, and Mycellios Credits holds/receipts stay in the cloud worker; the Linux server receives only streamed model batches over the relay RPC channel.
- **Native CLIs (Codex, Claude Code, OpenCode, ACP agents)**: Run directly on the Linux server if installed and signed in locally (for example, via device-code sign-in where supported). No browser or X11/Wayland display is assumed; `createDesktopAgentEngine` runs with an empty `NativeAccountHost` so browser-launch sign-in fails closed cleanly.
- **Zero Electron**: The headless entrypoint reuses the plain-Node modules (`AccountComputerConnection`, `DesktopRelayClient`, `prepareHostComputer`, `startDesktopExecutor`, `setup-store`, `diagnostics`, `createDesktopAgentEngine`). It never imports `electron`, `electron-updater`, `koffi`, or `@sentry/electron`.

### Database schema (additive, rollback-safe)

Two new tables are added via an additive Prisma migration (`20261210120000_headless_linux_server`), with Row-Level Security enabled and policies matching existing `desktop_devices` conventions:

1. `desktop_enrollment_claims` (`DesktopEnrollmentClaim`)
   - `id` (cuid PK), `userId` (FK → `user`, cascade), `spaceId` (FK → `space_members`, cascade), `claimHash` (unique SHA-256 hex), `expiresAt` (timestamp), `redeemedAt` (nullable timestamp), `revokedAt` (nullable timestamp), `createdAt` (timestamp).
   - Stores only `sha256("mycellios-server-claim-v1\n" + rawClaim)`.
   - Never stores the plaintext claim.
2. `desktop_device_credentials` (`DesktopDeviceCredential`)
   - `id` (cuid PK), `userId` (FK → `user`, cascade), `deviceKey` (64-char hex `desktopDeviceKey(deviceId)`), `tokenHash` (unique SHA-256 hex), `name` (nullable text), `platform` (text, default `'linux'`), `createdAt` (timestamp), `lastUsedAt` (nullable timestamp), `revokedAt` (nullable timestamp).
   - Stores only `sha256("mycellios-server-token-v1\n" + rawToken)`.
   - Never stores the plaintext credential or the raw `deviceId`.

No existing tables, columns, constraints, or triggers are modified, so the serving release continues operating unchanged during deploy and rollback (`verify-migration-compat-db.ts`).

### API contracts and endpoints

- **Authenticated owner RPC (`computer.*`)**:
  - `computer.createServerClaim`: Owner-only. Rate-limited per user (10/min) and bounded active unredeemed claims (at most 10; expired claims pruned). Issues a 256-bit `mcs_claim_<base64url>` token valid for 15 minutes, persists only `claimHash`, and returns `{ claim, expiresAt, installUrl, serverUrl }`.
  - `computer.revokeDevice`: Owner-only. Input `{ deviceKey }`. Marks all active `desktop_device_credentials` for `(actor.userId, deviceKey)` as revoked, immediately disconnects any live broker sessions for that `(userId, deviceKey)` across all owned Spaces, and records `offline` presence.
  - `computer.devices`: Extends each `DesktopDeviceState` entry with optional `revocable?: boolean` (true when an active headless device credential exists for that `deviceKey`), preserving compatibility with older clients and servers.
- **Unauthenticated claim redemption (`POST /api/desktop-relay/claim/redeem`)**:
  - Requires `x-mycellios-desktop: 1` and no `Origin` header (rejects browser CSRF with `403`).
  - Rate-limited per client IP (10/min) and globally (100/min).
  - Body `{ claim, deviceId, deviceName?, platform? }`.
  - Atomically marks the matching unexpired, unredeemed, unrevoked claim as redeemed (`WHERE claimHash = $1 AND redeemedAt IS NULL AND revokedAt IS NULL AND expiresAt > now()`) inside a database transaction. Any invalid, expired, revoked, or already-used claim returns a uniform `401` (`Invalid or expired enrollment claim.`) with no oracle.
  - Issues a 256-bit `mcs_dev_<base64url>` credential, inserts `desktop_device_credentials` storing only `tokenHash` and `deviceKey = desktopDeviceKey(deviceId)`, upserts the device registry row (`desktop_devices`) so it is immediately visible, and returns `{ token, userId, deviceKey, name, platform }`.
- **Installer script route (`GET /api/desktop-relay/install-server.sh`)**:
  - Public, read-only script endpoint returning `deploy/linux/install-server.sh` with `content-type: text/x-shellscript; charset=utf-8` and `cache-control: no-store`.
- **Device credential authentication on `/api/desktop-relay/:action`**:
  - Accepted ONLY when `Authorization: Bearer mcs_dev_...` is sent with `x-mycellios-desktop: 1` and no `Origin` header.
  - Looks up `tokenHash` with `revokedAt IS NULL`, resolves the requested Space (the request's Space header, or the default Space), and requires `spaceRole === "owner"`.
  - Sets `sessionId = "device-cred:" + credential.id` and carries `deviceKey = credential.deviceKey`.
  - On every relay action carrying `deviceId` (`account`, `bind`, `poll`, `channel`, `result`, `release`, `upcoming`, `revoke`), verifies `desktopDeviceKey(deviceId) === session.deviceKey`, failing closed with `403` on mismatch.
  - On `POST /api/desktop-relay/revoke` authenticated by a device credential, also revokes that `DesktopDeviceCredential` row in PostgreSQL so `mycellios-server logout` permanently invalidates the token server-side.
  - Rejected on `/api/desktop-relay/private-model`, `/rpc/*`, `/api/auth/*`, and all non-relay endpoints.

### Headless CLI and runtime (`mycellios-server`)

Bundled as a self-contained Node ESM file (`dist/mycellios-server.mjs`) with zero Electron imports:

- `mycellios-server run [--state-dir <dir>]` — Foreground daemon run by `systemd`: starts loopback `HostComputerServer` (`127.0.0.1`), `createDesktopAgentEngine`, and `AccountComputerConnection` (`agentExecution: 1`, `skipSessionRenew: true`, custom device name support), writes a private runtime status file (`status.json`, mode `0600`) for `status` inspection, and releases cleanly on `SIGTERM`/`SIGINT`.
- `mycellios-server login (--claim-stdin | --claim <token>) [--server <url>] [--name <name>] [--state-dir <dir>]` — Computes and freezes `desktopDeviceId(stateDir)`, redeems the claim against `POST /api/desktop-relay/claim/redeem`, writes `device-credential.json` (`0600`) and host consent atomically, and never echoes the claim or token. `--claim-stdin` is used by the installer so secrets never appear in argv/ps/sudo logs; `--claim` is supported for interactive terminal use with a warning if preferred, or stdin when piped.
- `mycellios-server status [--state-dir <dir>] [--json]` — Reports enrollment state (server URL, device key, device name), daemon/relay online state, and systemd unit status when applicable.
- `mycellios-server name <name> [--state-dir <dir>]` — Validates and persists the display name (1–128 printable chars) in `device-credential.json`; the running daemon reloads it on the next relay heartbeat or reload/restart.
- `mycellios-server logout [--state-dir <dir>]` — Calls `POST /api/desktop-relay/revoke` with the stored device credential (best effort if offline), revokes local consent, and removes `device-credential.json` and `status.json`.
- `mycellios-server restart` — Restarts `mycellios-server.service` via `systemctl restart mycellios-server.service` (or prints guidance if not managed by systemd).

## Threat model

| Threat | Mitigation |
|---|---|
| **Claim leaked in `sudo` logs, `ps`, or shell history** | The UI command pipes `{ echo MYCELLIOS_CLAIM=<claim>; curl -fsSL <url>; } \| sudo bash -s`. `echo` is a shell builtin; `sudo` only logs `bash -s`. `install-server.sh` passes the claim to `mycellios-server login --claim-stdin` over stdin via builtin `printf`, immediately `unset`s variables, and never writes the claim to disk or logs. |
| **Claim brute-force or replay** | 256-bit random token, 15-minute TTL, stored only as SHA-256 hash, atomic single-use conditional DB update, per-IP and global rate limiting on redeem, per-user rate limit and active cap on creation, uniform `401` response on any invalid/expired/used claim. |
| **Cross-account enrollment or hijacking** | Claim binds strictly to the authenticated creator's `userId`. Device credential binds strictly to `(userId, deviceKey)`. Relay verifies `desktopDeviceKey(deviceId) === credential.deviceKey` on every action and restricts Spaces to `spaceRole === "owner"`. |
| **Credential theft broadening account access** | `mcs_dev_*` bearer tokens are accepted ONLY by `/api/desktop-relay/:action`. They are rejected by `/rpc/*`, `/api/auth/*`, `/api/desktop-relay/private-model`, billing, API keys, and all other routes. |
| **Local host privilege escalation or snooping** | Service runs as unprivileged user `mycellios-server` with `systemd` hardening (`NoNewPrivileges=true`, `PrivateTmp=true`, `ProtectSystem=strict`, `ProtectHome=true`, `ReadWritePaths=/var/lib/mycellios-server`). State directory is `0700`; credential file is `0600` written atomically with `O_NOFOLLOW` protection. |
| **Revoked server staying connected** | `computer.revokeDevice` sets `revokedAt` in PostgreSQL AND synchronously calls `broker.revokeDevice(userId, deviceKey)` across all Spaces, terminating open polls and agent channels immediately. Periodic rechecks also fail closed on `401`. |
| **Inbound network attack surface** | Zero external listening sockets. Local `HostComputerServer` binds strictly to `127.0.0.1` and requires a 256-bit local bearer token and no `Origin` header. |
| **Installer tampering / supply chain** | `install-server.sh` downloads a version-pinned release tarball over HTTPS (`https://` enforced, or explicit local file path for offline/container testing) and verifies its SHA-256 digest before extracting into `/opt/mycellios-server`. |

## Packaging and release integration

- `apps/desktop/scripts/build-headless-server.mjs` bundles `apps/desktop/src/headless/cli.ts` with `esbuild` into `apps/desktop/dist/mycellios-server.mjs` (plain Node 24 ESM, zero Electron externals) and verifies syntax (`node --check`) and zero `electron` references.
- `apps/desktop/scripts/package-headless-server.mjs` produces `mycellios-server-<version>-linux-x64.tar.gz` and its `.sha256` checksum containing `lib/mycellios-server.mjs`, `lib/node_modules/@koromix/koffi-linux-x64` (the native process/file-handle binding the bundle loads at startup), `bin/mycellios-server`, and `systemd/mycellios-server.service`. It starts the staged bundle from its own directory before archiving, so a missing runtime import fails packaging instead of the server.
- `deploy/linux/install-server.sh` pins the release version/source (configurable via `MYCELLIOS_SERVER_TARBALL_URL` + `MYCELLIOS_SERVER_TARBALL_SHA256`, or `--tarball <path>` for local/offline installs) until the unified Linux release workflow publishes the tarball to the release mirror.

## Verification plan

1. Unit & HTTP tests for claim creation, single-use atomic redemption, expiry, hash-only storage, rate limiting, and cross-account denial.
2. Unit & HTTP tests for device credential relay auth, strict `deviceKey` binding, non-relay route rejection, and immediate revocation (both app-initiated `revokeDevice` and CLI `logout`).
3. Headless server tests verifying startup without Electron, `login` / `status` / `name` / `logout` CLI lifecycle, `0600` file permissions, and end-to-end execution through a live relay fixture (executing a tool/agent operation on the headless host).
4. Web UI tests (`PcDevices.test.tsx`) verifying the "Add Linux server" dialog/command generation (stdin-only claim) and device revocation button.
5. Installer & systemd unit tests (shell syntax check `bash -n`, dry-run / container or temp-dir verification, claim stdin handling).
6. Repository gates: `verify:private-terms`, `verify:structure`, `verify-ddl-locations`, Agent TypeScript typechecks (`api`, `web`, `worker`, `desktop`), affected Vitest suites, headless bundle build & check.
