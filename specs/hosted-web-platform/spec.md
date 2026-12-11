# Hosted web platform

Status: phases 1 (Bridge v2), 1b (Mico skill), 2 (private sharing and `user`), 3 (`db`),
4 (`self`), 5 (Desktop apps), 6 (`connectors` and `model`) and 7 (`room`) implemented;
`assets` and other additions remain a draft plan, open for revision.

## Goal

Any web a person or a Mico builds can become a small app: it keeps data, knows who
is viewing it, is shared privately with chosen people and roles, can be improved
by talking to a Mico, and can open as a Desktop app with its own window and icon.
The platform decides what each page may do; the page only asks.

Reference model: hosted artifact platforms where a page is ordinary HTML, declares
named capabilities, and reaches each one through a host-owned API that may answer
"unavailable". This spec adapts that model to Mycellios accounts, Spaces, Micos
and Credits. It extends `specs/hosted-webs/spec.md`; it does not replace Apps v1
(`specs/apps-standard/spec.md`), which stays a separate declarative format.

Example target: a personal dashboard that reads public data (wallets, prices,
anything with a public HTTPS API), stores the person's settings and history,
is shared with one other person who sees the same data, and is extended by asking
a Mico to change the page or the data.

## What exists today

- `HostedWeb`, revisions, pins, snapshots, per-user data and files in
  `src/agent/packages/db/prisma/schema.prisma`.
- Micos edit drafts with `app_read` / `app_write`
  (`src/agent/packages/adapters/src/hosted-app-tools.ts`); the owner publishes a
  frozen revision explicitly. Who may open it is a separate choice (phase 2).
- Capabilities `downloads`, `storage`, `files`
  (`src/agent/packages/contracts/src/hosted-webs.ts`), frozen into the revision
  digest. `storage` is per user; `files` is off by default.
- Bridge: the Hifa Store page answers `mycellios.storage` messages from the exact
  iframe it rendered (`src/agent/apps/web/src/pages/marketplace/app-storage-bridge.ts`).
- CSP `sandbox allow-scripts`, no `allow-same-origin`, `connect-src https:`
  (`src/agent/packages/core/src/node/hosted-web-bundle.ts`). Pages can call public
  HTTPS APIs that allow any origin; they cannot hold secrets.
- Precedents: private per-member sharing with a daily Credit allowance
  (`MicoShare`, `MicoShareMember`); secondary Desktop windows on the server session
  (`src/agent/apps/desktop/src/floating-chats.ts`); MCP servers and Composio
  connectors for Micos.

## Boundaries that stay

- Hosted content is untrusted. It keeps the opaque sandbox (no
  `allow-same-origin`), never receives Desktop/Node APIs, cookies, tokens, account
  or Space IDs, and never navigates the top window. Every power goes through the
  host bridge, which checks the exact frame, the revision's declared capabilities,
  the viewer's role and consent on every call.
- Rights come only from declared capabilities frozen into the revision being
  viewed (or the owner's draft preview, in a separate namespace). Unknown names
  are rejected. Clones start without grants.
- Data a page or Mico writes is shared, untrusted data, never instructions to a
  Mico. Values reach the page as data; the page renders them as text.
- Space encryption, forced RLS and deletion with the app apply to every new table.
- No server-side proxy for author-supplied URLs. Server-side calls happen only
  through explicitly connected connectors (phase 6).

## Design

### Page API

A page calls `const db = await mycellios.use("db")` through a small host-served
script (`/_mycellios/runtime.js`, same origin as the hosted files). It resolves to
the capability's frozen namespace or `null` when unavailable, not declared, not
granted or refused. Pages must render without any capability. The runtime only
wraps `postMessage` to the host; the host remains the authority.

The current `mycellios.storage` message stays supported for existing apps.

### Sharing and roles

An app has visibility `private` (default for new apps), `space` (members of its
Space), `people` (chosen Space members) or `public` (current publication).
Roles: `view` < `interact` < `edit` < `owner`. `edit` may change the draft and
publish; `interact` may write shared data per the rules; `view` reads. Public
visitors are `view` without identity and get `null` for `user`, `db` writes and
every paid capability. Withdrawal and role removal take effect on the next call.

### Capabilities

| Name | What the page gets | Phase |
|---|---|---|
| `storage` | Existing per-user key/value | exists |
| `downloads` | Save a generated file | exists |
| `files` | Large per-user files (deployment opt-in) | exists |
| `user` | `isOwner()`, `role()`, opaque per-app `id()`, `profiles(ids)` display names of people with access | exists |
| `db` | Documents and collections, shared and per person, declared rules, live updates | exists |
| `self` | Save a new version of the page itself (page as the record) | 4 |
| `desktop` | Install as app (window, icon, OS shortcut) | 5 |
| `connectors` | Call the viewer's connected MCP/Composio tools server-side (deployment opt-in) | exists |
| `model` | Ask the default Mycellios model; billed in Credits to the viewer, daily allowance (deployment opt-in) | exists |
| `video` | Quote, record and fetch a narrated demo video of a public site; priced per recording on a host price card, billed in Credits to the viewer (deployment opt-in) | exists |
| `room` | Presence and live messages among current viewers | 7 |
| `assets` | Upload images/media to the app | 7 |

### `db`

- Paths: even segments are documents, odd are collections (`tasks/t1`).
  `people/{self}/...` is private to each viewer.
- Rules declared by the author in the bundle, per path prefix, each a minimum
  role for read and write, plus `self` (only the row's author). Default: read
  `view`, write `interact`.
- Ops: `get`, `set`, `update`, `delete`, `query` (where/orderBy/limit, bounded),
  `subscribe` (live changes; polling fallback first, push later).
- Limits: 1 MiB per document, 10,000 documents and 50 MiB per app; 1,000 documents and 5 MiB
  per person under `people/{self}`.
- Mico access: tools `app_db_read` / `app_db_write` acting as the Mico's owner,
  under the same rules, so "add this to my dashboard" changes data, not code.

### `self`

- A page can replace its own files with `mycellios.use("self").save(files)`, where
  `files` is `[{ path, content }]` for UTF-8 text or `[{ path, base64 }]` for assets.
  It resolves to `{ revision }`; viewers without `interact` get `null` and render a
  read-only page.
- The request carries the revision the host rendered, not one the page chose. If a
  newer revision is live, the save is refused with `conflict`; an identical
  regeneration is not a new revision.
- The live revision's grants (capabilities, `dbRules`, connector allowlist) are kept.
  A save never widens them. Limits: 100 files, 1 MiB each, 4 MiB total, at most 100
  revisions (the owner must publish again after that) and 12 saves per minute.
- A published app keeps `publishedRevisionId`; a shared app keeps
  `sharedRevisionId`. Both move to the new revision atomically under the app lock.

### `room`

- Presence and short text among the people viewing one app, off unless
  `MYCELLIOS_HOSTED_WEB_ROOM_ENABLED=true`. Everyone who can open the app polls and
  appears as presence; `interact` or more may post. Public visitors read and count
  as present, never post.
- The bridge chooses an opaque per-load session, so no identity reaches the app.
  Presence expires after 15 seconds without a poll; messages expire after an hour and
  each poll keeps at most the newest 50. Bounds: 500 characters, 12 messages a minute.
- The API resolves the capability and role first, then runs identified viewers under
  their tenant and public visitors under an explicit system context. Rows carry only
  the app, the session and the role, and are deleted with the app or its Space.

## Phases

1. **Bridge v2.** *Implemented.* Host runtime script, `mycellios.use`, per-capability consent
   prompt in the host, existing `storage`/`downloads`/`files` moved behind it with
   the old message kept. Chrome-free host route (`/app/run/:siteId`) that renders
   the iframe and the bridge, reused by the store and later by Desktop.
   As built: `packages/core/src/node/hosted-web-runtime.ts` (served for any
   `…/_mycellios/runtime.js` path of a published revision or preview; the folder is
   reserved), message names in `packages/contracts/src/hosted-webs.ts`, the bridge in
   `apps/web/src/pages/marketplace/app-storage-bridge.ts`, consent in
   `hosted-app-consent.tsx` (local, per app and user, try/catch; refusal per page
   load, also for raw messages; `downloads` asks nothing; owner previews ask
   nothing), the shared `HostedAppFrame` and `HostedAppRun` (`webs.card`: one
   published app with the Store's projection and Space membership check). `use()`
   waits 5 s for the handshake, extended while the host reports `state: "asking"`.
1b. **Mico skill for hosted webs.** *Implemented.* A skill under `src/agent/skills` (beside
   `create-mycellios-app`) that teaches Micos to build working, multi-screen
   hosted webs: real interactions (navigation, forms, drag and drop, empty and
   error states), no decorative "AI look" (flat fills, no gradients, Agent
   paper/stone tokens by default unless the person asks for another look),
   accessible controls, the `mycellios.use` API with `null` fallbacks, and the
   hosted limits (static files, 1 MiB per file, 4 MiB total, opaque sandbox,
   `connect-src https:` only for public CORS APIs, no secrets in source). Our
   own text and starter; no third-party skill content is copied. Wire it into
   the hosted-app Mico flow the same way existing skills are loaded.
   As built: `skills/build-hosted-web` (SKILL.md and a three-file Notes starter with two
   screens, a form saved with `storage`, empty/error states and the `null` fallback), copied
   by `scripts/build-hosted-web-skill.mjs` into `packages/adapters/src/hosted-web-skill.json`
   and registered as the read-only built-in skill "Build hosted web" (starter inline), so
   every Mico reaches it with `skill_read`; `app_write` points to it.
   `hosted-web-skill.test.ts` checks the copy, registration and starter admission.
2. **Private sharing and `user`.** *Implemented.* Visibility and roles on `HostedWeb`,
   share dialog modelled on `MicoShare`, access checks on every host route and bridge
   call, `user` capability.
   As built: `hosted_webs.visibility`/`spaceRole` and `hosted_web_members` (migration
   `20261128120000_hosted_web_sharing`: published apps backfilled to `public`, others
   `private`; forced RLS: the owner manages rows, a person reads only their own; rows
   cascade with the app and with Space membership, and must name the app's own Space).
   Image rollback: the previous release serves, lists and lets anyone clone every app with
   `publishedRevisionId`, so that column holds the live revision of public apps only; every
   other app keeps it in `sharedRevisionId` (same migration, additive). A visibility change
   moves the revision between them in the sharing transaction, publication writes the column
   for the current visibility and withdrawal clears both. The rule is also read the other way:
   an app with `publishedRevisionId` is public whatever `visibility` says
   (`hostedWebVisibilitySql`), so an app the previous release publishes on the migrated schema
   (deploy window, rollback) stays public, as that release promised; the owner can then make
   it private. `verify-hosted-webs-db.ts` runs the previous release's query after every change.
   `packages/db/src/hosted-web-access.ts` resolves the viewer's role as system on every
   call (`hostedWebAccessRole` is the pure rule; `listHostedWebs` applies the same rule in
   SQL). The owner is implicit; `space` gives every Space member `spaceRole` (a listed role
   can raise it); `people` only listed members; `public` anyone at `view`, anonymous unless
   listed. If the owner left the Space nobody else may open it. Publication never changes
   the visibility. The public document route serves only `public` apps; every other app
   loads from `/api/web-view/<token>/`, a 30-minute HMAC-signed address naming one viewer
   and revision (`webs.open`), whose access is read again for every file; it never carries
   a session. The frame renews it two minutes before expiry without reloading; a page loaded
   with an expired address reports itself to the parent, which reopens the same relative page
   under the fresh address (one retry for an address refused before expiry). Store cards list a draft title, `visibility` and edit actions only for the
   owner and editors, and covers only for public apps. `webs.draft/save/revision/preview/
   publish` admit `edit` and run on the owner's rows; creating, sharing (`webs.sharing`),
   withdrawal, history, Mico assignment and clones of non-public apps stay with the owner, and
   so do the address (slug) and the browser permissions: an editor's save must keep both.
   People in a Space someone else owns reach only the `webs` procedures listed in
   `SHARED_SPACE_WEB_PROCEDURES` (`apps/api/src/routes/context.ts`). Bridge data and file
   ops require at least `view` (each person keeps their own per-user rows, as before);
   preview namespaces require `edit`. `user` (`webs.viewer`, `webs.profiles`) answers
   `isOwner`, `role`, an opaque id (HMAC of app and person, never the account id; its key is
   derived with HKDF from `ENCRYPTION_KEY`, which never rotates, so ids survive a
   `SCREEN_PROXY_SECRET` rotation, which only ends open view addresses) and
   display names of people who currently have access; public-only visitors get `null`
   and it asks no consent. The share dialog is `HostedWebShareDialog.tsx` (Lingui en/es).
3. **`db`.** *Implemented.* Tables, rules, bridge ops, live updates, Mico tools. Exit: two people
   with access see each other's writes according to the declared rules; a person
   without access sees nothing; RLS denial verified on PostgreSQL.
   As built: rules and paths in `packages/contracts/src/hosted-web-db.ts`. The bundle carries
   `dbRules` (at most 32 `{ path, read, write, self? }`, only with `db` declared, canonical order,
   omitted when empty so existing digests stay), frozen with the revision; editors cannot change
   them (like capabilities) and app_write keeps them. The longest declared prefix wins; declared
   rules deny every path none covers; without rules shared paths are read `view` / write
   `interact` and `people/{self}` read/write `view`. `{self}` is only valid as `people/{self}`;
   `people/<anything else>` and the bare `people` collection are refused. `self: true` lets only a
   document's author change or delete it (anyone with `write` may still create). Documents are
   JSON objects in `hosted_web_docs` (migration `20261129100000_hosted_web_docs`, a new table
   only): keyed by (app, preview, person, path), shared rows in the app's Space with
   `personUserId` null, private rows with the viewer's id; `value` Space-encrypted and bound to the
   app; author (SET NULL), version, timestamps; deleted with the app, with the Space and, for
   private rows, with the person's membership. Forced RLS: the person must be in the row's Space,
   private rows are only theirs, shared rows need access to the app (`hosted_web_docs_reachable`,
   which reads `hosted_webs`/`hosted_web_members` in system context for the current user only:
   owner, editors for the preview namespace, Space/public/listed for the live one). The shared
   service `packages/db/src/hosted-web-docs.ts` checks the rule on every call and serializes writes
   per app namespace for the quotas (1 MiB per document, 10,000 documents and 50 MiB per app,
   1,000 documents and 5 MiB per person under `people/{self}`; private rows are counted as
   system). `set`/`update`/`delete` take `ifVersion` (0 = must not exist) and fail with
   `conflict`; queries take up to 5 `where` clauses (`== != < <= > >=` on top-level scalar
   fields, same-type comparisons only), 2 `orderBy` and `limit` ≤ 200, and read at most 2,000
   documents of a collection when filtered or sorted. Answers carry an etag of the paths and
   versions, so an unchanged poll answers `unchanged` without decrypting. `webs.db.*`
   (`apps/api/src/hosted-webs/db.ts`) reads the viewer's role, the exact revision's grant and its
   rules as system on every call; known viewers run under their own tenant, public-only visitors
   read `view` shared paths as system after that check and never write; authors are shown as the
   `user` capability's opaque ids (null for visitors). The bridge forwards `db.*` storage
   messages from the exact frame with an error `code`; the runtime gives `doc`, `collection`
   (`add`, `query`, `get`), `query` and `subscribe`, which polls every 4 s while the page is
   visible (paused when hidden, at most 20 per page) and calls the handler only on a changed
   etag. `db` asks no consent: the owner's sharing already decides who may open the app. Micos
   use `app_db_read`/`app_db_write` (`packages/adapters/src/hosted-app-db-tools.ts`): the app comes
   from the run's conversation binding exactly as for `app_read`/`app_write`, the Mico acts as the
   owner under the rules of the live revision (or the draft for `preview: true`), and sees authors
   only as "owner"/"another person". The editor's "Datos" disclosure shows collections and counts
   (`webs.db.summary`, owner and editors), never values.
4. **`self`.** A viewer with `interact` or above saves a regenerated page as a new
   revision, with conflict detection; read-only viewers get a read-only page.
5. **Desktop apps.** One window per (account, Space, site) on the host route,
   modelled on `floating-chats.ts`: `sandbox: true`, no preload, navigation locked,
   title and cover icon, saved size/position, installed list in local settings.
   Then OS shortcuts: `--open-hosted-app=<account>:<space>:<siteId>` through
   `second-instance.ts`, Windows Start menu shortcut, Linux `.desktop` entry;
   macOS is an open decision. No Desktop-native powers for content.
   *Implemented.* As built: `apps/desktop/src/app-windows.ts` (one window per
   origin/account/Space/site, `sandbox` and `contextIsolation`, no `nodeIntegration`, no
   preload, the main window's session; only the exact `/app/run/:siteId?space=` URL may load,
   other server pages show the main window and other sites open in the system browser; popups
   are denied; bounds are saved per app; windows close on an account change). The run page
   reads `?space=` so the window does not follow the main window's Space; `webs.card` still
   checks access. `hosted-app-installs.ts` keeps the installed list and bounds in
   `hosted-apps.json` (private; a damaged file reads as empty) and writes the Windows
   `Start Menu/Programs/Mycellios Apps/<title>.lnk` or the Linux
   `~/.local/share/applications/mycellios-app-<hash>.desktop`, with the cover cropped to a
   256 px PNG (ICO on Windows) under `hosted-app-icons` in the Desktop profile; uninstall
   removes both. `hosted-apps-ipc.ts` serves `desktop.hostedApps.list/install/uninstall/open`
   to the main window's main frame only, takes the account from the signed-in main window,
   installs only from its current Space and reads the cover from its published path (bounded,
   image types only). An `--open-hosted-app` launch waits up to 5 minutes for the main window
   to sign in to that account; another account only shows the main window. The web controls
   live in `apps/web/src/pages/marketplace/DesktopHostedApps.tsx` and render only with the
   Desktop bridge.
6. **`connectors` and `model`.** Server-side calls with the viewer's connections
   and consent, a declared tool allowlist per revision, rate limits; model calls
   billed in Credits with a per-person daily allowance like `MicoShare`, never on
   load without a viewer action, never for public visitors.
   *Implemented.* As built: both names follow `user` in `HOSTED_WEB_CAPABILITIES` (existing
   digests unchanged). A bundle with `connectors` must carry `connectors: [{ server, tools }]`
   (`mcp:<slug>` or `composio:<toolkit>`, 1-8 servers, 1-32 tools each); admission
   (`hosted-web-bundle.ts`) sorts it into the digest after `capabilities`, refuses duplicates,
   an allowlist without the capability and Composio meta tools (`COMPOSIO_*`, which run other
   tools). Editors keep it like the capabilities; Micos' `app_write` keeps it; clones drop it.
   The owner writes it in the editor, one line per server. Server side
   (`apps/api/src/hosted-webs/connectors.ts`, `model.ts`; `webs.connectors.status/describe/
   call`, `webs.model.status/ask`): unavailable unless the flag is `true`; the revision must
   declare it; the viewer must be identified (never public-only visitors) and, in a draft
   preview, the owner. `connectors` also needs `interact`. The viewer's own connections and
   wallet live in their "home" Space (`viewer-home.ts`): the current Space when they own it,
   else their Personal Space, never the app owner's. A connector call checks the frozen
   allowlist, finds the viewer's enabled `McpServer` with that slug
   (`McpConnector.callServerTool`/`listServerTools`) or their connected Composio `Connection`
   (`not_connected` otherwise), allows 64 KiB of input, 256 KiB of output, 30 s, 30 calls a
   minute and 4 at once per viewer and app, and returns plain JSON or a code
   (`HOSTED_WEB_CALL_ERRORS`), never upstream errors or tokens. `model` takes text or up to 40
   messages ending with the user (32,000 characters), answers with up to 2,048 tokens of the
   deployment's default model (no tools, no fallbacks, one question at a time, 10 a minute)
   and needs `modelCreditsEnabled` and a Credits wallet. Each hold is `reserveModelCredits` on
   the viewer's organization with a call id `hweb:<site>:<viewer>:…`, checked under the wallet
   lock against `hosted_webs.modelDailyAllowanceMicros` (default 1,000,000, additive migration
   `20261129100000_hosted_web_model_allowance`) for the UTC day; receipts and usage follow the
   ordinary path. Refusals are `allowance_exhausted` and `insufficient_credits`; Pi makes no
   hidden retries for metered calls and nothing is replayed. The bridge asks before the first
   model question (it spends the viewer's Credits) and before the first call to each server
   (listing its tools and marking those not declared read-only as "May change your data");
   an unconnected server answers `not_connected` without asking. Owner previews ask nothing.
   The runtime exposes `connectors.call(server, tool, input)` and `model.ask(input, { onText })`
   (whole answer, no streaming yet); errors carry `error.code`. The owner cannot change the
   allowance from the UI yet (the column keeps its default).
7. **`video`.** A Credit-billed recording capability, designed like `model`: the page asks, the
   host and server keep the money. `webs.video.status/quote/start/list/poll/file/release`
   (`apps/api/src/hosted-webs/video.ts`) sit on the one gateway to the coordinator's
   `/managed/demo-video/*` (`demo-video-gateway.ts`, the viewer's own Mycellios key; the Mico tool
   `make_demo_video` is untouched). Unavailable unless `MYCELLIOS_HOSTED_WEB_VIDEO_ENABLED`,
   `MYCELLIOS_DEMO_VIDEO_ENABLED` and Credit media (`MYCELLIOS_MANAGED_APPS_ENABLED` or
   `MYCELLIOS_MEDIA_STUDIO_ENABLED`) are `true`; the revision must declare `video`; the viewer needs
   `interact` and must be known (never public-only visitors); the editor preview has no recording, because it cannot show the price card, so `use("video")` is `null` there. Runtime:
   `video.quote(screenplay)` resolves `{ maximumCredits, seconds }` (`seconds` is the recorder's length
   limit), `video.record(screenplay)` resolves `{ id }` only after the host asked the viewer (once per app,
   consent key `video`) and showed its own price card for that recording, `video.status(id)` resolves
   `{ status: "recording" | "ready" | "failed" | "not_started", reason?, seconds?, credits? }`,
   `video.file(id)` a `Blob` (MP4, at most 10 MiB), `video.list()` this viewer's unreleased recordings for the
   app (`[{ id, startedAt, format }]`) and `video.release(id)` tells the service the file is held. The screenplay is
   the Mico tool's JSON (`url` public https, `scenes`, optional `title`, `format`, `voice`). The page never
   names or sees the purchase key: the server mints one per recording and saves it with the exact request and
   quote token before executing (`hosted_web_data` rows under the reserved `_mycellios/` prefix, refused to
   the page's own `storage`), recovers by status only, repeats the identical execute once while the quote is
   valid and never creates a second key or purchase. Errors carry `error.code`: `refused`, `invalid`,
   `insufficient_credits`, `rate_limited`, `unavailable`, `not_found`, `timeout`, `failed`. Demo Studio is
   the first app on it, published as an ordinary bundle.
8. **`room`, `assets`** and other additions after usage shows the need.

Each phase ships on its own and keeps existing apps working.

## Out of scope (for now)

- Desktop-native powers for hosted content (notifications, global shortcuts,
  tray, file system, processes). They need a separate trust model.
- Wallet signing or browser-extension wallets inside hosted pages. Read-only
  public data works through `connect-src https:` or connectors.
- A generic fetch proxy for arbitrary URLs.
- Mobile app windows.

## Decisions (v1 defaults, revisable)

- The runtime script is the documented API; raw `postMessage` stays accepted
  (the runtime is only a wrapper, the host is the authority).
- Existing apps keep their current visibility: published ones stay `public`,
  unpublished ones become `private`. New apps start `private`.
- Sharing is limited to members of the app's Space; no email invitations yet.
- `db` limits as proposed above; live updates poll (bounded interval) first.
- macOS: no OS shortcuts in v1; Desktop apps open from the Desktop app list.
  Windows Start menu and Linux `.desktop` shortcuts only.
- Installed Desktop apps are a local preference; no cross-device sync.
- `connectors` and `model` are off unless
  `MYCELLIOS_HOSTED_WEB_CONNECTORS_ENABLED` / `MYCELLIOS_HOSTED_WEB_MODEL_ENABLED`
  are `true`. Connector tools need an explicit per-revision allowlist; model
  calls use the default model only, with a per-person daily allowance of
  1 Credit (1,000,000 microunits) per app, like `MicoShare`.
- `video` is off unless `MYCELLIOS_HOSTED_WEB_VIDEO_ENABLED` is `true` and the demo-video recorder and
  Credit media are on (see phase 7).
- `room` and `assets` are off unless `MYCELLIOS_HOSTED_WEB_ROOM_ENABLED` /
  `MYCELLIOS_HOSTED_WEB_ASSETS_ENABLED` are `true`.

## Verification

- Contracts: capability names and rules schemas, digest stability for existing
  bundles.
- Bridge: frame identity, undeclared capability returns `null`, consent refusal,
  role checks per op, old `mycellios.storage` messages still answered.
- Sharing/`db`: `scripts/verify-hosted-webs-db.ts` extended with roles, rules and
  RLS denial on isolated PostgreSQL; migration applied as a Prisma migration.
- Desktop: window flags, single instance per app, navigation lock, argument
  parsing and shortcut create/remove on Windows; macOS reported as not run until
  checked there.
- Every PR that changes `src/agent` adds `src/agent/changelog.d/<branch>.md`.
  Run `npm run verify:structure`, focused tests and `npm run typecheck`.

### Assets pilot (phase 7)

Declare `assets` in the app bundle. On a published revision,
`await mycellios.use("assets")` returns the media API when the deployment
has enabled it and configured object storage. `put(file)` accepts a Blob or
ArrayBuffer from an editor and returns `{ id, url, expiresAt }`.
`open(id)` returns a fresh URL for an authorized viewer. Use the URL as an
image source. The host supplies the app and the revision on upload.

The pilot accepts still JPEG, PNG and WebP, strips metadata by re-encoding to
WebP and stores sealed bytes in ArtifactStore. PostgreSQL binds metadata to
the app and the exact revision, with forced RLS. Uploads use the existing file
size, count and byte quotas. A signed viewer address is checked on every read.
Publishing a different revision or withdrawing access ends reads. Removing
a revision or app queues the underlying object for cleanup.

The operator sets `MYCELLIOS_HOSTED_WEB_ASSETS_ENABLED=true` only after the
object backend and database migration have been qualified. Configure a dedicated
bucket with HOSTED_WEB_ASSET_OBJECT_STORAGE_BUCKET, endpoint, region, prefix
and credentials via the operator secret store. The dedicated bucket settings
apply only to hosted app media. For a provider that uses RLS with S3 session credentials, set HOSTED_WEB_ASSET_OBJECT_STORAGE_SESSION_TOKEN with a bucket-scoped token. Production reads a renewable token via HOSTED_WEB_ASSET_OBJECT_STORAGE_SESSION_TOKEN_FILE. The daily mycellios-hosted-assets-session timer probes a new seven-day token before replacing that file. Agent refreshes the token without restarting. During migration, the file takes precedence over the old static token. Existing deployments may reuse their configured
ArtifactStore when no dedicated bucket is set. Preview uploads,
unauthenticated viewers, audio and video remain outside this pilot.
