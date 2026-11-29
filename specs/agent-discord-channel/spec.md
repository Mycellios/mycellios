# Discord as a messaging channel

Goal: a person connects their own Discord bot to one Mico and talks to that Mico
from a direct message with the bot, the way Slack, Telegram and WhatsApp already
work. The reference app's Discord channel is a behavior reference only; nothing is
copied from it.

## Phase 1 (this change)

### Connecting

- Operator opt-in: `DISCORD_INSTALLS_ENABLED=true` on API and worker, plus an
  HTTPS `API_URL`. Without both, the Discord section says it is unavailable and no
  Discord route accepts a request.
- In Settings → Messaging the owner picks a Mico and enters the bot token and the
  application ID once. The server checks the token with `GET /applications/@me`,
  requires the returned ID to match, takes the application's public key
  (`verify_key`) from that same answer, and registers one `/ask` command
  (bot DMs only).
- The token and public key are sealed through the existing `SecretStore` in a
  `messaging_installations` row (provider `discord`, workspace = application ID).
  No migration: the table, its ciphertext column, the owner/bot fences and the
  credential cleanup job already exist for Slack workspace installs. The token is
  never returned to the client or logged; afterwards the UI only shows the
  application name, the Mico, the Interactions endpoint URL and an invite link.
- One application answers as exactly one Mico. Reconnecting with the same owner and
  Mico rotates the token; another owner or Mico is refused until disconnected.
  Disconnect deletes the row, its linked DM identities and the sealed secret.

### Receiving

- Inbound uses Discord's Interactions endpoint, one URL per installation:
  `/api/v1/messaging/webhook/discord/<installation id>`. The owner pastes it in the
  Discord developer portal.
- Before any parsing the body is read with the shared 256 KiB bound and the
  `X-Signature-Ed25519` signature over timestamp + raw body is verified with that
  installation's public key (Node `crypto`, no SDK). A timestamp more than five
  minutes off, an unknown installation, an oversized body, a missing header or a
  bad signature all get the same `401`.
- `PING` answers `PONG`. `/ask message:<text>` in a DM with the bot becomes an
  ordinary direct inbound message (handle = interaction id, so replays dedupe on the
  existing client nonce). The interaction is answered at once with a quote of the
  request, before the Mico works, so Discord never times out. Guild use is refused
  with the same neutral reply; the command is registered for bot DMs only.
- Linking uses the existing link codes: the person sends `/ask <code>`. A code is
  accepted only for the installation's own Mico (`installationBotOnly`), and an
  identity later moved to another Mico is ignored on that installation.

### Replying

- Replies go through the existing outbox to the DM channel the person last wrote
  from, with `POST /channels/{id}/messages` and the bot token.
- Each reply is prepared before enqueueing (`splitOutboundBody("discord", …)`):
  Markdown is kept where Discord renders it (bold, italics, code, `#`–`###`
  headings, lists, quotes, links); deeper headings become bold, tables become code
  blocks and images become links. Parts are at most 2,000 characters, split at
  paragraph/line/word boundaries, never inside a surrogate pair, and code fences are
  closed and reopened across parts.
- `allowed_mentions: { parse: [] }` on every send, so model text never pings
  `@everyone`, roles or users. 429 honours `retry_after`; unknown channel, missing
  access, cannot-DM and invalid-token errors are permanent.

### Privacy and limits

- A Discord DM is the owner's own conversation with their Mico, exactly like a
  Telegram or Slack DM: same `messaging` trigger, same tool policy (no personal
  memory tools in channel runs, no background reviews), same per-account limits,
  Credit admission and approval rules. Nothing Discord-specific widens a run.

## Trade-off: Interactions instead of the Gateway

Plain DMs and @mentions in servers need a persistent Gateway WebSocket per bot.
Holding one per installed bot in the API would duplicate events across API
replicas and add reconnect/resume state that no other channel has. Interactions are
signed HTTPS posts, verified like the other webhooks, with no long-lived socket. The
cost is that people write with `/ask` instead of a plain DM, and server channels are
not supported yet.

## Phase 2

### Built (local)

- Gateway: `DiscordInstalledGateways` (`discord/gateway-runtime.ts`) wraps the
  messaging surface in the API process only (`discordGateway: true`; the worker keeps
  sending through the Interactions surface's REST). One connection per installation
  with intents GUILDS, GUILD_MESSAGES and DIRECT_MESSAGES (no privileged
  MESSAGE_CONTENT, so only DMs and messages that mention or reply to the bot carry
  text). Started when a bot is connected (`MessagingInstallations.onChange`) and by a
  reconcile every minute over `sealedTargets()`, which also sees rotations and removals
  made by another API process; restarted when the sealed token changes, stopped on
  removal or when a message arrives for an inactive installation; a failed start
  retries with backoff (2 s to 5 min); a refused token (401, close 4004) waits for a
  new one. Heartbeat, zombie detection, resume and replay dedupe by message id come
  from the shared `discord-gateway.ts`. Several API replicas would each hold a
  connection, so run one API process with owner bots on (unchanged trade-off).
- Messages (`gateway-messages.ts`): plain DMs, and server messages that mention or
  reply to the bot, become `discord:<channel>` events scoped by
  `scopeMessage` exactly like `/ask` (`discord~<installation>:<channel>`,
  `<application>:<user>`, `installationBotOnly`). The bot's own posts, other bots,
  webhooks and system messages are dropped; CDN attachments stay links. Server
  channels go to the personal channel discovery and approval flow (invite, approve,
  leave), never TeamChat (`app.ts` sends installationBotOnly rooms to the personal
  inbound); the "message this line first" intro is skipped because nobody else can
  link to an owner's bot.
- Channel names: `GET /channels/{id}` (bounded cache of 256 for 30 minutes, failures
  retried after a minute) gives the approval prompt `#name`.
- Commands: `/link code`, `/new` and `/stop` register beside `/ask` (bot DMs only) and
  arrive through the same signed Interactions endpoint. They reach the inbound handler
  as `command` events with a private `reply`: `/link` redeems the code for the
  installation's own Mico, `/new` resets and `/stop` stops that Mico's main
  conversation (`messaging-thread-control.ts`, same as the New chat and Stop buttons),
  only for the person linked through this bot. The ephemeral answer is the handler's
  reply, or a short "working on it" when Discord's window closes first.
- Expo app: Settings → Messaging has the same section as the web
  (`components/discord-bot-settings.tsx`, `messaging.discord.*`): Mico, application ID,
  token in a secure field cleared before the request, the Interactions URL to copy, the
  invite link, Link DMs (for the bot's own Mico) and Disconnect. It stays hidden when
  the server has no such procedure. The Android host and PWAs use the web settings.
- Coexistence with the deployment's own bot (`DISCORD_BOT_TOKEN`,
  `specs/discord-messaging/spec.md`): both use provider `discord`. Owners' bots own
  `discord~<installation>:` threads and `<application>:<user>` addresses; the
  deployment bot keeps `discord:@me:<channel>` / `discord:<guild>:<channel>` threads
  and plain user ids. `InstalledMessagingSurface` hands unscoped threads and plain
  addresses to the deployment bot when it is mounted (Slack keeps refusing them), keeps
  its platform descriptor, and marks the owners-only descriptor `installedOnly` so it is
  not offered as a line to link to. Connecting the deployment's own token as an owner's
  bot is refused, and no second gateway is opened for it. Both split replies with
  `discordOutboundParts`.
- The `messaging.discord.connect` input now checks the application ID as 17–20 digits
  (`/^\d{17,20}$/`); phase 1's pattern was missing the backslash and refused real IDs.

### Not built

- Reading connected chats: a bounded read-only tool for the Mico's own routines and
  main chat (last N messages / X days of one connected channel), owner/Space scoped,
  results marked untrusted. Phase 1 stores no third-party channel content: DMs are
  already ordinary messages of the Mico's own conversation, readable through the
  existing history tools. Channel reading waits for phase 2's channel support and
  must not add new storage of other people's messages without its own review.
- Rich embeds for questions, approvals and long structured answers; files.

## Verification

- Focused tests: `discord-interactions.test.ts` (signature, timestamp, body bound,
  identical refusals, PING, `/ask` parsing, guild refusal, application mismatch),
  `discord-format.test.ts` (Markdown adaptation, 2,000-character splitting, fences,
  surrogate pairs), `discord-messaging.test.ts` (send body, mentions disabled,
  permanent/429 errors, credential connect checks, installation-addressed webhooks
  and bot-only link gating), plus the existing messaging tests that cover the
  shared paths.
- Typecheck of contracts, adapters, api, worker and web.

Phase 2: `discord-phase2.test.ts` against `DiscordEmulator` (gateway intents, scoped
DMs, mention-only server messages with channel names, bot/webhook/own-post filtering,
replay dedupe, restart on rotation, stop on removal, refused and deployment tokens,
`/stop` and `/link` through the signed endpoint with private replies, coexistence with
the deployment bot), `interactions.test.ts`, `messaging-inbound.test.ts` (commands and
no intro), `messaging-thread-control.test.ts` and the Expo `messaging-screen.test.tsx`.

NOT RUN: real Discord delivery (portal endpoint validation, a real bot DM, command
registration against Discord), installed Desktop/mobile UI, PostgreSQL suites.
