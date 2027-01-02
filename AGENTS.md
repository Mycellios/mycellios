# Mycellios repository rules

These rules apply to the complete repository.

## Product direction

- Product terminology: Spore is the official token; Credits (Créditos in Spanish)
  are the internal currency with 1 USD = 1 Credit for paid top-ups. Mico/Micos names
  user agents. Preserve historical ledger identifiers, balance precision and separate
  funding sources; this naming change does not launch the token or set its price.

- Verified account provisioning grants 200,000 promotional credit microunits
  (0.20 Credits / USD) once through `src/economy/welcome-credits.ts`. Keep the
  deterministic ledger id, verification gate and separation from referral rewards;
  never substitute a UI default balance for an authenticated wallet summary.

- Registration-free event demos are separately operator-enabled and expire within
  48 hours. `EventDemo` owns at most 50 cookie-scoped guests and one expiring 0.20
  Credit grant per admission, independently of verified-account welcome/referrals.
  Guest cookies authorize only event routes. The optional operator-keyed Agent
  bridge creates a separate expiring profile and restricted native model key;
  never replace regular SSO cookies or grant verified-account rewards. Preserve
  model/output caps, real managed price/holds/receipts, private chat isolation and
  the separate read-only presenter capability. Apply `eventDemoSchemaSql` with the
  migration owner and verify `tests/event-demo.postgres.test.ts` on isolated PG.

- Windows Agent Dev requires explicit `MYCELLIOS_DEV_FREE_ENABLED=true`, a pinned
  OAuth issuer and managed AntSeed. Keep its client outside general OAuth trust.
  Only the verified owner issues or revokes process-local Dev keys. Keys expire
  with the session and only list, quote and chat on the exact-zero free route.
  Keep the isolated dev: account free of grants and wallet access. Exercise
  `tests/dev-free-access.test.ts` and the managed provider tests.

- Registration-free web guest chat (`specs/guest-chat/spec.md`) stays off unless
  `MYCELLIOS_GUEST_CHAT_ENABLED=true` and `guestChatSchemaSql` exist; without them
  `GET /mobile/v1/guest/config` reports disabled. Guests get text only on the exact-zero
  `mycellios/managed/free` route under a `guest:<session>` account: no tools, Credits,
  grants, API keys or Agent rows, never a priced quote; refusal retries stay on exact-zero routes.
  The sole exception to native-only Free is this web guest route: guests keep the
  exact-zero AntSeed free pool (same adapters, probes and refusal retries as
  before), served only to `guest:<session>` accounts and only while GuestChat is
  configured; registered accounts never reach it and guests never reach native
  capacity. See `specs/managed-provider/spec.md`.
  Keep the HttpOnly SameSite=Strict cookie scoped to `/mobile/v1/guest`, the exact
  Origin on writes, no CORS, the signed proof of work per session and the session,
  prefix (HMAC digest, never the raw address) and global limits in one transaction.
  Store no content and log codes only. Verify `tests/guest-chat.postgres.test.ts` on
  isolated PG and `npx tsx scripts/verify-guest-chat-ui.ts`.

- Mycellios is an independent distributed inference runtime.
- The network vision includes phones, laptops, desktop PCs and servers as
  contributing compute nodes. Illustrations must reflect that role; distinguish
  the intended network from verified hardware and runtime support.
- Network overview illustrations use a distributed peer mesh, with mixed device
  types and multiple connections per node, rather than a fixed device sequence.
- The immediate product gate is a reproducible native route across two physical
  computers. Prefer fixes that unblock or measure that route over new surfaces.
- Do not present simulation, loopback or single-host execution as multi-host
  evidence.

## Repository structure

- Develop the app in https://github.com/Mycellios/agent. A regular Engine
  clone builds the native runtime and public site independently. Keep only
  the public self-host files, withdrawal list, changelog, pending notes and
  compatibility README in `src/agent`. Installed clients depend on those URLs.
  Use `node scripts/agent-source.mjs --sync <sha>` on a clean branch to pin a
  merged Agent main revision. Review and commit the staged inputs.
  For integration tests and installer builds, run `node scripts/agent-source.mjs --prepare`
  once in a clean disposable clone before npm installs. Use `--verify` to check
  the prepared workspace. Never commit the downloaded files. The release bot
  seals the version and complete Agent tree in `config/agent-release.json`.
  See `docs/DEVELOPMENT.md#agent-source-and-releases`. Keep the temporary npm
  workspace isolated from the native runtime's TypeScript build.
  Agent is a Control surface in the component boundary checker; the inference
  runtime consumes shared contracts and must not depend on Agent UI or Desktop.
  The native architecture gate follows that compiler boundary; Agent uses its
  own workspace typechecks, tests and builds. The component-boundary gate still
  inspects both workspaces and rejects native runtime imports of Agent code.
  Native source provenance follows the same boundary; Agent seals its own
  package inputs and outputs through Desktop release-continuity receipts.

- npm is the only supported JavaScript package manager. Commit
  `package-lock.json`; do not add pnpm or Yarn workspace/lock files.
- Keep root React and React DOM on the same exact version. The root Dependabot
  group updates them together, verify:structure checks their locked versions,
  and the compiled landing check verifies startup. The landing's React chunk
  stays within its own size budget and counts toward each route's startup limit.
- Keep current code inside its owned top-level area. Do not add a new top-level
  directory when an existing area is appropriate.
- Shared protocol and API contracts belong under `src/contracts`. Product
  surfaces consume contracts; contracts must not import a product surface.
- The Python data plane belongs under `python/distributed_runtime`. TypeScript
  launch/orchestration code belongs under `src/distribution`.
- The private Magnitude 8B expert worker authenticates the complete GGUF but
  budgets only its expert cache, decode workspace, transient reads and safety
  margin. Keep root weights and sequence history in the root budget. On macOS
  use the actual page size and fail closed when memory cannot be measured.
  Check test_dense_tiering, test_magnitude_moe and test_magnitude_peer.
- Cold Hugging Face checkpoint profiling runs inside the coordinator's memory
  budget. Use one HTTP download worker with Xet disabled for the profiler.
  Preserve the pinned revision and exact safetensors header inspection.
- Distribution Python requirements, portable-runtime policy, accelerator runtime
  probes and the three hashed wheel locks must agree. Regenerate locks from
  reviewed pip reports with `scripts/generate-portable-runtime-wheel-locks.mjs`;
  never edit artifact hashes by hand. Check `npm run node:runtime:check`, the
  portable-runtime-wheel-lock and accelerator-runtime tests, and affected Python
  HTTP tests on CPython 3.12 before changing those pins.
- Contribution adapters are ranked by pack, dedicated then shared memory, ignoring
  virtual displays (`src/node/hardware-selection.ts`). The DirectML fallback, the
  ROCm/DirectML choice and Linux CUDA stay behind the administrator rollout
  (`MYCELLIOS_ACCELERATOR_ROLLOUT` or `accelerator-rollout.json`) until physically
  qualified. Linux CUDA uses the pinned cu126 pack. On an idle Linux GPU, use
  the installed node entry point with `--prepare-linux-cuda` before requesting
  enrollment. Keep rollout off by default. Every backend still passes the FP16
  probe. Check `tests/accelerator-selection.test.ts` with the accelerator-runtime tests.
- Generated output, model caches and runtime state are not source.
- Product demo videos come from the `sidecars/demo-video` engine (run through the
  `scripts/demo-video` wrapper), not screen recordings.
  When asked for a demo, promo or social video of the app, start Mycellios Dev
  (`npm --prefix src/agent run dev:desktop -- --headless`), then run
  `npm run demo:dev`. It writes 16x9, 1x1 and 9x16 MP4s with voiceover under
  `runtime/demo-video/`. For a new video, copy `scripts/demo-video/dev/tour.json`
  (desktop) or `tour.mobile.json` (vertical) and run
  `npm run demo:video -- <screenplay> --dev --formats <list>`;
  `sidecars/demo-video/src/engine/schema.mjs` defines the screenplay. The first run
  installs the sidecar's locked dependencies; Chromium comes from
  `npx --prefix sidecars/demo-video playwright install chromium`. There is one engine:
  `--dev` and its sign-in live in the CLI-only `sidecars/demo-video/cli/`, which the
  render service never imports. Check the last frame of each scene before you share
  a video.

## Documentation

- The hosted landing privacy policy gets the public operator name and contact
  from the `MYCELLIOS_PRIVACY_CONTROLLER` and `MYCELLIOS_PRIVACY_CONTACT`
  repository deployment variables. The coordinator image passes them to the
  landing build. A missing value keeps the draft notice visible. Verify the
  rendered `/privacy` after promoting a policy revision.

- `README.md` is the entry point and `docs/README.md` is the documentation map.
- README artwork belongs under `assets/readme/`. Keep brand illustrations and
  conceptual diagrams distinct from screenshots or measured runtime evidence.
- Capability claims live only in `docs/STATUS_AND_EVIDENCE.md`.
- The public `/changelog` exposes the complete released Agent history from
  `src/agent/CHANGELOG.md`. Bundle recent releases and fetch the full history
  as a separate versioned asset; keep the changelog route within its bundle budget.
  Keep the order of release-prints.json and assign covers by oldest-first version
  from virtual:agent-changelog, independently of search and archive loading.
  Desktop auto release checks the local Photochrom reserve and attempts to add
  100 prints when 10 or fewer remain. Keep downloads out of web builds and
  page views. Test with node --test scripts/refill-release-prints.test.mjs.
  Keep upgrade instructions under their own headings
  and link each version directly. The in-app dialog consumes recent product notes
  from the same source and omits instructions for operators.
- Keep active documentation within the canonical set enforced by
  `npm run verify:structure`; update that gate intentionally when adding a
  durable document.
- Dated investigations, handoffs and completed specs are not active docs.

## Changes and verification

- The existing coordinator support assistant can opt into OmniRoute using
  `MYCELLIOS_SUPPORT_ASSISTANT_PROVIDER=omniroute`. Keep its dedicated
  server key, trusted HTTPS origin and fixed `antseed/free` route isolated from general chat,
  billing and the retired bot. Preserve admin controls, text-only SSE and
  the stored network model for rollback. Check `tests/support-assistant-api.test.ts`
  with a simulated provider. See docs/DEVELOPMENT.md for activation.

- Artificial Analysis is a private coordinator reference. Keep the API key
  server-side, refresh at most once per 24 hours, and replace the cache only
  after validating all pages. BenchLab ranks only explicit candidate slugs.
  An absolute `MYCELLIOS_MODEL_RANKINGS_PATH` enables private atomic v1
  slug lists for Agent every 12 hours and on new complete sources. Keep
  timestamps in milliseconds, scores private and eligibility local to Agent.
  With authorized `ARTIFICIAL_ANALYSIS_WEB=true`, enrich the free catalog
  from the two public pages without credentials. Match both ID and slug.
  `ARTIFICIAL_ANALYSIS_PRO=true` selects the detailed API instead.
  Use FrontierCode 2.0 for coding and
  AutomationBench-AA for workflows, never the retired coding/agentic indices
  or a general score in place of missing evidence.
  Scores do not authorize a model change, a fallback or a purchase. Check
  `tests/artificial-analysis.test.ts` when changing this integration.

- `npm run local:magnitude` is an opt-in, loopback-only Engine client
  (see `docs/DEVELOPMENT.md`). Keep it out of worker deployment, qualification,
  routing and settlement. The benchmark uses fixed prompts and reports only
  observed usage. Check `tests/magnitude-local.test.ts` and `tests/adapters.test.ts`.
  The separate whole-model slot requires `MYCELLIOS_MAGNITUDE_NODE` on a
  paired node and `MYCELLIOS_MAGNITUDE_APPROVALS` on the coordinator. Preserve
  exact GGUF and reference checks, sealed leases, session-bound qualification
  and single-slot admission. CPU stays unfunded. Credits require a separately
  approved physical CUDA device and the payer's bound hold. Check
  `tests/magnitude-network.test.ts` including its opt-in real CPU and isolated
  PostgreSQL cases as described in `docs/DEVELOPMENT.md`.
  The manual `magnitude-lfm2` executor pins LFM2.5-350M and 1.2B-Instruct Q8_0
  separately. Keep CPU as default, DirectML explicit with memory and FP16
  checks, and both outside automatic activation and billing. Preserve KV and
  convolution history on rollback. DirectML needs a contiguous committed KV
  prefix. Only the two-stage remote trial can share one GDLP connection with
  return port zero. Check `python/tests/test_magnitude_lfm2.py` and native GGUF
  preparation. Use `python -B -m tests.benchmark_magnitude_lfm2` from `python/`
  for fixed-reference timings, retaining separate evidence from each host.
  The source-only `distributed_runtime.magnitude_route` trial admits resident
  FP32 stages against live capacity and an explicit budget per host. Prefer
  a local fit, compare matching local timings only and require a fresh private
  tail receipt for a split. Only `--allow-disk` may page a complete local
  CPU stage in this trial. Recheck authenticated GGUF ranges on every read,
  keep both read slots within one encoded layer and reuse only one decoded
  FP32 layer. Check Q8_0 conversions bit for bit against the GGUF decoder.
  Cache only verified encoded batches within vacant request history space.
  Prefer mid-layer batches only if they fit together and total cached bytes
  match or exceed packing in read order. Reclaim space before admitting
  another request and clear the cache at zero requests.
  In the private selector, cap paged CPU prefill at 32 tokens per pass.
  Only `--allow-disk` accepts `--disk-context-tokens` for a shorter paged
  context. Default to 2048, reserve four full histories at the chosen cap,
  and check prompt plus output before queueing any member of a local batch.
  Keep resident and split trials at three and exclude paged timings from
  resident ranking. Use `inspect_native_gguf_stage` when a verifier also needs
  the parsed header. Authenticate afresh at launch and keep startup through
  the first warmup token separate from steady-state timings.
  Check `python/tests/test_magnitude_route.py` and `test_native_gguf_disk_tiering.py`.
  The source-only `distributed_runtime.magnitude_chat` trial uses a fresh
  private tail receipt, the pinned 1.2B Instruct tokenizer and template,
  authenticated loopback and one text turn at a time. Keep it separate from
  device-only chat, worker enrollment and billing. On macOS check live
  available memory with the locked psutil wheel. Verify `test_magnitude_chat.py`,
  `test_magnitude_lfm2.py` and the separate Agent Pi smoke test. For standby
  selection use only explicit private peers or operator-controlled `*.ready.json`
  receipts, fresh single-use generations and the same executor identities.
  Check `test_magnitude_route.py` and recovery.
  The source-only CPU trial `distributed_runtime.magnitude_moe` pins LiquidAI
  LFM2-8B-A1B Q8_0 separately. Keep it out of native stage admission, automatic
  routing and settlement. Pin the header before indexing expert banks, authenticate
  the complete file and verify every range read. Reuse one decoded expert and
  bound the encoded cache by whole experts. Report file traffic separately from
  physical disk I/O. Check `test_magnitude_moe.py` including the opt-in full-bank
  Transformers comparison in `docs/DEVELOPMENT.md`.
  The separate source trial `distributed_runtime.magnitude_peer` runs selected
  odd experts on one trusted worker with mutual TLS and the same pinned file.
  Bound shared GPU memory against both budgets. Reject missing completion
  receipts and device fallback. Check `test_magnitude_peer.py`.
  The opt-in `distributed_runtime.magnitude_moe_chat` uses the trusted leaf
  certificate's private IP and the pinned 8B tokenizer. Retain authenticated
  weights only. Retry a lost projection once per turn with the same identity,
  never a final receipt. Check `test_magnitude_moe_chat.py` and Agent's
  `verify-magnitude-split.ts --moe` against the private root.

- Hosted direct voice uses /v1/managed/voice with the authenticated Mycellios
  account and MYCELLIOS_VOICE_WALLET_SECRET shared only by Agent API and the
  coordinator. Keep the signature bound to the bearer, call id, time and cost.
  Reserve and settle through ManagedPurchases, capped at half available Credits,
  the operator request limit and 0.10 Credits. Only openrouter-realtime uses
  provider cost without a service fee. Omni calls use /v1/managed/omni,
  omni-v1 signatures and dashscope-voice with a 0.20 Credit cap including
  the standard 4% fee, still bounded by half the balance and the operator setting
  MYCELLIOS_OMNI_CALL_LIMIT_MICROUNITS (defaults to the general request limit).
  Lens uses /v1/managed/lens, a separate
  lens-v1 signature and provider, with the standard 4% fee inside the cap. Limit Lens admissions to 4 USD over a rolling 31 days,
  counting outstanding holds and at least 0.005 USD per settlement for budget
  purposes only. Verify managed-purchases.postgres.test.ts
  on an isolated database, including duplicate receipts and wrong payers.
  Voice and Omni reservations advertise `maxMinutes` (30). Agent keeps its
  15-minute ceiling when an older coordinator omits this field. At startup and
  every minute, the leader releases unreceipted voice holds after the advertised
  maximum plus five minutes for setup and settlement. Lens keeps 20 minutes.
  Keep the operator exposure uncertain, close the zero-token usage and reject late charges.
  Update this deadline together with the Agent call duration limit.

- The opt-in AntSeed text-to-video route uses the existing managed media wallet
  and a separate video-scoped gateway key. Only advertise it with the
  `video-bounded-v1` gateway overlay. Keep the submit-only alias, the exact
  approved upstream maximum, the durable intent and MP4, and receipt matching
  by key, job, seller and delivery tag. Read console receipts with the
  key-scoped session cookie alone, and authenticate media requests with the
  video bearer key. The video request cap defaults to
  0.30 Credits within the daily and lifetime budgets, independently of the
  text cap.
  The happywan-text-to-video model selects the Venice route for 10 or 30 seconds
  at portrait 480p and requires the separate Venice bounded contract header.
  Offer only durations the seller supports and bind the quote and gateway cap
  to the selected duration.
  Preserve legacy fal jobs and their receipt/retrieve paths. Check the managed
  AntSeed video tests.
  `MYCELLIOS_MANAGED_ANTSEED_IMAGE_VIDEO_ENABLED=true` adds HappyWan image-to-video.
  The worker supplies one PNG from the approved turn, up to 2 MB. A read-only
  quote may omit the frame, but execution requires it. Preserve the existing
  text-to-video model and the approved upstream ceiling.

- GitHub owner `Mycellios` is a personal account, outside the enterprise
  organization installer. Verify the existing `gh` identity and repository write
  permission for delivery; an `/orgs/Mycellios/installation` 404 is not evidence
  that this account lacks access. Never print credentials or change auth profiles.

- Apps authoring uses `specs/apps-standard/spec.md`, the versioned contracts in
  `src/agent/packages/contracts/src/app-*.ts` and the
  `src/agent/skills/create-mycellios-app` starter/guide. From `src/agent`, use
  `npm run apps:validate -- <bundle/app.json> [--previous <old/app.json>]` through
  the shared scheduler. Definition admission is not executor qualification,
  authorization or publication. Keep Apps v1 out of live services until those
  host boundaries are implemented and separately qualified.
  For the private installed-Desktop addon, run
  `node scripts/apps/verify-local-preview.mjs` from `src/agent` through the queue
  after building and preparing it. This checks the actual browser bundle against
  the preserved host styles; component fixtures alone do not qualify the addon.
  The optional `launch` block (`specs/apps-chat-launch-card/spec.md`) only describes how
  existing inputs appear on a chat card: no markup or code, thumbnails are hash-bound
  bundle PNG/WebP files ≤ 200 KB, every required input is on the card or has a default,
  and the priced step lists every input that feeds its quote. The validator and the
  `AppLaunchCard` component exist (props in, values and approved ceiling out, no RPC). The
  built-in video studio opens with `/video [topic]` or `offer_app` in an owner's private
  chat on a connected Desktop advertising `animationVideo: 1`. Keep admission and the
  PC-bound digest checks on the server. `MYCELLIOS_APP_LAUNCH_CARDS=false` disables it.
  Without Desktop, `true` opts into a fixed-price demo with no purchase or execution,
  or a local developer render if `MYCELLIOS_ANIMATION_ENGINE_DIR` points to the absolute
  `scripts/animation-video` directory with Chromium, FFmpeg and the pinned voice available.
  `render_animation` takes settings only from the approved zero-price card and the story
  from the model. Keep the unique per-run attachment receipt and the MP4 limit. Desktop
  stages the locked Three.js modules and fonts, uses isolated Chromium (2D fallback),
  the shared local voice and a hash-checked FFmpeg download on first use. Keep SVGs in
  the `art.mjs` allowlist and decode into bitmaps only. Preserve the subtitle and film
  finish switches. The optional AI video price request uses the owner's managed catalog
  and a separate media approval for the actual model, duration and Credit ceiling.
  Never use a shared key or fall back to paid media after a local choice.
  Keep video and voice samples on the host's fixed list, loaded on request. Apps v1 still
  admits only PNG/WebP thumbnails. Regenerate the built-in previews with
  `node scripts/animation-video/make-look-thumbnails.mjs` (three ratios per style) and
  `node scripts/animation-video/make-voice-samples.mjs` (local Spanish voices). Check
  `node --test scripts/animation-video/animation-video.test.mjs` at the repository root.
  From `src/agent`, check the animation-host, animation-launch, animation-encoder,
  app-launch-offers, app-validation, app-bundle, AppLaunchCard, AppLaunchAskCard,
  media-generation-tools and media-approval tests and `node scripts/verify-app-launch-card-ui.mjs`.
  The first private Apps surface uses a fixed local Desktop video driver, not a
  public marketplace or arbitrary app executor. Preserve native account/Space/PC
  admission and revision-bound review; qualify the real local artifacts separately.

- Remote CI is the primary validation route; local validation is optional for fast
  feedback and never a prerequisite for uploading an authorized working branch.
  Choose local or remote once; do not wait for PC RAM or duplicate successful
  checks on the identical candidate. Keep branches small and integrate frequently.
  `.github/workflows/ci.yml` checks the actual PR/merge-group candidate and changed
  surfaces through `scripts/ci-proportional.mjs`, with locked npm installs only in
  affected dependency graphs, types and related tests. It retains `CI summary`.
  A main push whose tree equals its merged pull request head's, with that head's CI run
  successful, reuses it (`ci-reuse-pr-validation.mjs`); any doubt runs the full validation.
  Full suites remain paused. The receipt lists actual checks and NOT RUN items;
  related-test discovery is not proof of complete behavioral coverage. Security,
  auth, billing, migrations, dependencies and native changes retain focused gates.
  Validate the two PRE owner launcher Python files with
  `bash scripts/check-pre-owner-launcher.sh` after preparing Agent. Keep the
  synthetic identities inside its offline container and fail on skipped tests.
  For Desktop Turbo, keep the exact Agent helper paths in the proportional
  gate. Run the offline Python tests, Python and removal script syntax checks
  and Linux packaging test. These do not qualify physical GPU activation.
  Real release builds, artifact identity, rollback and health checks remain required.
  Production web/API/coordinator deploys go only through Jarvis. With
  `MYCELLIOS_UNIFIED_RELEASE=enabled`, the version-increasing main commit owns
  coordinated web and installer publication. The exact commit's Linux, macOS and
  Android packages can build alongside CI. Windows publisher signing and
  self-host image publication wait for CI. Installer publication requires its CI summary and
  image checks. The coordinated Jarvis request starts after CI and image
  publication. Start public readiness checks after Jarvis reports the exact
  revision deployed, allowing time for a full restore. Installer verification
  continues in parallel and still gates release notes and the next version.
  Hosted Agent API, worker, server executor and `hostedCoordinatorModules` changes can ship at the current
  product version while installers are pending. Check the complete product diff
  against isHostedOnlyChange in scripts/product-release.mjs. Keep the adapter
  allowlist narrow because Desktop imports other adapters. Require exact CI,
  images, Jarvis and matching Agent/coordinator readiness without querying the
  Desktop catalog for hosted admission or verification. Keep the catalog gate
  for the next product version. Mixed changes stay coordinated unless a reviewed
  config/hosted-compatibility.json pins the exact version base, integrated range
  and compatible client files. See specs/coordinated-product-release/spec.md.
  Never use that review to suppress native release notes. Verify with
  node --test scripts/product-release.test.mjs scripts/agent-source.test.mjs
  scripts/ci-fast-delivery.test.mjs.
  Agent `/agent/ready` includes the packaged version for those
  releases. Keep the repository-scoped release credential, staged activation and recovery rules in
  `specs/coordinated-product-release/spec.md`. Use the recovery dispatch documented
  there if the original push never starts, an image build fails before Jarvis and publication, a package build fails before
  publication after web promotion, or an immutable candidate is discarded
  after installer publication. Before attesting a legacy discard, verify the
  candidate discard and absence of active promotion in Jarvis. A replacement
  version passes the same release gates. For hosted deploy requests,
  `.github/workflows/deploy.yml` builds the coordinator/agent images on GitHub-hosted
  runners into GHCR as `sha-<commit>` with the OCI revision label, waits for that
  commit's `CI summary`, then sends a GitHub OIDC token (no stored secret). Jarvis
  and its worker re-verify the checks, pull by digest, promote, check `/health`
  revision and roll back (`docs/MYCELLIOS_DEPLOYMENT.md` in the Jarvis
  repository). The first
  target is the coordinator only: its `/health` must keep returning `revision`
  (baked from the `DEPLOY_REVISION` build arg) and its critical routes are `/`
  (landing) and `/downloads/` (308 to the installers); keep both under 400. Jarvis
  also deploys Agent (web, API and worker) from the agent image. Only the hosted
  image opts into idle summaries with MYCELLIOS_PROACTIVE_COMPACTION=muse.
  Only the hosted Agent image enables MYCELLIOS_DEV_PAIRING_ENABLED=true.
  Keep both features off by default for self-host.
  Select the `hosted-boat` Docker stage only for this repository's hosted Agent
  build on main. The default self-host image must omit BOAT_BUDGET_POLICY.
  Verify the hosted API returns
  enabled=true at /agent/api/auth/dev-pair/status before offering Mac pairing.
  Its revision is the
  `revision` of `/ready` (`/agent/ready` behind the proxy), baked from `GIT_SHA`; its
  public `/health` stays a constant `{ ok: true }` by design. Agent migrations must
  stay compatible with the serving revision: Jarvis boots both revisions on a
  restored copy before promoting. `ci.yml` stays read-only. The
  `JARVIS_DEPLOY_URL` repository variable enables hosted releases through Jarvis. Never use
  self-hosted runners on this public repository or the retired server/Dokploy routes.
  End the deployment wait on `needs_human` for the exact revision. Preserve
  the full preparation and promotion budget while Jarvis is still working.
  Verify workflow changes with `node --test scripts/ci-fast-delivery.test.mjs`
  through the shared queue; do not re-enable the paused full suites implicitly.
  Self-host planning waits for a selected computer build to finish and checks GHCR
  again before scheduling amd64. Preserve the published digest even after job failure.
  For self-host tag recovery, use `self-host-release-recovery.yml` on main with the
  original verified installer run ID. Reuse its immutable image digests.

- Release QA gate: The Jarvis runner checks each candidate before
  switching traffic, with the manifest read at the release SHA: `qa/qa.yml` for
  the coordinator and `qa/agent.qa.yml` for Agent. Failure or an inconclusive run
  blocks the release. Keep their `data-qa` page-root selectors when changing
  those pages, and add a route only after it passes three consecutive local runs.
  Keep the Agent language picker checks and the signed-out references in
  `qa/references/agent` aligned across desktop, tablet and mobile.
  Routes cover public, signed-out pages without writes. Agent signed-in checks use
  only the dedicated release QA account and its `/agent/qa-sign-in` password path;
  everyone else keeps emailed codes behind Turnstile (see src/agent/AGENTS.md).
  The coordinator's `/network` scene requires Jarvis support for both live and
  synthetic captures before release. Update the fixture and image digests only
  with reviewed references from the pinned QA image. Keep the live checks,
  the 0.005 visual limit and the separate globe comparison.

- `.github/workflows/agent-release-artifact.yml` builds release branches or an
  explicitly dispatched revision into sealed coordinator/web/API/worker outputs.
  Its manifest binds the source tree, lockfiles, output hashes and web build ID.
  Seal the native runtime through coordinator:release:prepare so its Python,
  dependency closure, source provenance and output receipts travel together.
  The workflow does not deploy, install dependencies on the live server, apply
  migrations or run paid inference. Promotion still requires the integrated source tree, live
  runtime provenance, compatible dependencies, rollback and health checks.
  `node scripts/verify-built-landing.mjs` checks the compiled landing and download
  picker in isolated Chromium at desktop/mobile sizes, with external traffic blocked.
  Keep this browser startup gate: source-level rendering misses split-chunk cycles.

- Keep the Mycellios mark green on light surfaces and white on dark ones.
  Set `--brand-mark-tone` on the dark surface in `landing/src/logo-style.css`
  so the shared transparency filter stays intact.

- Reusable web controls live in `landing/src/ui`. Use the production kit in every
  surface and import the same components in Storybook; do not add parallel demo
  implementations or native controls outside the kit. Run `npm run verify:ui-kit`.
- Primary action buttons use flat colors without decorative borders or shadows.
  Segmented controls may use the subtle selection shadow from the Agent reference.
  Control variants, heights, radii and keyboard behavior belong to
  `landing/src/ui/ui.css`. Preserve
  native form behavior, refs, disabled states and accessible names.
  Focus must not add outlines, halos or border-color changes in pointer or keyboard
  mode. Keep this policy in both shared UI kits and standalone Desktop sheets; retain DOM focus.
- Serve coordinator landing fonts from `landing/public/assets/fonts` with their
  licenses. Keep the existing weights, optical sizing and Unicode coverage.
  Verify public routes in isolated release QA without external font requests.

- The default Agent profile uses Geist Variable and the Agent paper/stone palette
  through `landing/src/ui/agent-style.css`: warm off-white canvas, pale stone cards,
  subtle warm edges and deep moss actions, with a neutral gray dark mode. The previous
  Graphite/amber design remains available as the classic profile. Keep both
  profiles scoped separately and selectable in Storybook.
- Agent component colors and interaction states belong to
  `landing/src/ui/agent-components.css`, using the semantic tokens in
  `agent-style.css`. Keep legacy page colors out of this profile; ordinary
  icons are neutral and status indicators retain semantic success/warning/error.
- Agent spacing, surface radii and motion belong to `agent-style.css`. Native
  disclosures animate their real height; preserve reduced-motion preferences and
  the sidebar's geometry transitions when adding control transitions.
- Network can include the dedicated Muse RTX 3090 in live GPU totals. Run
  `bash scripts/collect-muse-gpu.sh FILE [ssh options] HOST` separately from
  the web server on an authorized collector. Set `MYCELLIOS_MUSE_GPU_FILE` to
  that absolute file on the coordinator or local Vite server. Only use this
  for the dedicated China host outside the public worker inventory. The public
  endpoint exposes aggregate utilization and VRAM only, expiring after 12 s.
  Keep globe links illustrative and separate from measured inference jobs.
  Use the shared public brand colors in marketing-navigation.css. Agent uses paper,
  stone and moss. Engine and public Network use near-black green and ivory.
  Reserve gold for the globe, nodes and activity, never controls or totals.
  Link to current capacity at `/network#live` and historical usage at `/network#usage`.
  The completed job total is cumulative, independent of the selected chart range.
  Public Usage shows jobs, GPU memory, online nodes, inference load and models
  together. Keep period figures tied to the selected samples, additional
  comparisons and hardware accessible on demand, and
  the latest five jobs expandable. Preserve the embedded Agent chart layout.
  Reserve ice blue for activity and coral for warnings or errors.
  Match the globe markers to their state legends and leave the embedded Agent theme intact.
- Pricing uses current chat rates from /public/v1/models and the fixed local
  text samples documented in docs/DEVELOPMENT.md. Hide estimates when prices
  are unavailable and distinguish maximum rates from actual charges.
- The private Engine console at `/engine` uses `landing/src/engine` and the
  shared panel translations. Keep its five routes out of public discovery.
  Legacy overview links open Engine. Public `/network` and operator views stay
  separate. Engine uses the signed-in account for key creation, usage, balances,
  devices and single-request model tests. Managed tests require an explicit
  quote acceptance. Revocation and plan changes stay in Agent Settings.
- The classic panel overview is a statistics component (`landing/src/NetworkOverview.tsx`): a KPI
  row (nodes online of registered, shared GPU memory, models in service, completed
  tasks), hourly completed and failed tasks for 24 h from `/public/v1/history`, then
  plain models and devices tables. History `failedJobs` is a cumulative count of
  `failed` and deadline-`expired` jobs (client cancellations excluded); null marks
  samples recorded before it was measured and the chart shows those hours as
  "sin datos", never zero. Map data in
  `overview-stats.ts`: human model names/types with the id as secondary text, status
  from requestedModels, hardware class instead of IDs, never account data. Its only
  action is a small link to Run; keep setup and topology on their own screens. Use
  `landing/src/overview.css`, `overview-stats.test.ts` and the Overview stories.
- Models readiness summaries consume the coordinator's requested-model status
  and canonical activation incident. Never infer readiness from GPU totals alone:
  bounded CPU placement can be preparing while GPU capacity is insufficient.
  Keep detailed metrics, recovery and progress in the existing disclosure; the
  Agent provider links to the public network overview without granting operator access.
- The panel has no built-in chat. Mycellios Agent owns the conversation UI; keep
  legacy `view=chat` and `view=inference` links mapped to Overview, without removing
  the coordinator API used by Agent and other clients.
- The home page combines `HomeNetworkMesh` and one copy-only setup prompt in
  `#network`. The globe shares the Stats geography and atmosphere. Show only reported locations of connected workers and the dedicated Muse GPU when measured. Never infer peer routes.
  Keep a populated still frame for reduced motion. Keep `#join-network` as an alias and allow manual copying when
  the clipboard is unavailable. The reference page keeps DistributedEarnScene
  and ContributionEntry. Browser points to the account-bound Agent Earn credits control;
  Desktop points to `/downloads/desktop`. Keep the Earn page consistent, explain
  verified-work Credits separately from Spore, and never auto-start compute or
  display simulated earnings. Preserve the remaining landing composition.
  Terminal downloads use stable published native-node routes, with explicit platform
  selection and copy-only commands; installing still requires account pairing.
  Do not offer unavailable installers or execute downloaded scripts from the page.
  The reference distributed scene is deterministic conceptual artwork, not
  telemetry or a wallet. Its money symbols represent AI Credits, not cash payouts. Pause motion
  offscreen, in hidden tabs, for reduced motion and with page/scene controls.
- The landing startup mark mirrors Agent's `public/mycellios/loader.svg` in
  `landing/public/brand/agent-loader.svg`; keep the assets identical and retain
  reduced-motion support. Check `forest-bootstrap.test.ts` when updating it.
- Landing Mico illustrations use Agent's current eyeless mycelium atlas and compact
  face anchors, not the old geometric demo SVGs. `mico-avatar.test.tsx` checks crop
  and anchor parity; retain the greeting, pause and reduced-motion behavior.
- The landing download split button reads the validated Desktop release catalog
  for availability and uses stable latest routes, whose redirects preserve the
  current artifact checksum. Do not pin old filenames in `download` attributes.
  It falls back to the downloads page. Never
  guess Mac CPU architecture or advertise unsupported installers. Keep the platform
  picker dismissible with Escape/outside click and separate browser entry available.
- `HomeLanding` (`landing/src/rebrand`) is the default marketing page: hero with
  the Mico studio scene, download split button and browser entry. Keep the
  full-width Explore Engine action in the first viewport. Switching views
  requires an explicit action. Scrolling continues through the current page.
  Agent is the default. `?product=engine` opens the dark
  API and network view with a lazy `EngineOpening` and a decorative peer mesh
  that respects pause, visibility and reduced motion. Use the shared marketing-navigation.css
  brand colors. Agent uses paper, stone and moss. Engine uses near-black green
  and ivory. Reserve gold for network artwork, nodes and activity.
  Each view has its own copy
  action (`/mico.md` or `/engine.md`). Engine owns `#engine-uses`, `#engine`,
  `#build-api`, `#engine-models`, `#mycelium` and `#engine-questions`. Resolve
  these anchors after the lazy view mounts. Keep one copy button and the `/engine.md` guide link
  in `#build-api`. Show the full setup prompt only if copying fails. Copying never sends a request.
  Both views show live stats. Engine uses a lazy Three.js scene
  in `#engine` to illustrate a request, routing and inference. Keep the globe,
  device layer indicators and reply on the same timeline in `engine-route.ts`.
  The 36 layers follow Qwen3-8B. The 10/20/6 split is illustrative. Keep the static
  device renders for reduced motion and unavailable WebGL. Keep the example local,
  preserve playback controls and stop motion offscreen, in hidden tabs and
  for reduced motion. Keep `#mycelium` linked to the conceptual peer network.
  Its full-width wave and pulsing nodes share one clock and pause control.
  The live statistics and Agent globe share network activity
  from `/public/v1/snapshot` (completed tasks and current
  node availability, with a waiting state without a fresh snapshot),
  with no illustration on Engine. Agent shows an on-demand video in #examples
  with a WebP poster, native controls and preload="none". The Agent examples
  after the film demonstrate collaboration, draft approval, routines, chat and model
  choice. Use the neutral dark Agent palette for #mico-chat, with a single
  conversation selector. Animate both sides of the chat locally, without sending
  demo messages to Agent. Rotate examples only while visible. Keep manual choices
  until resumed and show complete examples for reduced motion. App previews
  and approvals stay local.
  The sundial shadow follows the time of day. Keep all three model connection
  descriptions visible for comparison. The same tiles form a key, chip or network for
  the selected model connection. Both follow natural scrolling. Keep a manual selection
  until the scene leaves view. With reduced motion, use manual controls only.
  Keep interactions local. Never send an email, schedule a job or change
  a real model connection from these examples. They precede the network chapter,
  FAQ and closing call to action, under the shared `MarketingHeader`/footer. Its
  optional GSAP scroll and pointer effects load after first paint; every section
  stays visible without them and reduced motion disables them. Extra wheel or touch
  input at the bottom of Agent reveals the Mico landscape without extending the document
  or intercepting native scrolling. Styles stay within
  `home-landing.css`, `mico-chat.css` and `engine-opening.css`
  under `.home`. `scripts/verify-built-landing.mjs` checks its
  heading, mesh, download picker, direct setup link, copied prompts, bilingual
  guide navigation and comparison filters. Public marketing pages use local
  WebP illustrations through WorldCover. Keep covers consistent across filters,
  guide translations and detail pages. Pause the Changelog mushrooms offscreen,
  in hidden tabs and on request. Respect reduced motion. Decorative artwork and demo
  are concepts, never telemetry, earnings or real tool execution.
  For visual changes, show before and after screenshots with matching data and
  viewport sizes, including mobile.
- The Engine walkthrough plays automatically in view unless paused or reduced
  motion is requested. Keep scrolling native. Briefly hold the full walkthrough
  below the header with CSS sticky when it fits. Skip the hold for reduced
  motion and short screens. Scrolling must never seek the animation.
  Keep the walkthrough on the page background, with flat SVG devices and
  the active route in Engine gold.
  Keep manual steps available and use one timeline for the device route,
  light pulses and reply at both #engine and #shared-model. The example shows
  intermediate results moving between nodes, never live routing or telemetry.
- The reference page's Agent opening uses GoldenMycelium: original WebGL2 gold hyphae on deep moss,
  measured around the real download action and paper workspace. Keep its geometry
  and pixel ratio bounded, content exclusion masks, lazy graphics loading, static
  reduced-motion/unsupported fallback, and shared playback/visibility pause.
  Check golden-mycelium tests for clock pause, GPU cleanup and failure paths.
  This is conceptual brand artwork, never evidence of network work or earnings.
- `ReferenceLanding` (`?landing=reference` or `?intro=forest`) is the previous
  network-first marketing page: a centered
  introduction, a large computing-fabric illustration and API/device entry points
  in the network chapter. `NetworkPrint` applies a bounded WebGL print treatment
  with a plain image fallback and reduced-motion support. It follows the supplied
  Compute/Antseed references with Geist and the shared UI kit. Keep the
  artwork centered in normal document flow, without scroll-driven panning or
  scaling; connection content follows below it. Its artwork and Agent workspace
  are concepts and local examples, never telemetry or real tool execution.
  Storybook imports those same production components.
  Use the mushroom artwork by default, without an artwork selector. `?art=fabric`
  restores the exact original asset; both variants share the renderer and layout.
  Keep Agent, Create, Earn, Token (Staking, Treasure, Data), Live network,
  GitHub/X/Telegram and Login accessible in desktop and mobile navigation, using
  the production controls. Docs remains available in the page and footer.
  Preserve the rejected `AssemblageLanding`
  with `?landing=assemblage` and the
  previous `RootedLanding` with `?landing=rooted`, `ModernLanding` with
  `?landing=saved` and the earlier complete page with `?landing=previous` (and
  optional `&hero=dark`). Only the earlier page preloads the WebGL mushroom
  renderer. Keep reference-specific styles within `mycellios-reference`.
- The dashboard panel (`/dashboard` and its screens, account dialog included) is
  bilingual through the typed catalogs in `landing/src/i18n/messages` (one module
  per area, `es` and `en`) and `usePanelI18n`; it does not use Agent's Lingui. Only
  the Panel and Engine console mount `PanelI18nProvider`: `es*` browsers get Spanish, others English,
  the sidebar switch persists `mycellios.panel-locale` (try/catch) and `<html lang>`
  follows it. Components outside the provider (marketing, standalone downloads)
  keep English text, so public pages and SEO are unchanged. Add every new panel
  string to both catalogs; `panel-i18n.test.tsx` fails on a missing key or
  placeholder. Storybook's toolbar switches the panel language. Operator developer
  tools, upstream error messages and the shared browser worker's measured status
  details may stay as reported.
- Other panel screens use `landing/src/panel-minimal.css`, the shared SummaryStrip
  and single-title PanelDisclosure. Keep secondary tables/filters behind disclosures
  and preserve visible actionable errors, authorization and payment safeguards.
- Use flat fills across themes, including decorative CSS, SVG and canvas artwork.
  Do not introduce gradients; `verify:ui-kit` enforces this rule in web sources.
- Run `npm run storybook` for the local catalog and `npm run storybook:build`
  when changing shared components. Config lives in `landing/.storybook`.

- Shared-link previews use the versioned 1200 × 630 PNG declared in
  `landing/index.html` and `landing/src/seo.ts`. Keep static and runtime metadata
  aligned; verify `tests/landing-seo.test.ts` when changing social cards.
- Public discovery paths share `src/contracts/marketing-pages.ts`; translated
  guides live in `src/contracts/marketing-guides.ts`. Keep self canonicals and
  reciprocal language links only for actual translations. Both coordinator and
  static sitemaps must include the same public product paths and exclude previews.
  `scripts/generate-landing-seo.ts` writes route HTML, Markdown and AI references;
  `--resources-only` syncs the public reference sources. Check landing-discovery,
  landing-marketing-routes and content-hub tests when changing this contract.
  Private console variants remain noindex; references must never contain account data.

- Desktop installer availability has a separate catalog at
  `/public/v1/desktop-downloads` and page `/downloads/desktop`; preserve the
  headless runtime catalog and platform routes. Direct coordinator QA reads only
  the publisher's three Desktop JSON catalogs under `desktop/` and its Android
  pointer under `android/latest.json` from a read-only mount at
  `MYCELLIOS_DOWNLOADS_DIST`. Use real directories and regular files. Run
  `tests/installer-catalog-routes.test.ts` for this route contract.
  Preview upgrades are manual
  while Windows packages are unsigned; never enable unsigned automatic installs.
  Unsigned Windows packaging explicitly disables certificate discovery with
  `win.signExecutable:false`, retaining resource editing and manual update checks.
  Publisher signing (`windows-signing.mjs`, Azure Artifact Signing over GitHub
  OIDC in the `windows-signing` environment) runs only with the repository variable
  `WINDOWS_SIGNING_ENABLED=true`; then every `WINDOWS_SIGNING_*` value, a trusted
  timestamped publisher and a hash-bound `windows-signature.json` are required.
  Only the coordinated main release may sign after CI. Require matching installed
  executables, including helpers and the uninstaller. Signing alone leaves idle
  installation off. Set `WINDOWS_SIGNING_IDLE_UPDATES_ENABLED=true` only after
  physical upgrade qualification (`specs/trusted-distribution` phase 3).
  Even expedited Windows releases run the narrow manual-update/helper, published
  feed and installer metadata regressions; keep Windows warnings owner-approved.
  `unsigned-windows-installer-qualification.yml` reuses an existing immutable EXE
  for hosted fresh/legacy upgrade and recovery checks without rebuilding it.
  Download the legacy upgrade fixture from its versioned GitHub release with
  a bounded transfer and verify the pinned SHA-256 before extracting it.
  Its receipts do not replace physical-PC or Internet-origin prompt acceptance.
  The Microsoft Store MSIX (`desktop-windows-store.yml`, `scripts/windows-store/`)
  is a separate unsigned upload with its own updater turned off; it must never
  change the NSIS package or block the other installers, and it submits only with
  `MICROSOFT_STORE_SUBMISSION_ENABLED=true` (docs/DEVELOPMENT.md).
  The isolated page build uses `node scripts/build-desktop-downloads.mjs` and the
  same `DesktopDownloads` component as bare `/downloads`. Query links on
  `/downloads` keep the panel and its runtime and platform views. The panel
  loads Downloads on demand and embeds the Desktop catalog without marketing navigation. Publish the
  verified RPM builder's catalog entry as `fedora` in the `macos-all` response.
  Keep it separate from legacy package arrays and retain immutable release files.
  Installer catalog URLs may include exactly `?sha256=<matching package hash>`
  for cache qualification; reject other queries and preserve the pinned URL.
  `build-download-catalog-repair.mjs` builds a contract-only page repair from a
  hash-verified served baseline, retaining runtime page overlays and old assets.
  `installer-release.yml` admits a successful current-main CI revision and builds
  Windows, Linux, both native Mac architectures and Android from that revision.
  A sealed Desktop version bump owns the release. Changes to either product
  write user-facing notes in src/agent/changelog.d/<branch>.md (or carry the
  no-changelog label). desktop-auto-release.yml chooses the version from those
  notes after main changes in coordinated mode, once the preceding version is
  public on web and Desktop (major for a Breaking changes item, patch for fixes only,
  minor otherwise) and moves them into
  src/agent/CHANGELOG.md; never bump it by hand (docs/DEVELOPMENT.md#desktop-release-notes).
  Android's versionCode is derived by
  `installer-version.mjs`. Native receipts, immutable assets and current-main
  comparison precede publication: main must still contain the qualified revision
  and carry the same Desktop version (later commits ship with the next version),
  so busy main branches cannot starve a release. `deploy/installers/publisher.py`
  reads the Desktop version from `config/agent-release.json` on main (legacy
  package only on 404) and looks up its exact release tag. Deploy this reader
  on the signing host before retiring the Desktop manifest in Engine. Keep
  the current catalog while that tag is pending and recheck the version before
  switching catalogs. GitHub's release list order does not determine eligibility.
  Keep the credential association at /.well-known/assetlinks.json limited to the
  original Android signer and the production Mycellios domains. Check public-auth-config.test.ts.
  The android-signing-input job can stage the exact unsigned Android input after
  CI and image qualification, without desktop packages. The original signing host
  checks the Actions proof and exposes only the versioned APK and android-signed.json
  early. Only full promotion updates latest.json. Keep both paths on the same lock
  and staged bytes. Run the installer Python tests and publish-android-signing.test.mjs.
  The publisher promotes the verified release with the original host-side Android signer, a shared
  promotion lock, a recoverable pointer journal and real public download probes.
  Keep publisher staging on the mounted data volume; the legacy state path may
  remain a compatibility symlink. Match its configured state directory in the
  service's `ReadWritePaths`. Relocations preserve and hash-verify existing files,
  completed receipts and the pointer journal before retiring the source copy.
  Release publication is automatic; unsigned installation remains owner-approved.
  The historical Mac `assemble.mjs` is recovery tooling, never a current release
  input. The active Mac workflow packages canonical Agent source and local server.
  Its pinned osx-sign 1.3.3 adapter scans binaries sequentially to avoid exhausting
  file descriptors on large bundles; review the adapter when that dependency changes.
  Mac packages use the existing compact local-server/development ASAR resources;
  preserve isolated packaged-server checks and strict final-DMG verification.
  The macOS release workflow builds only the distributed DMG and stages the
  independent local-server and development archives in parallel. Compare the
  Intel stage timings when changing this path.
  Qualify archived runtime/npm entries and the bundled source/app version match.
  Use a standalone builder config for compact packages so legacy resource arrays
  are replaced, and verify the packaged server has no duplicate loose tree.
  Windows/Mac share `compact-resource-layout.mjs`, including the explicit native
  node_modules mapping; keep the real builder copy test for both platforms.
  Keep extensionless Mach-O/ELF engines (including Prisma migrations) outside
  ASAR with their complete package; executable JS scripts alone do not qualify.
  Normal releases use this common publisher, never separate Windows promotion.
  The old Windows-only publisher requires both an explicit emergency recovery
  input and `MYCELLIOS_LEGACY_WINDOWS_ONLY_RELEASE=true`; keep it unset normally.
  Stable `/downloads/desktop/latest/<platform>` links resolve the current verified
  catalog without caching an old installer in the web page.
  Public download probes close cold-edge HTTP 200 responses and retry at most three
  times; only exact HTTP 206 ranges qualify. Wrong sizes or bytes remain hard failures.
  `installer-public-health.yml` rechecks an already published integrated revision
  with the current verifier, without rebuilding, signing or promoting installers.
- `scripts/installer-queue-watchdog.mjs` retries a platform build that waits 15 minutes without a
  hosted runner: it cancels the run only when nothing else in it is running, waits for the
  cancellation and re-runs just the failed jobs of that same run (3 retries), so the publication
  order and concurrency groups are untouched. Retries exhausted or a job over 60 minutes only
  alert. This public repository stores no alert credentials: the unattended run is a timer on the
  server and alerts go through its local `ALERT_COMMAND`; `installer-queue-watchdog.yml` is the
  manual dry-run. Check `node --test scripts/installer-queue-watchdog.test.mjs`.
- The headless Linux server updates itself (`specs/headless-server-auto-update/spec.md`).
  `headless-server-release.yml` publishes the package as release `server-v<version>` once the
  installer release is public and verified (the `server-package` job dispatches it; it never waits
  for node-components), signed with `SERVER_RELEASE_SIGNING_KEY` (environment
  `headless-server-signing`, main only; the key never leaves 1Password and that secret).
  `config/server-update-key.pub` is the pinned public key and must match the copy embedded in
  `deploy/linux/install-server.sh`. Never add the package to the installer catalog or its
  exact platform set. The updater itself lives in Agent (`apps/desktop/server-updater`).
  Check `node --test scripts/sign-server-release.test.mjs`.
- Pinned Desktop runtime components remain content-addressed and immutable. If
  GitHub's release-by-tag API hides a draft, resolve it through the first-party
  CLI release view and fetch only its validated repository release ID. Verify
  tag, ID, state, asset sizes and digests before publication; preserve existing
  drafts and never clobber assets. Check scripts/publish-runtime-components.test.mjs.
  Desktop drafts use the same first-party resolver with their own strict tag
  pattern; require an exact revision target/tagref and verified asset digests
  before publishing or resuming. Check scripts/publish-installer-release.test.mjs.
- Preserve unrelated worktree changes.
- `scripts/verify-private-terms.mjs` (always run by CI) rejects private names of
  people, companies and retired or third-party products in Engine and prepared Agent contents and
  paths. Terms are stored only as hashes: add one with `--hash`, never in plain
  text. Legacy runtime identifiers frozen per file in
  `scripts/private-terms-baseline.json` may only decrease; run `--update` after
  removing some in a prepared checkout. Required attribution travels in the archive with `src/agent/NOTICE`,
  `src/agent/LICENSE` and `THIRD_PARTY.md`.
- Intel and Apple Silicon Desktop packaging lives in `scripts/desktop-macos`. New Mac
  images ship the `Mycellios.app` bundle with `Mycellios` as its display name.
  Windows uses `Mycellios` for shortcuts and installed-app listings while retaining
  the executable and uninstaller filenames expected by existing updates. Preserve its
  current-source Desktop builds, source provenance, hash-pinned runtime pairing
  and unsigned-preview update policy. Qualify packaging and launch on macOS;
  runner checks do not substitute for physical Mac inference evidence.
  Preview bundles use explicit ad-hoc signing, never identity:null. Require strict
  deep codesign verification on both the app and its final read-only DMG.
  Retry that identical strict verification at most once on an explicit read
  timeout; report status, signal and bounded stderr for failures. A rejected
  signature must fail immediately, never be retried or treated as a timeout.
  Record Gatekeeper assessment separately: ad-hoc integrity is not notarization or an
  automatically trusted browser download. Keep manual updates and never remove
  quarantine or disable Gatekeeper as part of qualification.
  An explicit in-app Restart on a writable, non-translocated app runs
  `manual-update-macos.sh`: after the catalog SHA-256 check it mounts the image,
  requires the bundle ID, version and strict ad-hoc codesign, swaps the .app
  keeping the previous one until the new one opens, and reopens it, as Windows
  does. Check free space before handing off the restart. The Mac updater prunes
  disk images older than the running version for its own architecture and leaves
  helper jobs intact. Other installations keep opening the disk image.
  Intel Desktop must omit the ARM-only contribution PKG and report that capability
  unsupported before creating pairing grants or prompting for administrator access.
  Qualify each architecture natively; require macOS 13 or newer. Keep the default
  and earlier arm64 catalogs compatible; both Mac builds use the all-Mac opt-in.
  The download page opts into `?include=macos-all`; retain the three-platform
  `macos-arm64` opt-in and byte-identical legacy two-platform default catalog.
- Coordinator schema statements (DDL) live only under the `schemaPaths` of
  `config/ddl-locations.json`. `config/coordinator-schema.lock.json` fingerprints
  their schema SQL as sorted per-file hashes without paths, preserving duplicates.
  Include DDL, standalone SQL privileges and `SCHEMA_VERSION`; hash whole files for `.sql`, `.py`,
  unparsed or dynamic DDL except the self-contained managed purchase grants,
  whose full function and role validation are included. This lock is watched by
  Jarvis to decide when to copy the coordinator database before a release.
  Keep managed purchase DDL and role grants in `src/economy/managed-purchases-schema.ts`
  so billing logic changes leave the schema fingerprint unchanged.
  CI runs `scripts/verify-ddl-locations.mjs` on every change and fails on a stale
  lock; regenerate it with `--write-lock`. List test fixtures under `ignoredPaths`.
- The coordinator's PostgreSQL schema is applied by the migration owner; its runtime
  role has no CREATE on `mycellios`. Never run DDL at coordinator startup on
  PostgreSQL. Export new tables as owner SQL (like `eventDemoSchemaSql` and
  `nodeAutoUpdateSchemaSql`) and keep the feature unavailable, not crashing, until
  the table exists. Check `tests/node-auto-update.test.ts`.
- Two coordinators may overlap during a start-first release. Only the leader (session
  `pg_try_advisory_lock` in `coordinator-leadership.ts`; SQLite always leads) runs
  singleton work: restart recovery, replica placement, activation and request
  reconciliation, network telemetry and Supabase flushes. Orphan recovery fails only
  jobs whose owning boot stopped or missed heartbeats (`coordinatorInstancesSchemaSql`);
  without that owner SQL every job is failed at startup as before and `/ready` reports
  `overlapSafe: false`. A drain (`SIGUSR2` or the token-protected control listener)
  turns `/ready` to 503, refuses new requests, finishes in-flight work within the cap
  and asks workers and browsers to reconnect; `/health` keeps `revision`. Check
  `tests/coordinator-handoff.test.ts` and `tests/coordinator-overlap.postgres.test.ts`.
- Use a spec for medium or large cross-area changes; fold durable outcomes into
  canonical docs when complete.
- Run `npm run verify:structure`, relevant focused tests and `npm run typecheck`.
- Run `npm run verify:architecture` when changing imports, source areas or a
  module tracked by the size ratchet.
- Physical tests that cannot run must be reported as skipped or unavailable,
  never as passing.
- Do not commit or push unless the user explicitly requests it.

## Execution route admission

- The model request API and Models panel default to one eligible node. Keep
  explicit higher minima and verify both single-node fit and multi-node splits
  with requested-model-api and auto-distribute tests.
  Preserve the single-use preparation and fresh measurements described in
  `specs/single-stage-recovery/spec.md`.

- Keep the private three-node Salad profile separate from the public catalog.
  Budget RAM and VRAM per host. Image and video share a single GPU lock,
  including the reference image for video. Keep the v16 media manifest,
  phase transitions and job identity intact. See deploy/muse-router/README.md.

- An explicit per-model deadline can extend the 120-second first-token cap for
  internal pipelines with at least 1,024 estimated input tokens, up to half the
  remaining request time. Keep other routes and shorter prompts on their existing
  budgets. Idle SSE comments must never count as tokens or reset deadlines. Check
  `tests/mesh-failover.test.ts`, `tests/adapters.test.ts` and `python/tests/test_server.py`.
- For text models served only by internal pipelines, `/v1/models` publishes a
  client output ceiling based on the route's service claims and request deadline.
  Reserve half of that deadline for input processing and transport. Verify
  scheduling and the catalog field in `tests/scheduler.test.ts` and
  `tests/managed-provider.test.ts`.

- Contributor PCs are untrusted readers (`specs/node-owner-privacy/spec.md`).
  `lease.offer` carries only `WorkerRequestView`: a per-worker session
  pseudonym, no privacy policy, region or participant names. Worker logs and
  `task.fail` use `contentFreeFailure`; never write request or output content
  to a contributor's disk, logs or telemetry. One identity id never spans two
  kinds, and pins fail closed when it does. Check tests/node-owner-privacy.test.ts.

- Native RTT probes keep one outstanding ping and terminate silent sockets after
  the bounded pong grace period. Reuse the existing reconnect and offset-ACK
  recovery path; never replay a whole request to recover a transport. Check
  `tests/worker-connection-liveness.test.ts` with the runtime-stream recovery tests.
- Artifact preparation passes its owning connection's AbortSignal through to the
  existing headless preparer. Cancel superseded/disconnected preparations, keep
  their queue serial, and reject stale results without stopping running stages.
  Check the preparation-queue, runtime-start-race and headless-worker tests.
- Lease offers to a worker that announced an X25519 key in `worker.hello` are
  sealed (`src/transport/sealed-lease.ts`): per-lease ephemeral key, HKDF and
  AES-256-GCM bound to job, lease, model digest and deadline. Workers announce
  a key only when registration returned `x-mycellios-sealed-leases`, keep it in
  memory for one connection and never fall back to plaintext for a sealed
  offer. Check tests/sealed-lease.test.ts and tests/e2e.test.ts.
- If a prepared root API port belongs to another local service, select a free
  loopback API port and translate only its authorized logical relay target.
  Reject direct offers for that remapped API; keep tensor routes unchanged and
  clear mappings on runtime reset. Verify occupied-port isolation, revocation
  and existing direct/relay tests before native installation.

- An initial `no_feasible_runtime_pipeline` rejection uses bounded activation
  recovery with fresh verified topology. Preserve exhausted-attempt limits and
  all planner constraints; the error alone does not identify memory or link
  failure and must not authorize looser admission.
- Automatic planning that enforces a minimum stage count must retain certified
  node roles and layer ceilings when scoring and splitting routes. Check
  `tests/auto-distribute.test.ts` for the transition from a whole-model plan.

- A request's `dispersion.group` is coordinator-only and scoped to the caller.
  Pieces of one group never reach the same worker, identity, owner account or
  public network prefix (private and overlay addresses are ignored); exhaustion
  fails before dispatch with `dispersion_exhausted`, and dispatch rechecks
  standbys. Check tests/chunk-dispersion.test.ts and the bridge unit tests.
- `NodeOwnerPolicy` gates enrollment, transfers and recovery: an operator
  revocation reason starting with `node_privacy_violation` expels the owner
  account; `MYCELLIOS_NODE_OWNER_LIMIT` (+ overrides) caps active nodes per
  account; `MYCELLIOS_CELL_ADMISSION=enrolled` refuses new unowned cells. The
  limit and the cell rule are off unless configured. Check tests/node-owner-policy.test.ts.
- Bait tripwires are stateless HMAC tokens (`src/coordinator/tripwires.ts`,
  shared format with `scripts/node-privacy-bait.mjs`); a followed link or tried
  key must answer exactly like an unknown page or invalid key and only log
  `tripwire_hit`. Off without `MYCELLIOS_TRIPWIRE_SECRET`. Check tests/tripwires.test.ts.
- Public chat requests may still carry `privacy`, but `parseChatRequest` drops
  it: there is no trusted-machines tier. Only internal callers (native
  qualification) pin workers. Do not reintroduce public placement pins.
- Contribution-funded requests only run on native replicas whose fresh,
  worker- and build-bound qualification lets settlement verify them; otherwise
  they fail before dispatch with 502 `settlement_evidence_unavailable`.
  Unfunded traffic is unaffected. Check tests/settlement-eligibility.test.ts.
- Session affinity must be revalidated and rescored from current worker capacity,
  exact deployments and measured forward/return links. Cached scores are not
  current capacity evidence. Respect disabled pipeline dispatch on cached routes.
- Evaluate bounded complete pipeline alternatives including the return path before
  applying route policy. Recheck the exact immutable request immediately before
  offering a lease; use only compatible preplanned standbys if eligibility changed.
- Routes within `SCHEDULER_SERVICE_BAND` of both the best score and the best
  estimated service time are chosen uniformly; a healthy affinity still wins.
  Tests of recovery rather than selection pass `serviceBand: 0`. Ranking scales
  claimed speed by `MeasuredServiceRates` (coordinator-measured, never below
  claims); SLO eligibility keeps raw claims. Rejections
  after an offer is delivered feed `LeaseRejectionMonitor`; holding a worker
  stays opt-in (`MYCELLIOS_LEASE_REJECTION_HOLD=1`).
- Verify with `npx vitest run tests/capacity-dispatch-hardening.test.ts
  tests/scheduler.test.ts tests/mesh-failover.test.ts tests/kokoro-network.test.ts
  tests/random-assignment.test.ts`.

## Optional speech replicas

- The Spanish ZONOS3-Mini Ximena pilot uses the pinned speech catalog and the
  existing GPU reservation and native three-lease qualification gates. Keep its
  dedicated Windows Vulkan worker and model warm-up separate from the running
  Kokoro service. The Agent may select it before submitting a funded Spanish clip
  only for the configured rollout account and a qualified, priced replica.
  Check speech-catalog, native qualification, Agent network speech and
  python/tests/test_zonos_engine.py.
  Intel Iris Xe shared memory is a separate owner-offered ZONOS placement.
  Require the exact device class, fingerprint, Vulkan canary, fresh host memory,
  and reserved RAM headroom. Do not repurpose dedicated NVIDIA reservations.

- Network transcription pins each model artifact and accepts canonical mono 16 kHz
  PCM WAV, at most 30 seconds. Keep raw audio out of durable conversations. Bill
  recognized cl100k_base text only, never base64 bytes or audio output tokens.
  Preserve the physical reservation, separate six-sample private qualification,
  normal native qualification and no-replay paid requests. Verify transcription
  contract, economic/isolation tests and python/tests/test_transcription_engine.py.
  Nano uses the CUDA Q8 artifact and a CPU ECAPA classifier for automatic language
  selection. Its native process receives audio in memory. The coordinator prefers
  a connected Nano replica with fresh native evidence. Agent discovers that choice
  before sending audio. MYCELLIOS_NETWORK_TRANSCRIPTION_MODEL can pin a model
  independently in both services. Prove native settlement before retiring the
  Whisper reservation.

- Keep worker heartbeats bounded independently of adapter and hardware probes.
  Missing adapter observations close admission without cancelling active leases;
  do not reuse late readiness or launch duplicate probes while one is pending.
  Model-free contributors do not drain merely because the native control
  adapter advertises no loaded model. Retain false model-ready metrics and
  explicit contribution/update/work-policy guards; test both native control
  availability and unavailable advertised deployments in worker-hardening.
- Verified node runtime updates follow `specs/node-runtime-auto-update/spec.md`.
  Only signed components (pinned Ed25519 keys, SHA-256/files checks, canary,
  boot-health rollback) update automatically, never EXE/MSI/DMG/PKG/DEB
  packages. The trust anchor and `node-app` launch belong to the bundled
  supervisor. Owner consent covers only that owner's nodes. Updates skip owner
  pause, drain and maintenance, drain before swapping and never change the
  pause. Check node-runtime-auto-update, node-auto-update and
  node-command-applicator tests.
  Releases sign `python-product` and `node-app` from one clean revision into one
  manifest (`component-update-cli release`, opt-in `node-components` job). Stable
  signing fails closed without the environment secret or a key pinned by
  `MYCELLIOS_NODE_COMPONENT_TRUST`; never generate, commit or print it. The
  installer and node-app share `stage-node-installer.mjs`'s app tree. Check
  component-update-node-release and node-installer-layout tests.
  Run the staged Python import with `-I -B` to keep signed files immutable.
  At startup, quarantine bytecode left by older canaries before repeating
  the full pinned package check. Verify node-component-lifecycle and
  component-update-manager tests.
- Native embedding/speech qualification requires both operator credentials, three
  normal completed leases, validated outputs and current session/build/activation
  binding. Preserve zero generated-text tokens and strip worker-declared evidence.
- Per-worker maintenance blocks new lease offers at dispatch while keeping active
  work and heartbeats. Release it without overriding an owner's pause state.
- Worker maintenance does not close HTTP job admission. An empty jobs query is
  not a global drain; coordinator replacement requires a common admission
  barrier and a handoff that preserves active calls and original deadlines.
- The optional embedding ingress proxy protects only its configured HTTP route,
  not direct/internal callers. Build its pinned capsule with
  `scripts/build-embedding-admission-proxy.mjs`; keep compiler, contract and image
  identities explicit. Healthchecks must not open AntSeed channels or run models.
- The Mycellios API account lives in Agent Settings → Account: API keys
  (`settings=api-keys`), API subscription (Mycellios Go, `settings=api-plan`) and
  API usage (requests made with the user's keys, `settings=api-usage`), labelled apart
  from Agent's own Billing and Mico usage. Agent API `mycelliosApiKeys` and
  `mycelliosApiBilling` call the coordinator's unchanged `/v1/api-keys`, `/v1/account`,
  `/v1/account/usage` and `/v1/billing/*` with the user's OIDC token server-side, with
  bounded reads and timeouts. The new secret is returned once to the caller and Agent's
  own connection key is refused for revocation. Checkout/portal forward the browser's
  reused idempotency key and return only Stripe-hosted HTTPS pages; a failed balance
  read is unavailable, never zero. Return URLs stay coordinator-configured: every
  `/account` link redirects to the matching Agent section (`checkout=success|cancelled`
  becomes `apiCheckout`), so the dashboard account dialog shows only who is signed in,
  the Agent account link, sign-out and actionable role errors. Check
  `mycellios-api-keys.test.ts`, `mycellios-api-billing.test.ts`, `ApiKeysSettings.test.tsx`,
  `MycelliosApiSettings.test.tsx`, `landing/src/panel-issue.test.tsx`,
  `tests/agent-account-links.test.ts`, `tests/landing-marketing-routes.test.ts` and
  `tests/api-access.test.ts`.
- Native requalification may refresh only explicitly approved worker/build/model/
  activation/node tuples. Retry failures permissively (24 a rolling day, 2 min doubling to 30 min) with uncertain-request
  backoff; source drift requires operator approval, not a widened allowlist.
  The only model-bound exception is the memory embedding policy: pinned model and
  artifact literals, one owner account, explicit build sources and measured
  device/precision pairs; worker, activation and node come from the snapshot.
  Check tests/native-qualification-watch.test.ts.
- `mycellios-qwen3-embedding-0.6b` carries private memory: place it only on nodes
  actively owned by the requesting account (`memory-embedding-owner-scope.ts`),
  in planning, dispatch rechecks, retries and split pieces; refuse callers without
  an account. Never widen this through request fields. Paired nodes start the
  replica only on their own owner's approved demand (`node-replica-demand.ts`),
  inside owner limits, and yield to distributed stages. Check
  tests/memory-embedding-owner-scope.test.ts and memory-embedding-node-replica.

- Shared-GPU native replicas follow `specs/on-demand-replica-placement/spec.md`:
  with `MYCELLIOS_NATIVE_REPLICA_PLACEMENT_CONFIG` (or `native-replica-placement.json`
  beside the state database) the coordinator owns their
  reservations, granting by demand and releasing only idle, unpinned, unbusy
  replicas after minimum residency. Never exceed the safe budget or bypass the
  runner's committed-reservation guard. Check `tests/native-replica-placement.test.ts`.
- Kokoro uses an explicit native replica adapter, not the Transformers layer planner.
- Its loopback runtime owns model loading; the existing worker owns admission and leases.
- Speech bytes are bounded independently from max_tokens and never counted as output text tokens.
- Speech defaults to English/af_heart, with explicit Spanish support, allowlisted voices and speed 0.5..2; include controls in request identity and validate returned controls.
- The managed Antseed Kokoro route requires the pinned Spanish service, explicit
  language and voice, a non-streaming bounded request and a matched gateway
  receipt. The gateway capability and model allowlist gate the fixed pin when
  automatic discovery omits it. Keep it out of text-model discovery and retain
  account Credit settlement.
- Input usage is the cl100k_base count of the synthesized text. Set AntSeed speech pricing explicitly; never bill audio bytes as output tokens.
- Test with tests/kokoro.test.ts and tests/kokoro-network.test.ts; real model tests are opt-in.
- For Salad Muse placement, run the read-only check in `docs/DEVELOPMENT.md`
  before issuing a bundle. Bind each node to its own `isolation.salad` values.
  Keep kernel limits mandatory. Check `scripts/salad-node-preflight.test.mjs`
  and `tests/node-os-isolation.test.ts` when changing admission.
- Offline Salad ownership uses `scripts/salad-pair.mjs` and the isolated
  one-shot receiver. Verify per-device signatures and account receipts.
  Require the expected v2 group. A root `name=systemd` entry is valid only
  as the sole companion to v2 with identical membership for PID 1.
  Keep the SSH-side identity process separate from compute admission and
  rewards. Check the Salad pairing tests in Node and Python on changes.
- Personal Salad groups use `scripts/salad-pair-group.mjs` and explicit,
  revocable account consent. Keep the cap of three, per-placement keys, signed
  inventory revisions and offline-only admission boundary. Check
  `tests/salad-group.test.ts`, the isolated Salad PostgreSQL suite and the
  compiled panel exercise in `docs/DEVELOPMENT.md`.
- Standalone replicas redeem account-confirmed bundles through MYCELLIOS_WORKER_ENROLLMENT_PATH.
- The worker owns the shared enrollment bootstrap; the native node keeps a compatibility re-export.

- Operator-funded quota is opt-in per API key ID and model; preserve limits and persisted usage accounting.
- Startup settles zero-token restart reservations only after interrupted jobs are
  marked failed and before public admission. Preserve account state and live,
  completed, unlinked or refund-bearing reservations.

## Experimental native decision graphs

- Native loopback generation must propagate SSE errors and require final usage,
  a successful finish reason and the terminal event before reporting success.
  Local single-stage prefill honors the configured chunk bound without emitting
  prefix tokens; cancellation releases the same request's KV state.
  CUDA KV arenas grow in bounded pages rather than doubling long-context memory;
  preserve exact cached values, CPU growth and exact physical-batch allocations.

- `python/distributed_runtime/decision_graph.py` partitions serialized ggmlc graphs
  without executing or dequantizing weights. Preserve every live dependency and
  require source and shard hashes. Verify with `python -I -S -B -m unittest
  discover -s python/tests -p 'test_decision_*pure.py'`.
- `decision_stage.cpp` is a bounded Windows stdio QA primitive linked against the
  pinned external ggmlc runtime. It grants no network or public job admission.
  The parent owns authenticated transport, artifact verification and owner limits.
- Its native invocation requires the actual actor PID and a 1..240000 ms wall
  budget after `shard cpu threads mmap`. A child-owned Job handle alone does not
  stop work when Python dies. Preserve the independent parent-process handle and
  deadline watcher. Validate new binaries on Windows with
  `python/tests/check_decision_owner_windows.py`; this probe loads no model.
- Never describe independent decisions or single-host partition tests as execution
  of one distributed model. Keep AntSeed offers gated on physical and buyer proof.
- `decision_reverse.py` is CPU-only private qualification transport. Its tickets
  grant no public admission or GPU reservation. Retain pinned TLS, distinct node
  credentials, distinct physical identities, bounded frames/deadlines, an explicit
  qualification expiry and idempotent result redelivery, including native failures.
- Native qualification deadlines must also end at the fixed qualification expiry;
  stop the private listeners at expiry instead of silently extending their scope.

- Correct Kev preprocessing requires the pinned original HF tokenizer and tokenizers
  0.22.2. Reject the mislabeled Gemma GGUF preprocessing; approximate GPT-2 regex
  tokenization is not a replacement. Preserve the embedded, already-baked temperature.
- Native decision serving uses `decision_gateway.py`, `decision_broker.py` and
  `decision_actor.py`: a source-bound physical activation receipt, authenticated
  loopback worker token file, parent native leases, short monotonic remote permits,
  and local owner/resource guards are required. Qualification mode cannot accept
  public leases. The pilot admits one question, 256 tokens, batch/concurrency 1.
- `scripts/antseed-jev-provider.mjs` is optional and requires the official AntSeed
  SDK at `ANTSEED_PROOF_MODULES` (as for speech proofs). Importing it must not
  announce a seller. Its isolated probe is `node scripts/check-antseed-jev-provider.mjs`;
  this verifies SDK transport/free configuration only, never real buyer delivery.
- The Mico demo-video recorder (`src/coordinator/managed-demo-video*.ts`, routes
  `/v1/managed/demo-video/*`) bills through the managed gateway and wallet and stays off
  unless `MYCELLIOS_MANAGED_DEMO_VIDEO_URL`, `MYCELLIOS_MANAGED_DEMO_VIDEO_TOKEN_FILE` and
  `MYCELLIOS_DEMO_VIDEO_TENANT_SECRET` (or `_FILE`) exist; the render token is read only from a file.
  Its price is the owner-approved constant `DEMO_VIDEO_USD_PER_SECOND_PER_FORMAT` (0.005 upstream per
  output second per format PLUS the standard 4% managed fee, 0.0052 effective, shown as the
  fee-inclusive ceiling and as `serviceFeeBasisPoints: 400` in `/info`; quoted as a conservative
  maximum that rejects recordings over 180 s, settled per rounded-up rendered second and never above
  the quote); never move it to configuration or change it without the owner. The purchase key is the
  render service's `Idempotency-Key`; only a submission with no saved job id may be repeated, only
  under that key, and only once the purchase is `uncertain` (never while `submitted`, i.e. in flight, unless that is over 5 minutes old).
  Only 400/413/415/422 and 401/403 (generic "unavailable") on the first POST, and 429 on any, prove
  nothing was created; every other status stays uncertain. Nothing settles before each requested MP4 is
  reported with `bytes` > 0 and within `maxBytes`. The quote is sent to the service as `maxDurationMs`
  (a hard bound: a longer recording fails and releases the hold). Serving `/content` never deletes the
  job; only the Agent's acknowledgement `/done`, sent after the artifact is stored, does (best effort),
  and a failed render's job is deleted after its hold is released. A failed render releases the hold uncharged. Tenants are an
  HMAC of the user id; always request `quality: "web"` within the chat attachment size.
  Hifa apps reach it only through the platform `video` capability (`src/agent/apps/api/src/hosted-webs/video.ts`,
  rules in `src/agent/AGENTS.md`); the Agent holds the purchase key and recovers by status reads alone.
  Run `npx vitest run tests/managed-demo-video.test.ts`.
- The recorder itself is `sidecars/demo-video`: an isolated internal service with its own
  `package.json` and lockfile (not a workspace member), deployed as a container
  (`docker build sidecars/demo-video`). Product code never imports it; the coordinator reaches it over
  HTTP only. It is the only demo-video engine: `scripts/demo-video` keeps just the `npm run demo:*`
  wrapper and the Mycellios Dev tours, and the CLI (`cli/`, with `--dev`)
  is not in the image. The repo `.gitignore` hides `sidecars/**/bin/`; the sidecar re-includes its own `bin/`.
  Run its tests with `npm --prefix sidecars/demo-video test` (`node --test`; root vitest excludes it).
- Optional managed Mycellios billing uses `specs/managed-provider/spec.md`.
  AntSeed is the default operator upstream; keep its buyer identity separate
  from customer BYOK providers. Use signed attributed spend, durable credit holds
  and GET-only recovery for late receipts; never retry an uncertain paid request.
  Keep background text recovery and manual reconciliation on the same purchase lease.
  Run the managed provider/AntSeed text tests and the isolated managed-purchases
  PostgreSQL suite for changes to that boundary. No local fixture activates it.
  Gateway API keys use the separate `antseed-gateway` adapter and its scoped
  receipt session, never the local buyer control-secret field. Run its gateway
  tests too. Keep models without an enforceable upstream cost contract disabled.
  For AntSeed text, release a refused request only after matching one final
  key-scoped receipt with the exact request, seller, model and refusal, zero
  token counts and no pending or recorded spend. Preserve uncertain supplier exposure.
  Vast account sponsorship uses a private SHA-256 digest in the file adjacent
  to MYCELLIOS_MANAGED_VAST_CONFIG with suffix .sponsor. Apply the operator_sponsored
  migration and drain all older coordinators before enabling it. Keep the nominal
  hold, receipt and operator budgets even when the wallet debit is zero. See
  specs/managed-provider/spec.md and run the isolated managed-purchases suite.
  For managed Vast, AntSeed and exact-zero pooled text, operator coverage may release the
  payer hold after 24 hours and exhausted recovery. Preserve the original
  purchase and its maximum in both budgets. Never charge that payer later.
  See the operator coverage rules in `specs/managed-provider/spec.md`.
  `mycellios/managed/free` ("Mycellios Free") is served only by the distributed
  network (`managed-free-native.ts`, backend `free-native`) for registered
  accounts. No external supplier, AntSeed included, route mapping or rename may
  serve it to them; `managed-text-router.ts` enforces this. The only exception is
  web GuestChat: while it is configured, the AntSeed adapters keep their Free
  alias and probes (`guestFreeAlias`) and the router serves the automatic
  exact-zero AntSeed pool only to `guest:` accounts, never to registered ones and
  never from native job storage. Never add a fallback, free or paid. Admit every currently scheduled chat
  model with a zero price on every available route, at least 4,096 tokens of context, signed
  node identity and a passing tool probe. Voluntary replicas require both a
  dedicated mycellios-free- alias in MYCELLIOS_VOLUNTARY_FREE_REPLICAS and
  signed voluntaryFree consent. Keep paid names and guest pricing separate.
  Check voluntary-free, economic-ledger and managed-free-native tests. Spread turns over models
  and move to another only when nothing was submitted. Keep the tool probe at
  temperature zero and require one valid get_weather call with Madrid as a string.
  Renew before expiry with a bounded grace for busy or late checks. Discard
  stale results after removal and requalify returning models without a failure
  cooldown. A failed renewal revokes the pass immediately. A busy slot does not
  invalidate qualification. Recheck price and capacity before each bounded
  pre-dispatch retry. Never replay accepted work. Recheck on dispatch, require
  a signed execution receipt and exclude guests from native job storage (guests
  use the AntSeed exception above). MYCELLIOS_FREE_NATIVE_MODELS optionally restricts the
  models (set but empty admits none). `MYCELLIOS_MANAGED_UPSTREAM=native` needs no
  third-party key. With MYCELLIOS_MANAGED_TEXT_ROUTES, registered Free exists
  only when mapped to `free-native`; the guest AntSeed pool ignores those routes.
  Keep the per-account free daily cap. Check managed-free-native,
  managed-free-network and isolated managed-purchases tests. The paid OpenRouter
  adapter still excludes zero-priced models. Exact-zero AntSeed offers remain only
  under their own model ids: skip stakers-only sellers, assume a bounded window when
  undeclared, rest exhausted or staked-only sellers and retry an explicit 429
  allowance refusal only on another exact-zero route, never on a priced one.
  A free route publishes and admits the seller's whole
  declared window (freeTextLimits, MANAGED_FREE_TEXT_MAX_REQUEST_BYTES = 1 MiB),
  not the paid 128 KiB byte bound, so a Mico's instructions and tools fit; paid
  OpenRouter and AntSeed routes keep that bound. Vast GGUF uses a separate
  4 MiB request budget and tokenized admission against the shared context. Check tests/managed-free-offers.test.ts,
  tests/managed-provider.test.ts and the isolated managed-purchases suite.
  `token-bounded-v2` expands only verified text/tool offers behind an advertised
  gateway reservation contract. Preserve `deepseek-bounded-v1` and recovery of
  its existing jobs. The protected operator key requires bounded paid admission;
  quoted per-offer rates narrow upstream policy without changing wallet budgets.
  Run `node --test scripts/antseed-gateway/text-cost-contract.test.mjs` and the
  gateway V1/V2 plus isolated managed-purchases tests for this boundary.
  `scripts/antseed-gateway/maintenance-barrier.mjs` fences new HTTP inference
  while admitted responses and worker completion traffic drain, including on
  keepalive sockets. Install only through an authorized local process channel;
  never expose a debugger or a public maintenance endpoint. Check its focused
  test, active inference admissions and durable jobs before replacing either
  runtime; open telemetry subscriptions are counted separately. Build gateway
  overlays with `scripts/antseed-gateway/Dockerfile` from the inspected immutable
  image and exact upstream hashes. Its production-UID imports must pass before
  promotion; root-only fixture imports do not qualify runtime file permissions.
  Paid gateway admission also needs a lifetime funded envelope; count settled
  spend and unresolved holds across restarts and UTC days before supplier POSTs.
  Rank eligible gateway peers by bounded effective reputation, with stable peer-id
  ties; quality never relaxes price/capability admission. Keep each quote pinned
  through execution and never reroute or replay an uncertain supplier POST.
  Gateway 0.1.196 may omit its response tag header: retain the seller-attributed
  answer and resolve the tag from exactly one authenticated key/nonce/seller/model
  ledger match. Missing tags never waive signed token coverage or actual cost.
  Its stream may also wrap vendor chunks with a separate empty role/usage id.
  Accept only that paired envelope in the AntSeed adapter; keep payload identities,
  terminal markers and complete usage strict, and other providers unchanged.
  Normalize only the known DeepSeek vendor discovery namespace to its stable
  public id; selected peers must still advertise the literal bounded service.
- Account-funded browser expert stages use `specs/agent-browser-contribution/spec.md`.
  Keep their explicit operator opt-in, approved artifact/price bounds, signed live
  account binding and independent full-output reference. They are not native
  physical evidence. The explicit complete-text pilot uses pinned GPT-2 ONNX, BPE,
  CPU/WASM generation and full independent token verification; it is not a tools
  model or WebGPU text acceleration. Keep decoding/reference in terminable workers
  and ORT external WASM assets under the lockfile. Check browser-text work,
  decoder/assets tests and the focused worker bundle build.
  Apply their private schema
  through the migration owner; preserve atomic buyer debit/earned credit, replay
  recovery and zero rewards for benchmarks/failures. Check browser-inference
  PostgreSQL, browser-funded-hub/reference and Agent contribution/account tests.
- Optional private AntSeed ingress uses `MYCELLIOS_PRIVATE_BASE_URL` and the
  same authenticated API/key limits. It binds loopback only, accepts only `jev`,
  and retries only explicit account-concurrency rejection for at most 30 seconds.
  Verify with `node scripts/check-antseed-jev-bridge.mjs`. Never retry failed
  model execution or broaden an account's concurrency to make a canary pass.
- Pinned AntSeed gateway calls for `jev` must select
  `X-Antseed-Provider: mycellios-decisions`. On a seller with several providers,
  omitting this selector can attribute another provider's price to the response.
  Verify a real successful buyer receipt with `served_free=1`; never rewrite an
  earlier receipt to make that gate pass.
- Select seller providers explicitly when an upstream is unavailable; preserve
  original configuration, identity and remaining prices. Passing an existing
  buyer request does not establish discovery while the official gas guard pauses
  announcements. Never bypass that guard or infer permission to fund a wallet.
- Runtime descriptors may contain credentials in argument arrays. Read only
  allowlisted fields; never print complete descriptors, environment or vault
  exports. Rotate exposed credentials in the canonical vault and all consumers,
  then verify new acceptance and old rejection without logging secret values.
- Decision actor control traffic may reuse authenticated TLS channels. Keep poll/
  result and active permit channels separate; authenticate each request and close
  invalid framing/authentication paths. Preserve all existing permit, deadline,
  owner, freshness and frame bounds; do not replay uncertain model execution.
  Preserve bounded owner-cancellation codes without logging request data.
  Authenticated health may include bounded executor observations; accept the
  optional field and reject stale, unavailable or duplicate stage observations.
  Full-context AntSeed qualification uses SSE and must reach the successful final
  result/usage and terminal event. Preserve absolute native leases and bounded
  local HTTP responses; do not increase shared provider/buyer timeouts.
- Native CPU observations preserve the existing units and owner limits. Use at least
  five seconds per CPU sample, coalesce overlapping observations and reset the
  startup baseline only when monitoring begins. Keep thermal/RAM/disk checks and
  snapshot reconciliation ordering intact.
- Engine activation authority configuration accepts the legacy single document
  or an array with one sealed authority per model source. Keep model-specific
  manifests, runtime profiles and draft bindings separate. Qualify each model
  independently before adding its authority to production.
- Pace native GGUF package hashing on Windows without skipping any digest checks.
  Use bounded 1 MiB reads on every platform, including the final partial block.
  Cancellation must interrupt both streaming and pacing waits. Check stage-artifact-preparer.
- Only an explicitly CPU-configured native node may set `runtime.cpuMemoryOfferMiB`.
  Preserve the default fallback, half-budget and half-host caps on explicit offers,
  zero physical VRAM, live availability and reserves. Check node-config-store,
  desktop-hardware-selection and connected-executor-activation.
- On a planned stop of a running pipeline, let the root send SHUTDOWN before
  aborting the shared launch signal. Give remote exits one bounded grace period.
  Startup cancellation and runtime failure still abort immediately. Verify
  `tests/launch-supervisor.test.ts` and the worker tunnel tests.
- Automatic llama.cpp routes reserve active sequence slots before allocating
  retained sessions. Keep their sum within the four native executor slots.
  Use the same pinned GGUF index, context and slot budget for capacity,
  placement and launch. On long prompts prefer full llama.cpp batches in
  automatic plans, preserving explicit phase plans and exact verification.
  Use an authenticated GGUF header only within its own launch. Always verify
  the sealed package again on the next launch, even with a cached view.
  Compact CPU stages need every hidden row but only the tail needs logits.
  The private suggest_decode_split helper only proposes a new two-stage trial.
  Supply memory-qualified cuts and two runs of paired decode times without network or
  prompt work. Rebenchmark before changing placement. Check test_llama_cpp_rebalance.
  The private Muse CPU probe pins a 24/28 split and b12613 Linux x64.
  Keep the residual callback restricted to the verified tail. Check
  test_muse_stage and test_muse_residual alongside the llama_cpp tests.
  Keep probe_decode_group confined to private compact CPU trials. Compare
  every stream against its own serial token IDs before reporting throughput.
  Check test_llama_cpp_runtime and test_llama_cpp_stage.
  The private LlamaCppDraftProvider requires an isolated complete GGUF stage,
  matching token IDs and a separate memory budget. Keep its KV scoped to one
  request and verify every proposal with the target. Check test_llama_cpp_draft
  and test_macro_wave_adapter. This adapter is not a public launch profile.
  A private node team (specs/node-teams/spec.md) divides the tokens of one
  request between nodes with the same complete GGUF. Members take whole
  64-token units of a prompt, 8 or more tokens of its shorter end and at most 7 of
  a verification run. The leader must be able to finish alone at any point.
  Remembered rows stay in memory, within one scope. Check test_llama_cpp_team.
  A new chat of a layer pipeline may begin with a copy of the common text that a
  retained one has read (specs/shared-beginnings/spec.md). Only the coordinator
  may declare text common, never a client. Keep every chunk within that text or
  outside it, so a copy gives what reading it all would. Check test_session_reuse
  and test_engine.
  The last stage draws the words of a request with a temperature
  (specs/sampled-words/spec.md). The number of a word depends only on its seed and
  place, so keep it that way for guesses, retries and recovery. Send a frame that
  older stages do not know only when StageAbility in READY says that all of them
  do. A route whose last stage cannot score words refuses such a request instead
  of failing. Check test_sampled_words and test_lossless_sampling.
  The root of a layer pipeline may send guessed words behind the pending ones
  (specs/lookahead/spec.md). Each travels alone in an ordinary frame, so answers do
  not change. Only the root needs to know the option. Keep it off for older roots,
  whose server would not start. A small model that guesses must have the same
  tokens. Check test_lookahead and test_recovery.
  A long text does not stop the other chats of a layer pipeline
  (specs/shared-route/spec.md). Compact CPU stages pause only after a complete ggml
  operation, and every request has its own context, so its bits do not change.
  Keep the frames of one request in order, and let each stage decide alone, since
  older ones serve in the order of arrival. Check test_give_way and
  test_prompt_order, also with a real model when the pinned llama.cpp changes.
  A node with the complete model serves its chats by turns in the only thread that
  uses the runner, and keeps conversations only with llama.cpp. An error ends one
  request, never that thread. Check test_turns and test_conversations.
  Kept conversations may wait in RAM instead of in a llama.cpp sequence, never on
  a disk. Only the stage knows where each one is, and a request that is computing
  keeps its sequence. Check test_waiting_requests, also with a real model.
  Preserve the native stream's validated finish reason for tasks and canaries.
  EOS can coincide with the output cap. Check adapters and worker-hardening.
  Check full-block prefill, truncation and verification against one stage
  when changing the pinned llama.cpp build or its output selection.
  Wait for a measured directed return path. Test
  native-gguf-model, connected-executor-activation and the affected Python
  llama_cpp suites. Direct renewal requires both peers to confirm delivered
  offsets. Verify direct-route-lifetime and runtime-direct-transport-integration.
- Contribution reconciliation may pause a node but must not resume a persisted
  owner pause. Resume requires a fresh explicit control command; component activation
  must also read the current persisted state. Verify node-command-applicator and
  node-command-client tests, including pause persistence across restart.
- Resource limits are self-clearing holds (`specs/node-cache-eviction/spec.md`):
  close admission, never persist `contributionEnabled` or stop the node, and resume
  after the hysteresis margin. Cache eviction removes only listed regenerable
  entries, never anything in use, pinned, component, llama.cpp build or unknown;
  CAS packages only through the Python locked cleanup. Check node-cache-eviction,
  node-resource-governor, node-resource-incident and node-command-applicator tests.
- The managed CUDA embedding launcher is `scripts/embedding-gpu-bootstrap.py`.
  It uses normal process priority inside the existing Windows Job; preserve the
  pre-import barrier, owner CPU/memory quotas and kill-on-job-close behavior.
  Check the launcher with `python tests/embedding_gpu_bootstrap_test.py`.

- Account-funded browser expert stages use `specs/agent-browser-contribution/spec.md`.
  Keep their explicit operator opt-in, approved artifact/price bounds, signed live
  account binding and independent full-output reference. They are not native
  physical evidence. The explicit complete-text pilot uses pinned GPT-2 ONNX, BPE,
  CPU/WASM generation and full independent token verification; it is not a tools
  model or WebGPU text acceleration. Keep decoding/reference in terminable workers
  and ORT external WASM assets under the lockfile. Check browser-text work,
  decoder/assets tests and the focused worker bundle build.
  Apply their private schema
  through the migration owner; preserve atomic buyer debit/earned credit, replay
  recovery and zero rewards for benchmarks/failures. Check browser-inference
  PostgreSQL, browser-funded-hub/reference and Agent contribution/account tests.

- Settings release qualification uses `.github/workflows/settings-release-qualification.yml`
  for the additive Mico migration, account/Space policy checks, hosted-app ownership
  and welcome-credit idempotency on isolated PostgreSQL. It never targets production
  databases or submits paid inference; keep the supplier funding-limit regressions.

- Proportional Agent CI selects changed tests plus source-directory regression siblings,
  without repeating changed tests or recursively expanding shared contract barrels into
  the complete workspace suite. Shared contracts still typecheck web/API/worker/Desktop;
  keep executor sibling regressions and the dedicated PostgreSQL/native/browser gates.

- Native Muse text (`mycellios-muse-glimmer-1.5-30b`) requires one paired
  Linux CUDA device, exclusive `MYCELLIOS_MUSE_NODE` and independently qualified
  `MYCELLIOS_MUSE_APPROVALS` per device. Preserve the binary and GGUF pins,
  session canary, physical fingerprints, sealed lease and payer hold. Only the
  current owner can earn the transfer. The v2 pricing policy uses denominator
  20 for both reservations and receipts. See docs/DEVELOPMENT.md and check
  muse-replica, muse-pricing and magnitude-network with isolated PostgreSQL.
  Keep the managed route and private GGUF pilot separate from native receipts.

- An enrolled Linux node can supervise a dedicated Muse process with
  MYCELLIOS_NODE_GGUF (docs/DEVELOPMENT.md). Keep runtime.residentModels
  observational, preserve owner pause/drain and never offer the same GPU for
  mesh work. Check standalone-gguf, node-reconciliation-store and worker-update-drain.
- Private full-model GGUF nodes use the opt-in /gguf coordinator namespace
  and pinned operator manifest in docs/DEVELOPMENT.md. Keep them separate from
  mesh admission, billing and distributed evidence. Preserve acknowledged WebSocket
  fragments so large uploads cannot starve worker pings over SSH.
  Resume interrupted streams only on the same signed worker process. Preserve
  the bounded replay window by pausing reads while disconnected. Never resend a complete inference command. Run tsc -p tsconfig.build.json (production types) and
  tests/standalone-gguf.test.ts on Linux and qualify the actual pinned llama-server builds independently.
  Muse vision requires a verified projector and the worker vision flag. Keep its shared pool at 512K,
  restrict inputs to inline PNG and JPEG, reserve visual tokens and disable prefix reuse on image turns.
  Serialize each identified Muse conversation, even across short and large turns.
  Share museCapacity between Vast and the worker for identified Muse text.
  Limit identified conversations to six per owner, including Vast usage retries.
  Keep all 12 worker slots available across owners and cap identified medium
  and large requests together at four per node. Preserve
  measured KV limits. Allow independent ordinary Muse calls from one owner to run in parallel.
  Verified Muse sales have a separate pending limit of 12. Share the same 12 active
  slots and KV pool, honor aged requests and never trust unsigned priority metadata.
  Keep seller signing keys off the GPU and strip signed metadata before tokenization.
  Preserve the interactive reservation, bounded wait priority and continuous
  prefill in docs/DEVELOPMENT.md. Never split a document into paid subrequests.
  Reuse Muse prefixes only in worker-selected slots for the same account and
  conversation. Preserve full token admission, consent and billing. Keep cache
  metadata outside quotes and the model payload. Upgrade private node and
  bridge before enabling conversation affinity on the public route.
- In MYCELLIOS_SHARED_GPU_CONFIG, museOnly: true serves paid Muse text from
  Salad alone, even if the Vast config is retained for sponsorship. Only
  these dedicated salad-muse purchases are outside the prepaid supplier
  lifetime limit. Keep daily and request caps, user charges, receipt recovery
  and shared safety stops. Never reclassify historical or mixed routes. Check
  muse-3090 and 32768 context (also 131072 for dedicated Salad) before advertising it. Never infer ownership
  or issue contribution credits from the shared endpoint. Keep consent,
  admission, holds and receipts. Exercise managed-text-router and managed-media.
- Keep managed Vast admission ahead of reservation and shared by Muse and Qwen
  for each paying account. A waiting request must not hold Credits or send an
  inference. Keep replay available and recheck consent and pricing on dispatch.
  Exercise tests/managed-text-stream.test.ts when changing Muse tool calls.
  Reserve managed_vast_catalog_unavailable for transient discovery failures
  before the initial quote. Agent relies on this to retry before any charge.
- Keep managed chat refusals consistent in JSON and SSE. Installed Agent clients
  use the public error text to recognize an operator limit or unavailable model.
  Preserve the distinction between a confirmed refusal before submission and
  an unknown outcome. Never infer retry safety from a generic provider error.
- Agent Settings → Models owns the Vast permission. The public account dialog links there.
  Accept only omitted or false `store` on Vast requests and keep it out of the GGUF payload.
  Optional managed Vast text uses the existing Credits gateway and versioned
  account consent before dispatch. Keep the GGUF bridge private and the account
  signing key off workers. See docs/DEVELOPMENT.md and exercise managed-provider,
  managed-purchases.postgres and standalone-gguf tests together.

- The private Kitten AntSeed adapter uses offline INT4 inference on CPU and
  a single authenticated chat message. Preserve the explicit language prefix,
  input token accounting and 1 MiB WAV limit. Run python3 -m unittest discover
  -s scripts/antseed-kitten and check one real clip before activation.

- The private AntSeed Whisper adapter in scripts/antseed-whisper accepts one
  inline mono PCM16 WAV at 16 or 24 kHz. Keep the 30-second and byte limits,
  original digest, bearer authentication and fixed private engine destination.
  Log only rejection codes. Check with python3 -m unittest discover -s
  scripts/antseed-whisper and verify a real Kokoro clip before activation.

- On the Mycellios AntSeed seller, only Kokoro Free is advertised at zero price.
  Keep the paid Muse and Kitten providers and both Kokoro variants. Keep
  Whisper Base and Muse Free private. The opt-in managed direct models use
  MYCELLIOS_MANAGED_DIRECT_FREE_CONFIG, authenticated accounts and zero quotes.
  Route Muse Free through the enrolled GGUF node with Vast consent. Keep
  seller credentials out of this path. Use private HTTPS for Whisper and keep
  raw Whisper audio out of durable state. Check tests/managed-text-router.test.ts.
  Exempt only the trusted direct-free provider from the daily allowance at
  quote and reservation. Serialize only Whisper. Keep the zero-price direct Muse
  concurrency budget separate from ordinary API calls. Deploy the worker
  before the coordinator and keep the
  external free allowance. Check tests/managed-purchases.postgres.test.ts.
  Keep the legacy seller trial separate from Mycellios. That trial uses its private bridge,
  runs one replica with persistent state and counts health probes toward the
  daily cap. Keep text-only history within 1,000 UTF-8 bytes in total and
  buffer streaming responses until validation. Log only fixed reason codes.
  Never retry or upgrade free requests to paid ones. Run node --test
  scripts/antseed-muse/trial.test.mjs when changing these limits.

- The optional Muse AntSeed seller adapter in scripts/antseed-muse uses only
  authenticated managed chat with inline PNG/JPEG and UTF-8 text attachments.
  PDF, audio and video require the offline media.yaml converter. Run bash
  scripts/antseed-muse/check-media.sh before advertising these inputs.
  ANTSEED_OFFER pins one model per bridge: muse (default) or qwen4, never by request.
  Never fetch buyer URLs or read attachment paths. Keep the GGUF listener private, credentials
  separate and provider activation manual. Map managed_model_unavailable to HTTP 503
  so AntSeed probes detect downtime. Never retry a purchase in the bridge.
  MUSE_EXTENDED=1 requires the v2 signed worker and a 0.028 Credit ceiling.
  Verify long context and function calls through the seller before listing them.
  Emit buffered SSE only after validating
  a single bounded upstream completion. Check with node --test
  scripts/antseed-muse/bridge.test.mjs and bash scripts/antseed-muse/check-container.sh.
  See docs/DEVELOPMENT.md for deployment limits and buyer disclosure.

- The experimental OpenCode adapter in `scripts/muse-t3` is opt-in. Keep it
  separate from managed Muse. Validate each call against the offered schemas
  after a complete, settled native reply. Only the client executes tools.
  Preserve account funding, idempotency, caller approvals and node qualification.
  Never enable it by default based on simulated responses.

- The private handler in scripts/antseed-media is disabled by default. Only a
  trusted seller host may supply authenticated peer and stable sale IDs, fresh
  spare capacity and a persistent SQLite file. Reconcile uncertain submissions
  using status alone. Never expose reconciliation or credentials to buyers.
