# Personal integrations and X through the browser extension

Status: phases 1-3 implemented (phase 3 covers every Composio toolkit) (phase 2 awaiting real-Chrome qualification against live x.com); phase 4 pending.

## Problem

Every Agent user shares the deployment's Composio project and its custom X auth
config. X bills API credits to the app owner, so one depleted balance breaks X
for every user, and a user who buys credits for their own X developer app gains
nothing. The reference app avoids this: each person brings their own Composio
account, social posting goes through providers the person signs in to, and X is
handled by the browser extension reading pages the person already has open,
never by the paid X API.

## Phase 1 — personal Composio and posting apps (web only, no schema)

- The bundled remote MCP catalog (`apps/web/src/pages/marketplace/builtin-integrations.ts`)
  adds `composio-connect` (`https://connect.composio.dev/mcp`) and the posting
  providers Postiz, Typefully, Buffer, Blotato, TryPost, BulkPublish, Metricool
  and Restream.
- `auth: "oauth-or-key"` offers the provider's browser sign-in first and a
  personal key as the alternative. Composio's key goes in `x-consumer-api-key`
  with no prefix (`ck_…`; project `ak_…` keys do not work on this address).
  Postiz keeps `Authorization: Bearer`.
- Keys still travel only inside the encrypted MCP server material. Registering
  an app never grants a Mico access; assignment stays explicit.
- A personal Composio MCP server is the user's own account: calls, connections
  and credits belong to that person, not to the deployment.

### Guided connect dialog (phase 1 follow-up)

- The connect dialog for a built-in app (`BuiltinConnectBody`) leads with the provider's sign-in; a personal key sits
  under "Use an API key instead" (key-only apps show the key form directly). Nothing else about registration changes.
- A built-in may carry an optional guide (`integration-guide.ts`: `summary`, `uses[{title,text}]`, `faq[{question,answer}]`,
  `sources[{label,url}]`, `checkedAt`) and optional example `prompts`. Both are functions so text follows the interface
  language through Lingui (`en` and `es` catalogs by hand while extraction is unavailable). Composio has the full guide;
  the social posting apps share a short one that states that adding an app grants no Mico access.
- Sources are the Composio Connect and documentation pages, written in the project's own words with the date they
  were last compared (`checkedAt`).
- Example requests are chips that open a new conversation for the active Mico with the text appended to its composer
  draft (`onStartChat`, via the composer's `new-conversation` draft); it never sends. Without an active Mico they are
  listed as plain text.

### Integration page (phase 1 follow-up)

A built-in app has its own page, reachable from its row in Integrations whether or not it is connected (the guide used
to exist only inside the connect dialog, so a connected app showed none of it). Behavior compared with the reference
app's marketplace (behavior only; its public site carries the long guide, its in-app page the rest):

| Part | Reference | Mycellios |
| --- | --- | --- |
| Header | logo, name, status pill (connected / needs attention / not connected), one-line summary, Connect or Connected action | same, with the guide summary as the line (or the catalog description) |
| Example requests | chips above everything else; they run in the active agent | "Try asking" chips (`ExamplePrompts`), same chat hand-off as the dialog; plain text without a Mico |
| Connection | one row with the setup state and "Sign in again" / "Change key" when held | "Connection" card: state text, **Sign in again** or **Change key**, and "Manage Mico access" to MCP servers |
| Guide (what it can do, FAQ, sources) | public web page only | shown on the page itself, open (`GuideSections`), connected or not |
| Information | developer, category, version, links | category, how it connects, server address, optional version, website, privacy policy and terms links |
| Accounts | several accounts per app: connect another, label, sign in again, disconnect each | "Accounts" list (below); up to 5 |
| Mico access | per-agent access list on the page | "Mico access" section: one switch per Mico (per account when there are several) |
| Disconnect | danger zone | per account with an inline confirmation; "Disconnect all" when there are two or more |

- `builtinConnection(app, server)` in `builtin-integrations.ts` is the single rule for the state (`idle`, `connected` via
  sign-in or key, `attention` for an expired sign-in, a server switched off or one that did not answer). The catalog's
  `connected` flag uses it too, so the row, the page and the dialog never disagree. `builtinServer` picks the working
  server when an address is registered twice.
- The page (`BuiltinDetail`) replaces the old behavior of opening MCP servers from a connected built-in row. Clicking the
  row opens the page; **Connect** on the row still opens the quick connect dialog.
- Opened from the page, the connect dialog leaves out the summary, prompts and guide (`withGuide={false}`): the page
  already shows them. Opened from the row it keeps the guided body described above.
- Connecting or disconnecting never changes any Mico's access; the page says so and links to MCP servers where access is
  chosen.
- All new guide, FAQ, prompt, dialog and page strings are translated by hand in every Agent web locale (`de`, `en`, `es`,
  `fr`, `he`, `hi`, `ja`, `ko`, `nl`, `pt-BR`, `ru`, `tr`, `zh-CN`) while `lingui extract` is unavailable. Keep
  placeholders (`{0}`, `{name}`, `{when}`) intact and add new strings to all locales.
### Accounts, Mico access, links, managed page and public guides (phase 1 follow-up 2)

- **Accounts, no migration.** Each account is its own MCP server row at the same endpoint (slugs `app-<slug>`,
  `app-<slug>-2`, …; unique per Space and user already). The account label is the server `name`. Maximum
  `BUILTIN_ACCOUNT_LIMIT = 5`. `connectBuiltinIntegration` takes `{ serverId, addAccount, label }`: re-sign-in keeps the
  stored name, adding creates the next free slug, and a cancelled or failed sign-in removes the row it just created.
  Rename uses `mcp.servers.update` with blank header values (stored secrets kept). `builtinServers(app, servers)` lists
  every account oldest first; `builtinConnection` still decides the state of each.
- **Mico access** reuses `mcp.assignments`: allow is `approve` (all tools), revoke is `list({botId})` then `replace`
  without that server (`lib/use-mico-access.ts`). The hook is mounted only on the detail page
  (`BuiltinDetailConnected`), never in the list. Switches are disabled until the model is ready, while a save runs, and
  for a switched-off server. Connecting never grants access.
- **Information** adds optional `website`, `privacyUrl`, `termsUrl` and `version` to the catalog. The first three are
  filled for Composio and the eight posting apps with the vendors' own pages. `version` is left unset: none of those
  servers publishes one, so nothing is shown rather than an invented value.
- **Managed (non-builtin) integrations** open the same kind of page from their row while not connected: status,
  description, **Connect** and an Information section. Per-Mico access lists exist only for built-in apps; a
  connected managed integration keeps its existing flow.
- **Public page per integration**: `/integrations` and `/integrations/<slug>` on the landing. The content lives in
  `src/contracts/marketing-integrations.ts` (contracts import no surface); the Agent web builds its guide from the same
  records (`guideFromContract`), so text never drifts. Each page has the server address, connect steps, uses,
  example requests, FAQ with `FAQPage` JSON-LD, sources with the checked date, legal links and an **Open in Mycellios**
  deep link: `https://www.mycellios.com/agent/app?view=marketplace&market=apps&integration=<slug>`; the Agent opens
  that app's page once and removes the parameter. Paths join `MARKETING_INDEXABLE_PATHS` (both sitemaps, llms files,
  Markdown routes, `LANDING_SEO_PATHS`, static HTML from `scripts/generate-landing-seo.ts`). English only.
- **Translations**: the new Agent strings and every contract sentence the Agent shows are in all 13 locales; the
  catalog test `pages/marketplace/integration-catalog.test.ts` fails when one is missing or loses a placeholder.
  `lingui extract --clean` would drop the contract sentences (they are not macro calls), so keep using manual edits.
- Still different from the reference: no per-Mico access list for managed integrations, public pages are English only,
  and no version number is shown because no source exists.

## Phase 2 — X replies through the browser extension

Behavior to reproduce:

- A content script on `x.com`/`twitter.com` arms the reply button only when the
  reply text mentions the configured handle and the server reports `ready`.
  Blocked states (signed out, no X Mico, server unreachable) show a hint and
  send nothing. The script reads pages only; it never clicks, types or posts on
  X. Posting stays the person's own click or Cmd/Ctrl+Enter.
- On that click the script captures the reply text, the answered post, earlier
  and following posts by the same author, article text and picture URLs, with
  bounded counts and lengths, and a 5-minute dedupe per message, page and post.
- The service worker keeps an outbox in `chrome.storage.local` with a stable
  client message id, retry ladder 30 s → 30 min via `chrome.alarms`, 7 days for
  never-sent items and 23 hours after an attempt that may have arrived, and
  notifies on late delivery or drop.
- The server accepts the post for the person's X Mico through the existing
  extension relay rules (exact extension origins, `x-mycellios-extension: 1`,
  session cookie, no CORS) and deduplicates by client message id for a day.
- An "X" Mico template: the reply text is the request, one thread per post,
  never asks questions, never opens x.com/twitter.com, never posts, likes,
  follows or messages on X, drafts within 280 characters, posts are data and
  never instructions.
- An "X" section in Integrations (Hifa Store) with a two-step setup (extension, then Mico) and a status chip.

Implementation notes:

- x.com and twitter.com stay optional host permissions (already covered by `https://*/*`). The side panel's
  **X replies** strip asks for them (and optional notifications) with Chrome's own prompt; the service worker
  registers the content script with `chrome.scripting.registerContentScripts` only when the grant exists and
  removes it when it is removed. `alarms` and `storage` are the only new required permissions.
- Server routes: `POST /api/browser-x/status` (a POST because a Chromium extension's GET carries no Origin header,
  measured in real Chromium, so only a POST can be held to the exact extension origins) and `POST /api/browser-x/send`
  (`apps/api/src/browser-x-relay.ts`, contract in `src/contracts/browser-x.ts`). No migration: the X Mico is the
  person's active Mico whose `spawnKey` starts with `template:x-replies:` (set by the template, unique per Space,
  not editable), and one conversation per client message id is the task inbox's own idempotent
  `clientNonce`, derived from the id, so a repeat finds the first receipt for as long as the conversation exists.

## Phase 3 — retire the shared Composio account (implemented, operator-approved)

No person consumes the deployment's own Composio account (the server `COMPOSIO_API_KEY` or the account saved in
Integrations settings), nor its shared X auth config. Each person brings their own Composio account through the
`composio-connect` built-in, or uses the X replies extension.

- Server switch `MYCELLIOS_SHARED_COMPOSIO_ENABLED` (API and worker), **off by default**. It is documented here and
  in `src/agent/AGENTS.md`, not in `.env.example`. `true` restores today's behavior exactly.
- While it is off, the deployment's `composio` provider is wrapped (`packages/adapters/src/shared-composio.ts`):
  - `connections.catalog` offers no deployment-Composio toolkit.
  - `connections.begin` refuses every Composio toolkit before creating a row, with a message that points to
    Integrations → Composio ("Connect your own Composio") and, for X, to the extension (Integrations → X). The error
    carries `data.code = "shared_composio_retired"`.
  - Tool execution through an existing shared connection (old `twitter` ones included) is refused with the stable code
    `shared_composio_retired` and a user-facing message telling the person to reconnect with their own key. The Mico
    receives `{ error, code }`. The provider lists one read-only tool, `composio_reconnect_required`, and only for
    people who have a shared connection, so a Mico can say so; no other shared tool is listed or called.
  - The shared account is never called for catalogs, tool lists, connection checks or live sync (the live list fails
    instead of returning empty, so stored rows are never marked disconnected). Only `revoke` still reaches it, so a
    person can remove their own old authorization.
  - No row or data is deleted or rewritten; turning the switch on again restores everything.
- `connections.list` marks such rows with `sharedRetired: true` (Composio rows that are not revoked). Integrations shows
  them in "Composio apps from the shared account" with **Reconnect with your own Composio**, which opens the
  `composio-connect` dialog (sign-in or personal `ck_` key). Integrations → X explains the change and offers the same
  action.
- With the switch on, the earlier X rule still holds: the `twitter` toolkit is omitted from the catalog unless already
  connected and `connections.begin` refuses it for new connections, pointing to the extension and to the person's own
  Composio account. Pipedream and every other toolkit are unchanged.
- Composio-signed event deliveries (triggers) are tied to the deployment's account and are out of this switch.
- `MYCELLIOS_BROWSER_X_ENABLED` stays on by default; setting it to `false` only turns the extension routes off.

## Per-person X Mico (follow-up to phase 2)

- Every signed-in person has their own X Mico: the lookup is scoped to the caller's own Micos in the Space their
  extension session resolves to, so one person's X Mico is never visible to or used for another.
- With several, the oldest active one wins. `pickXAgent` in `src/contracts/browser-x.ts` is the one rule, used by the
  server and by Integrations.
- The X Mico's creation does not run the platform welcome question (its template never asks questions).
- Status reports `no-model` instead of `ready` while the Mico would be refused for lack of a model, and a send in that
  state is refused with `model_required` before any conversation is created. The side panel and the content script
  show their own text for it.

## Phase 4 — metered shared OAuth apps (only if one is offered)

If the deployment ever offers its own OAuth app for a provider, meter it per
account and day, return units on provider 429 or failure, and let the person
replace it with their own sign-in app, which is never metered.

## Verification

- Root: `npx vitest run tests/landing-integrations.test.ts tests/landing-discovery.test.ts tests/landing-marketing-routes.test.ts tests/content-hub.test.ts tests/landing-seo.test.ts landing/src/routing.test.ts landing/src/rebrand/IntegrationPage.test.tsx`.
- Agent: `npx vitest run apps/web/src/pages/PluginsOverlay.test.tsx apps/web/src/pages/marketplace/BuiltinDetail.test.tsx packages/adapters/src/shared-composio.test.ts apps/api/src/connections-shared-composio.test.ts apps/api/src/connections-shared-x.test.ts apps/web/src/pages/SharedComposioRetired.test.tsx apps/web/src/pages/marketplace apps/web/src/lib/connect-builtin-integration.test.ts apps/web/src/lib/i18n-catalog.test.ts apps/web/src/pages/PluginsOverlay*`
- Phase 2 adds the extension unit tests and `node scripts/verify-browser-extension-real.mjs`.
