# Discord as a messaging platform

Status: implemented (local, the deployment's own bot from `DISCORD_BOT_TOKEN`).
People's own bots: `specs/agent-discord-channel/spec.md`. Roadmap track 5 item 3
(`specs/roadmap/spec.md`).

## Existing behavior

Messaging platforms mount from the operator's environment in
`packages/adapters/src/messaging-platforms.ts` as Chat SDK adapters behind
`ChatSdkMessagingSurface`: iMessage (Sendblue), Slack, WhatsApp, Telegram and
Feishu/Lark. A person links a platform address to a Mico with a link code sent in
a DM; group messages go through channel discovery and member approval
(`apps/api/src/messaging-inbound.ts`). Telegram is the precedent for an inbound
connection that only the API process may hold (`pollInboundMessages`).

## Decision

`DISCORD_BOT_TOKEN` mounts provider `discord`
(`packages/adapters/src/discord/`), with no new npm dependency: REST over `fetch`
(API v10) and the gateway over Node's `WebSocket`.

- Install: the operator creates a bot in the Discord developer portal, puts its
  token in `DISCORD_BOT_TOKEN` (env or the deployment's secret store feeding it) and
  invites it with View Channels, Send Messages, Send Messages in Threads and Attach
  Files. The token is sent only in the `Authorization` header and is never logged;
  API errors carry status and Discord code only. No privileged intent is needed.
- Inbound: the gateway (intents GUILDS, GUILD_MESSAGES, DIRECT_MESSAGES) opens only
  in the API process (`pollInboundMessages`); the worker only sends. Without
  MESSAGE_CONTENT, Discord delivers text only for DMs and messages that mention the
  bot, which is exactly the routed set: DMs, @-mentions and replies to the bot. Other
  server messages are dropped. The client heartbeats, treats a missing ACK as a
  zombie connection, resumes after a cut, identifies again after an invalid session,
  backs off up to 60 s and stops on a fatal close (bad token, disallowed intents).
- Thread ids: `discord:@me:<channel>` for DMs and `discord:<guild>:<channel>` for
  server channels and threads, so `isDM` needs no state and replies go to the same
  channel or thread. A server channel is a group: the existing channel discovery and
  member approval decide which linked Micos see it (`groups: true`). `workspaceId`
  is not set, so Discord rooms never enter the Slack TeamChat path.
- Sender filtering and dedupe: the bot's own posts, other bots, webhooks and system
  message types never reach a Mico (no bot loops). Events Discord replays after a
  resume are dropped by message id (last 512) before the Chat SDK's own dedupe and
  the per-message client nonce downstream.
- Outbound: Markdown as Discord renders it, split at 2000 characters by the shared
  `discordOutboundParts` (`discord/format.ts`, code blocks closed and reopened; the
  same split owners' bots use), `allowed_mentions.parse: []`
  so a reply never pings @everyone, a role or a person. Files go as multipart
  uploads up to 10 MiB. Typing is the receipt. 401, 403, 404, 413 and codes 50001,
  50007 (DMs closed), 50013, 50035, 10003/10008/10013 are permanent; 429 retries
  after `retry_after`.
- Inbound files: attachments on `cdn.discordapp.com` or `media.discordapp.net` up
  to 25 MiB are offered as attachments the Mico stores; others stay links.
- Channel names: before a server message reaches the surface the adapter reads
  `GET /channels/{id}` (5 s timeout) and the approval prompt shows `#name`; 256
  channels are cached for 30 minutes and a failed lookup is retried after a minute.

## Beside people's own bots

People's own bots (`DISCORD_INSTALLS_ENABLED`, `specs/agent-discord-channel/spec.md`)
are a separate design: a per-installation signed Interactions endpoint and their own
gateway runtime, configured in Messaging settings. Both can run at once and share the
provider id `discord`, but never a thread, address or connection:

- This bot: `discord:@me:<channel>` / `discord:<guild>:<channel>` threads, plain
  Discord user ids as addresses, link codes sent to it in a DM.
- Owners' bots: `discord~<installation>:<channel>` threads, `<application>:<user>`
  addresses, `/ask` and `/link` in their DMs.
- The installed surface passes unscoped threads and plain addresses to this bot and
  keeps its platform descriptor (typing receipt, files); the owners-only descriptor is
  `installedOnly` and not offered as a line. This bot's token cannot be connected as an
  owner's bot, and no second gateway opens for it. Outbox parts come from one splitter.

Rejected: an interactions-only (webhook) bot, which receives slash commands but not
DMs or mentions; the `@chat-adapter/discord` package, which would add an unpinned
dependency for a small REST and gateway surface.

## Verification

`packages/adapters/src/discord-messaging.test.ts` against `DiscordEmulator`
(`discord-emulator.ts`): mounting, gateway only with the inbound sink, intents,
DMs, mentions only from servers, sender filtering, replay dedupe, CDN files,
same-channel replies without pings, splitting, uploads, DM opening, error
classification, token-free errors, resume, zombie reconnect, fatal close,
invalid session, the shared outbox split and channel names. Coexistence with owners'
bots: `discord/discord-phase2.test.ts`. No test reaches Discord.

## Remaining

- Real bot acceptance on a Discord server and in DMs (link code, mention reply,
  thread reply, file both ways) is reported separately.
- Owner-installed bots and their commands are built under
  `specs/agent-discord-channel/spec.md`.
