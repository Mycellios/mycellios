# Private Mico: everything stays on this PC

Status: non-physical scope built on a working copy (roadmap F4, track 4, layer L7), Credits
included. Design base:
`specs/home-runtime/spec.md` (local store, lanes, session pool and security sections). Parent
plan: `specs/roadmap/spec.md` sections 1b, 1c and 7.

## Goal

One switch per Mico: "Private: everything stays on this PC". A Private Mico's settings,
conversations, messages and notes live only in Mycellios Desktop's encrypted store on one PC.
Its turns run in Desktop's main process with the PC's own engines, so the Mycellios cloud never
receives any of its content.

## Fixed scope

- Engines: a CLI signed in on this PC (Codex, Claude Code, OpenCode), a model served by
  Desktop's bundled `llama-server`, or the person's own key for Anthropic, OpenAI, OpenRouter
  or an OpenAI-compatible endpoint (HTTPS, or plain HTTP only on loopback for Ollama and
  LM Studio). Keys are wrapped by the OS keychain (`safeStorage`) and never leave native main.
- Tools: the Mico's own folder on this PC (`list_files`, `read_file`, `write_file`,
  `edit_file`, `shell`) and its own notes (`remember`). Same built-in definitions as every
  Mico; only execution is local. Plus local stdio MCP servers the owner set up on this PC and
  enabled for that Mico. `shell` runs under the OS command sandbox when it is on.
- Attachments: files picked in Desktop's own dialog, copied into the Mico's folder.
- Credits only with explicit consent per Mico, confirmed in a native dialog (see Credits).
- Not offered: cloud connectors (Composio, Pipedream), remote MCP, web search or fetch,
  messaging channels, delegation to other Micos, Space sharing, push notifications and cloud
  routines.

## Architecture

### Encrypted local store (`apps/desktop/src/private-micos/store.ts`)

- One SQLite file per account scope (`<profile>/private-micos/<scope>.db`), opened with
  Node's built-in `node:sqlite` (`DatabaseSync`), WAL, foreign keys and `secure_delete`.
- The 32-byte key comes from `loadLocalDataKey` with its own record
  (`private-micos-key.json`), wrapped by `safeStorage` (DPAPI, Keychain, libsecret); the
  existing owner-only file fallback applies only where the OS has no real store.
- Every value with content is sealed row by row with AES-256-GCM: Mico name, instructions,
  engine, enabled MCP servers and Credits consent; conversation titles; messages (role, text,
  attachment references); note names and contents; local MCP servers (name, command,
  arguments, environment). The
  associated data binds each value to its table and row identity, so rows cannot be swapped.
  Only ids, sequence numbers and timestamps are readable without the key. Note paths and
  send idempotency keys are stored as HMAC digests.
- A probe row checks the key and the account scope on every open; a wrong key or another
  account's file is refused, never overwritten.
- Tables: `meta`, `micos` (revision for optimistic updates), `conversations` (`last_seq`),
  `messages` (primary key conversation + `seq`), `notes`, `secrets` (keychain-wrapped keys),
  `mcp_servers`.
- Deleted on sign-out (the web sign-out calls `privateMicos.signedOut`) and when another
  account opens Private Micos on this PC. Nothing in these modules logs, and errors never echo
  stored or submitted content.
- Decision: revoking local computer access (File menu or settings) keeps Private Mico data.
  It is local and independent of what the cloud may do on this PC. Revoking stops running
  Private turns and closes the store. Computer access names the account while it is on.
  Without it (revoked or never allowed), Desktop reads the account of the main window's own
  session (`/api/desktop-relay/identity`, identity only, every 10 minutes at most). Offline,
  the account checked last in this run keeps them open. A signed-out session opens nothing
  and deletes nothing; another account deletes them as before.

### Local lane and session pool (`lanes.ts`)

- One lane per conversation: messages wait in order and one turn runs at a time. Messages
  sent while a turn runs are answered together by the next turn (an "answered through" mark,
  not message order, decides which are pending, because they are stored before the answer).
- A bounded number of turns run at once (2); lanes holding a person's message go before
  automation (no automation exists yet; the priority is in place for it).
- One live session per conversation for 30 idle minutes: instructions, tool set and the
  message window (80 messages, 400k characters) stay in memory, so a warm turn reads only
  rows stored since its last read. A change to the Mico (revision), its notes or the account
  starts a new session.
- Essential notes join the instructions up to 8 KiB, like the cloud's essential memory.
- Turns run through the same `createDesktopAgentEngine` runtime This PC Micos use:
  `NativeAgentRuntime` for CLIs (their idle processes stay warm, L4), `DeviceModelRuntime`
  for the bundled local model (light mode), and Pi directly with the person's key.
- Stop aborts the running turn, keeps its partial answer marked incomplete and drops what
  waits in that conversation only.
- If `OTEL_EXPORTER_OTLP_ENDPOINT` is set in the Desktop process, Private turns refuse to run:
  that exporter would record tool arguments and results.
- The engine is resolved before the session is built, so a refused engine (Credits without
  consent) starts no command or MCP server. A change of the sandbox choice or of the Mico's
  servers starts a new session (`toolsKey`).

### Attachments

- The paperclip in the Private chat opens Desktop's own file dialog (`attach`). The same types
  and size as the normal chat apply: the chat's MIME list by extension
  (`PRIVATE_ATTACHMENT_EXTENSIONS`), at most 10 MiB per file and 20 per message. Every file is
  checked before any is copied; a refusal copies nothing.
- Files are copied into `attachments/` in the Mico's folder without replacing an existing file
  (`name (2).ext`). The message stores only references (path, name, type, size). `send`
  checks each one again (inside that folder, a plain file, in bounds). The model reads
  "Attached files, saved in your folder: …" and opens them with the local tools. No byte
  crosses the bridge and nothing is uploaded. Moves and backups carry no folder files.

### Local MCP servers

- The owner adds a stdio server (name, command, arguments, environment) in a Private Mico's
  settings. Desktop shows the command in its own dialog first; the page cannot add one alone.
  Servers live in the encrypted store of this PC, never in the cloud, and are enabled for each
  Mico one by one (`mcpServerIds`, at most 16). Removing one disables it everywhere.
- The page sees the command and arguments with launch credentials replaced by `[hidden]`
  (`mcpLaunchSecrets` rules) and only the names of environment variables.
- A session starts the enabled servers with the cloud's stdio client (`McpSession`), the exact
  configured command as its only allowed command and the Mico's folder as working folder.
  Tools are named `mcp__<server>__<tool>` (at most 128). Results and errors are redacted with
  the launch credentials (sensitive arguments, sensitive variables, every value of 8+
  characters). A server that does not start is left out; the chat shows its name only.
- The servers are not inside the OS sandbox yet: it wraps one command at a time, and these
  stay up for the session. They run with the owner's permissions, as the dialog says.

### Command sandbox

- `shell` goes through `DesktopSandboxProvider` with the owner's command sandbox choice (the
  `MYCELLIOS_COMMAND_SANDBOX` flag and the per-PC setting, as for This PC Micos). When on,
  writes are limited to the Mico's folder (no other granted roots) and the owner's network
  choice applies. On Windows it runs in PowerShell (Git Bash cannot start sandboxed).

### Credits

- Engine `credits` exists only with consent per Mico: `setCredits` shows Desktop's dialog. It
  says each model call then goes through the Mycellios cloud and is paid with Credits. The
  conversation's messages, notes and tool results leave the PC for those calls. The cloud keeps
  only the usual usage records. The consent is sealed in the Mico row (`creditsAllowedAt`),
  survives edits, is not part of backups and can be withdrawn without a dialog.
- The engine is `{ kind: "credits", modelId }`. Its picker lists the account's Credits models
  (`creditModels`) only for a Mico that allowed Credits; Desktop asks the server nothing for
  any other Mico. The conversation, tools and transcript stay local: only each model call goes
  to the cloud.
- Server (`apps/api/src/desktop-private-model.ts`), `POST /api/desktop-relay/private-model`,
  registered before the relay's `:action` route. It applies the same checks as the relay: the
  native header, no `Origin`, the owner session and Space of the main window, the relay switch.
  - `{ op: "models" }` answers `privateModel: 1`. When the deployment's hosted Credits are on
    and the organization is in Credits mode, it lists the priced catalog models of the Credits
    provider (public descriptor fields only). Otherwise it gives a reason (`credits_off`,
    `credits_required`).
  - `{ op: "call", callId, model, maxTokens?, context }` makes one model call on the hosted
    Credits path of a cloud turn: `hostedModelCreditObserver` holds before the call and settles
    after it, with the deployment's provider and key. `desktopModelAccess` runs in `"private"`
    mode: a full-window hold and no retries.
  - The answer streams as NDJSON `desktopModelCatalog` batches, with `{ failed: true }` on a
    broken stream. No conversation, thread, message or run row is written. The Credit entry is
    the account's alone (no run id), and no content is logged.
  - Bounds: 8 MiB body, 2,000 messages, 160 tools and 32k output tokens (lower when the model
    caps it). 30 calls a minute and 2 at once per account (429 after that). Calls stop while
    `OTEL_CAPTURE_CONTENT=true` would record content (503).
  - A repeated `callId` (namespaced per account) answers 409 and is never run again.
- Desktop (`private-micos/credits.ts`) posts with the main window's session. A 404 (older
  server, relay off) keeps the refusal "Mycellios Credits are not available for Private Micos
  yet."; an unfunded account or an unknown model is refused before the turn starts.
  - Each `open` gets a fresh call id, and Stop aborts the request.
  - After a call whose outcome is unknown (network failure, broken stream, stop mid-answer), the
    turn makes no further Credit call, even if the engine retries.
  - The listing is cached for 2 minutes.

### Bridge and UI

- `preload.cjs` publishes `privateMicos` on the main window bridge only (not the floating
  chat or development preloads). `private-micos/ipc.ts` answers only the owned main frame on
  the configured origin (`isCloudComputerRequest` or the managed local instance), validates
  every input with the shared schemas in `packages/contracts/src/private-micos.ts` and never
  echoes rejected values. Events go only to the main window.
- Web: `PrivateMicoSwitch` in the Mico's Computer settings, `PrivateMicosOverlay`
  (`?private`, opened from the workspace rail's More menu or a roster entry) and
  `PrivateMicoChat`. The chat mounts no RPC client, realtime stream or upload path; remote
  images and favicon lookups are off. Private ids never enter the URL.
- Roster: `PrivateMicosRoster` lists Private Micos below the cloud Micos in the sidebar, marked
  with a lock and "Private on this PC". It reads only the bridge, and a click opens the
  Private chat with the id held in memory.

### Cloud boundary

- Private ids have fixed prefixes (`pmico_`, `pconv_`, `pmsg_`, `pmcp_` + 32 hex). Every web RPC
  passes `assertNoPrivateMicoReference` before it is sent: a request naming a Private Mico,
  conversation or message anywhere in its input is refused before any network call.
- The cloud stores nothing for a Private Mico: no placeholder row exists.

### Moves and backups

- Cloud → Private (the switch): after the person confirms in the dialog that states the
  trade-offs, the web reads `export.bot`, Desktop stores profile, notes and main conversation,
  the web reads the private copy back and only then removes the cloud Mico
  (`bots.remove`, memories included). Routines and files are not moved. If the removal fails
  the dialog says so; it never claims the cloud copy is gone.
- Private → Cloud: Desktop shows its own native confirmation before it hands over any content
  (`prepareCloudMove`); the web creates the cloud Mico, uploads notes and each conversation
  as Markdown notes (the cloud has no history import), and only then Desktop deletes the
  private copy (`finishCloudMove`, valid 30 minutes after that confirmation).
- Encrypted backup: one file per Mico (`.mycellios-private`), AES-256-GCM with a key from the
  person's passphrase (scrypt N=2^15, r=8, p=1), header fields authenticated. It opens on any
  PC; restoring creates a new Mico. Keys and folder files are never included.

## Verification

Done with fixtures (offline):

- Store: sequences, idempotent sends, revisions, notes, deletion cascade, no plaintext in the
  database files, wrong key and other-account refusal, other-account cleanup, export
  round trip and wrong passphrase; sealed MCP servers, attachment references and Credits
  consent that survives edits (`private-micos/store.test.ts`).
- Lane: local runtime and private tools only, warm reads of new rows only, batching during a
  turn, people first and bounded concurrency, Stop with partial answer, session renewal on
  note changes, tool setup changes and idle expiry, attached files named in the prompt,
  failures that keep the message (`lanes.test.ts`).
- Bridge: main-frame guard on every channel, signed-out state, input validation without echo,
  native and own-key engines, keychain requirement, telemetry pause, account switch and
  sign-out wipe, confirmed cloud move, cloud import and encrypted backup; attachments (types,
  size, no overwrite, checked again on send), Credits consent in the native dialog, Credits
  models listed and called only for a consenting Mico, MCP servers confirmed natively with
  hidden credentials and per-Mico enablement, the sandbox choice handed to the tools, data
  kept after revoked access for the same signed-in account (`ipc.test.ts`, `preload.test.ts`).
- Credits on Desktop: older-server refusal, unfunded and unknown-model refusals, a fresh call
  id per call, streamed batches, no second call after an uncertain one, Stop aborts
  (`private-micos/credits.test.ts`).
- Credits on the server: listing and capability, one held and settled call with no run id,
  output caps, repeated call id refused without a model call, unfunded/off/unknown model/
  captured content/malformed input refused before any call, native caller and session
  required, per-account rate limit, failure line without retry, absent service answers 404,
  priced public catalog, and the Desktop client end to end through the route
  (`apps/api/src/desktop-private-model.test.ts`).
- Tools: only the six local tools, containment in the Mico folder, commands and notes; `shell`
  through the command sandbox with only the Mico's folder writable; MCP tools routed and
  redacted, a failed server left out (`packages/adapters/src/private-mico-tools.test.ts`).
- Web: RPC boundary refuses private ids (including `pmcp_`) before `fetch`, move ordering in
  both directions, conversation notes within the 64 KB note limit, the switch and its
  trade-offs, the chat on the bridge with no network and with attachments, the roster entry
  (`lib/private-micos.test.ts`, `PrivateMicoSwitch.test.tsx`, `PrivateMicoChat.test.tsx`,
  `PrivateMicosRoster.test.tsx`, `i18n-catalog.test.ts`).

Pending (physical, or waiting for the cloud):

- `node:sqlite` inside the packaged Electron 45 main process on Windows, macOS and Linux
  (the module is loaded dynamically; without it the feature reports "unsupported").
- `safeStorage` with real OS stores, including macOS keychain prompts after unsigned updates.
- Real turns: Codex and Claude Code on the PC's own sign-in, the bundled local model offline,
  and an own key; first-token timing against the L7 target (~1–3 s warm).
- Traffic check: no request to Mycellios servers during a Private turn (roadmap F4 gate).
  The only exceptions are the identity read when computer access is off, outside turns, and
  the model calls of a Mico that allowed Credits.
- Real local MCP servers (npx and native ones) on Windows and macOS; the command sandbox with
  a Private `shell` on each platform (track 3 qualification).
- A real Credit turn against a deployment with hosted Credits, and the settlement and balance
  of its Credit entry on isolated PostgreSQL (the route was tested with fakes for the
  observer and the model stream).
- Private Micos from the phone (F5 direct channel); attachments there stay refused.
