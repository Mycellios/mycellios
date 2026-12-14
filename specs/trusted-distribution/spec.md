# Distribute Mycellios through trusted, owned channels

Status: phased rollout. Windows signing and idle installation require separate qualification.

This spec covers how Mycellios reaches people beyond the hosted web app:
self-hosted servers, Desktop installers that operating systems trust and that can
update unattended, a native iPhone app and a public status page. It builds on
`cross-platform-release` (one source revision, immutable releases),
`desktop-manual-updates` and `windows-update-recovery` (verified manual updates),
`desktop-macos` (ad-hoc Mac previews), `agent-mobile-install` (the installed web
app on phones) and `legacy-name-migration`, whose phase 7 asks for Mycellios-owned
images, install script and update source; phase 1 here is that plan in detail.
Linux packages, the Android host and the download catalog stay as they are.

## Existing behavior

- Windows defaults to unsigned previews and macOS to ad-hoc previews.
  Both require an explicit owner action. The signed Windows channel adds
  Authenticode verification to the catalog SHA-256. Microsoft publisher
  configuration and idle updates are separate switches, both off by default.
- Engine owns the release workflow. Agent owns the packager and update worker.
  See the [Agent release guide](https://github.com/Mycellios/agent/blob/main/src/agent/docs/desktop-release.md).
- Self-hosting follows the upstream project. In `src/agent/infra/compose`,
  `install-images.sh` downloads its compose files from the upstream repository by
  default (its `<LEGACY>_DOWNLOAD_BASE` variable, written with the placeholder of
  `legacy-name-migration`), and `docker-compose.images.yml` and
  `.env.images.example` default to the upstream `app` and `computer` images on
  `edge`. `packages/core/src/self-update.ts` and `compose-update.ts` name the
  upstream repository and image path as the official update source; the updater
  lists tags with `git ls-remote` and accepts only `v<semver>`, while this
  repository tags releases `desktop-v<version>-windows-preview`
  (`scripts/publish-installer-release.mjs`). `src/agent/docs/self-host.md` tells
  people to fetch that installer and run pnpm commands, and Desktop's optional
  Docker stack (`apps/desktop/src/local-stack.ts`) ships the same compose file and
  asks for `v<Desktop version>` image tags, which nobody publishes for Mycellios.
  A self-hosted server therefore installs, and updates to, code that this
  repository does not build.
- Main already publishes `coordinator`, `agent`, `computer` and `supervisor` to
  `ghcr.io/mycellios/mycellios/*` as `sha-<commit>`, for linux/amd64 only, with
  the OCI revision label (`.github/workflows/deploy.yml`). The `agent` image bakes
  the production `/agent/` base path; the Dockerfile's default is `/`. No updater
  image, arm64 build or release tag is published.
- There is no native iPhone app. `src/agent/apps/android` is a WebView host that
  packages `apps/web` unchanged, with FCM push and a durable release key, built
  from the release revision (`android-release.yml`). The legacy Expo preview
  (`apps/mobile`) declares an iOS bundle identifier in `app.json`, but no workflow
  builds or publishes it, and `legacy-name-migration` proposes retiring it. On an
  iPhone people use the installed web app, which `agent-mobile-install` presents
  as a web app.
- No public page says whether the site, the Agent app, sign-in, downloads or the
  network work. The coordinator's `/health` reports status, revision and worker
  counts (`src/coordinator/server.ts`). Agent's public `/health` is a constant
  `{ ok: true }`, while `/ready` (database probe, degraded flag, revision) and
  `/internal/health` serve orchestration (`src/agent/apps/api/src/health.ts`); a
  constant answer stays green while the API fails, so it is no status signal.
  Nucleus checks health after each deploy and rolls back, and
  `installer-public-health.yml` re-verifies published downloads on manual
  dispatch only.

The reference desktop app (behavior reference only; PolyForm Noncommercial, no
copied code, prompts or text) notarizes Developer ID macOS builds, signs Windows
builds through a cloud signing service unlocked by the release workflow's OIDC
token (no stored key) and leaves Linux unsigned; its updater accepts only the
pinned publisher. It publishes one amd64 and arm64 server image with `latest`,
version and per-architecture tags, a compose file per release and a home-server
app store package. Its phone apps ship through TestFlight, the App Store and
Google Play. Its status page is a static site that a scheduled workflow builds on
GitHub Pages, so it stays up when the product does not, with labelled issues as
incidents and a public feed.

## Decision

Five phases, in this order; each ships alone. Phases 1 and 2 need no purchase.
Phases 3 to 5 start only after their open decision is settled.

1. Phase 1 — a Mycellios-owned self-host channel (`legacy-name-migration`
   phase 7).
   - Publish from main, on GitHub-hosted amd64 and arm64 runners, the server image
     `ghcr.io/mycellios/mycellios/app` (the existing Dockerfile with its default
     `/` base path), `computer` and `updater`. Tag each `sha-<commit>`, and the
     newest main `edge`. The packages allow anonymous pulls (open decision:
     making them public).
   - Each Desktop release also tags its commit `v<version>`, which the updater's
     release parser already accepts, and adds the `v<version>` image alias that
     Desktop's Docker stack already requests. An alias never rebuilds an image.
   - Switch the defaults. `install-images.sh` fetches its files from this
     repository's `src/agent/infra/compose` at the same tag. The compose files and
     `.env.images.example` name the Mycellios images. `self-update.ts` and
     `compose-update.ts` name this repository and image path. `self-host.md` uses
     npm and the new installer.
   - An existing install whose `.env` names the upstream image keeps it until the
     owner moves; the installer and the update panel offer the move once. The move
     refuses when the database lists a migration this repository lacks (an
     upstream release newer than the fork) instead of failing at startup.
   - Correct `desktop-release.md` to describe the real unsigned and ad-hoc release
     until phases 3 and 4 replace it.
   - Implemented: `self-host-images.yml` publishes `app`, `computer` and `updater` for
     amd64 and arm64 from main (`sha-<commit>`, `edge`; deploy.yml's amd64 `computer` is
     extended, never replaced), `installer-release.yml` adds `v<version>` and tags the
     commit once the Desktop release is public, and `desktop-release.md` describes the
     real release. The defaults now name this repository: `install-images.sh` fetches its
     files at the tag it installs (`edge` from main, `--release v<version>`), the Compose
     files and env examples name its images, the updater accepts only its `v<semver>` tags,
     and Desktop's Docker stack asks for its own version's images. Installs on the upstream
     images keep them until their owner moves: the installer asks once (recorded in `.env`),
     the updater sidecar offers `POST /move`, and Desktop's stack moves on its next start.
     Every move first runs the target image's migration check
     (`apps/api/src/cli/check-migration-history.ts`) and is refused, changing nothing, when
     the database records a migration the release lacks (`verify-migration-history-db.ts`
     on isolated PostgreSQL). Rollback restores the exact cached image, under its old name.
2. Phase 2 — a public status page.
   - A scheduled workflow on GitHub-hosted runners (every 5 minutes, which GitHub
     may delay) probes public endpoints only: the site `/`, the Agent app
     `/agent/`, a content-free Agent readiness read, the sessionless sign-in read,
     the coordinator's `/health` status and the stable download routes, using
     `installer-public-health.yml`'s ranged check.
   - Agent gains that readiness read: `ok` and `degraded` from the same database
     probe as `/ready`, with no revision or details, reachable through the public
     proxy. The constant `/health` stays.
   - The workflow builds a static page, `status.json` and an Atom feed and deploys
     them to GitHub Pages, outside the servers it reports on, with permissions
     limited to Pages and reading issues. Each run reads the published
     `status.json` as its previous state and keeps 90 days of hourly summaries, so
     it writes no commits. Two failed probes in a row mark a service degraded, four
     mark it down. Open decision: the address (default `status.mycellios.com`,
     which needs a DNS record) and public incident issues.
   - Incidents and maintenance are issues with a `status` label that maintainers
     open and close; the page and the feed carry them. The page shows state,
     response time and incident text, and links to the Live network page.
   - Implemented: `public-status.yml` runs `scripts/public-status.mjs` on that
     schedule, and Agent answers `GET /api/v1/status` (`/agent/api/v1/status` through
     the proxy) with only `ok` or `degraded`, reusing one database answer for 10
     seconds. A run deploys only while Pages publishes from GitHub Actions; until the
     owner sets that, the address and the `status` label, scheduled runs stop with a
     warning and a manual run builds the page as an artifact.
3. Phase 3 — signed Windows installers and unattended installs.
   - The owner completes [Microsoft identity validation](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)
     and creates an Artifact Signing Public Trust profile. Restrict the Entra
     application's Certificate Profile Signer role to that profile. Federate
     GitHub OIDC for `repo:Mycellios/mycellios:environment:windows-signing`.
     Restrict that GitHub environment to `main`. Never store a signing key or
     a client secret in GitHub. Use the actual legal publisher name only in
     release configuration.
   - Set the repository variables `WINDOWS_SIGNING_PUBLISHER`,
     `WINDOWS_SIGNING_CLIENT_ID`, `WINDOWS_SIGNING_TENANT_ID`,
     `WINDOWS_SIGNING_SUBSCRIPTION_ID`, `WINDOWS_SIGNING_ENDPOINT`,
     `WINDOWS_SIGNING_ACCOUNT` and `WINDOWS_SIGNING_PROFILE`. Keep
     `WINDOWS_SIGNING_IDLE_UPDATES_ENABLED` unset. Enable
     `WINDOWS_SIGNING_ENABLED=true` for the first signed release only when
     the profile and federation are ready. Branch, tag and expedited builds
     cannot use the signing environment. The coordinated release checks the
     exact main revision's CI before the Windows job.
   - The packager signs verified copies of the control and voice helpers before
     sealing their final digests. Verify every packaged EXE and compare the
     installed tree byte for byte with those executables. Require the generated
     NSIS uninstaller too. Both fresh and legacy-upgrade runs must pass with
     trusted Authenticode signatures, the same subject and timestamps. The
     versioned signature receipt is bound to the released installer hash.
   - Use an Internet download on an owned Windows PC. Verify the installer
     digest and expected Windows publisher, then install over the previous
     unsigned preview via Restart. Confirm the same profile, saved drafts,
     scheduled work, voice and desktop controls survive. Record the observed
     Windows prompts and per-file receipt. SmartScreen may still warn.
     Separately verify cancellation and restoration after a failed upgrade.
   - Only after this physical acceptance, set
     `WINDOWS_SIGNING_IDLE_UPDATES_ENABLED=true` for a subsequent signed build.
     Signing alone never changes the default. The public catalog keeps its
     legacy `automaticUpdates: false` contract for old clients. Only the local
     installed policy can authorize idle installation. Desktop verifies the
     running executable, staged SHA-256 and publisher. The worker checks again
     before and after Attachment Services and on relaunch. Never approve prompts
     automatically. Leaf certificates may rotate under the same subject.
   - Verify an idle transition between signed versions on an owned PC. Test a
     fresh profile, saved opt-out, unreadable preferences, a busy executor,
     unsaved changes and cancellation during the fifteen-second countdown.
     Require matching installed version and relaunch confirmation. Test unsigned,
     wrong-publisher, missing-timestamp and changed-byte rejection. Record each
     physical result separately from hosted Windows qualification.
   - For recovery, stop publishing new packages and restore the previous eligible
     signed catalog entry. Never replace immutable bytes or downgrade a signed
     client to a preview. Disable the idle flag for the next signed release.
     That flag is baked at build time and cannot turn off an installed client
     remotely. A subject change requires a separately reviewed transition build.
4. Phase 4 — notarized Mac builds.
   - Prerequisite (open decision): an Apple Developer Program membership
     (yearly fee), which also covers phase 5.
   - Both Mac builds sign every Mach-O in the bundle (the app, the local server's
     binaries and helpers) with a Developer ID Application identity and the
     hardened runtime, with only the entitlements Electron and the local server
     need. They notarize and staple the app and the DMG. Strict codesign, stapler
     validation and Gatekeeper acceptance become release gates on both
     architectures, and the pinned osx-sign adapter keeps its sequential scan.
   - `manual-update-macos.sh` adds a signer requirement (Developer ID with the
     pinned team) to its strict check; an ad-hoc install takes its first notarized
     update through Restart. That update changes the app's code identity, so macOS
     asks again for microphone and accessibility access and for the app's keychain
     item (Electron safe storage). The update prompt says so once; refusing the
     keychain item means signing in again on that Mac.
   - Unattended installs then follow phase 3's rules, on a writable app that macOS
     did not move to a temporary location.
5. Phase 5 — an iPhone app.
   - Prerequisite: the phase 4 membership and App Store review.
   - `apps/ios` mirrors `apps/android`: a WKWebView host over the packaged
     `apps/web` with the same exact-origin, main-frame and packaged-route checks
     and no tokens or cookies over the bridge; APNs push through the existing push
     outbox with encrypted, session-bound device records; foreground-only
     microphone for dictation and voice; a share extension that opens an editable
     draft and never sends; universal links into chats.
   - It builds on GitHub-hosted macOS runners from the release revision, with a
     build number derived from the Desktop version as Android's versionCode is. It
     ships to TestFlight first, then the App Store. The legacy Expo preview is
     retired, not published.
   - Apple can reject an app that is mostly web content. Native push, sharing and
     voice are why this app exists; a rejection leaves the installed web app as
     today.

Rejected:

- Publishing the Expo preview to the App Store: a second UI codebase that the
  repository plans to retire. The WebView host keeps one UI, as Android does.
- Mac App Store distribution: its sandbox blocks local CLI engines, PC control and
  the local server. Developer ID distribution keeps them.
- Unattended installs of unsigned packages trusted on the catalog hash alone: a
  compromised catalog or download host would install code silently. The signature
  is an independent identity check.
- Hosting the status page on the production servers: it would fail together with
  what it reports.
- Mirroring upstream images under Mycellios names: images come only from this
  source tree, with its revision label.

## Rules

- The release gates stay: one source revision, immutable artifacts, exact hashes
  and sizes, receipts, rollback and public download probes. Signing adds a check
  and never replaces a hash check.
- No platform turns on unattended installs before its signing phase qualifies.
  Saved opt-outs and unreadable preferences always win.
- No private key, certificate password or notarization key lives in the
  repository, logs or build artifacts; only the release job on main signs. Signing
  identities, legal names and Apple team identifiers live only in release
  configuration, never in commit messages, PR descriptions, issues or docs.
- Self-host defaults pull only images that this repository's workflows build from
  main. The updater never pulls a tag that is not a release of this repository,
  and rollback reuses the exact cached image, as it does today.
- Status probes use public endpoints only, with no credentials, account, model
  call or user content. The page publishes no traffic, account or usage figures.
- The iPhone host follows the Android host's bridge, push and permission rules.

## Verification

- Phase 1: installer and compose tests that the defaults resolve to Mycellios
  sources at the release tag, updater tests for this repository's tags (ignoring
  `desktop-v*`), the move's refusal on an unknown migration on isolated
  PostgreSQL, and an anonymous pull of each image. A fresh install on clean amd64
  and arm64 machines is reported separately.
- Phase 2: probe tests against a local fake service (up, slow, error, timeout,
  and two and four failures in a row), the page and feed build, a dry run of the
  workflow, and a test that the readiness read returns no details.
- Phase 3: helper and controller tests for valid, unsigned and wrong-publisher
  packages; release qualification that requires signatures. A physical unsigned
  to signed upgrade and an idle install are reported separately.
- Phase 4: strict codesign, stapler and Gatekeeper checks on both architectures
  in CI; self-update tests with a Developer ID signature. A physical upgrade from
  an ad-hoc install, with its prompts, is reported separately.
- Phase 5: bridge and origin tests mirroring Android's; APNs registration and
  outbox tests. A TestFlight build on a physical iPhone is reported separately.
