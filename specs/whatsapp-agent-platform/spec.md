# WhatsApp Agent Platform as a messaging channel

Goal: a person connects their own agent from WhatsApp's Agent Platform to one Mico and
talks to that Mico in the agent's WhatsApp chat, the way Telegram, Slack and Discord
already work. This is separate from the linked-device WhatsApp channel
(`specs/whatsapp-linked-device`) and from the Meta Cloud API line (`whatsapp`). The
service's behavior was described to us second-hand and has not been exercised against
the live service; the adapter is defensive and the emulator below stands in for it in
tests. No third-party source is copied.

## Service facts the adapter relies on

Base `https://api.whatsapp.com`, `authorization: Bearer <agent key>`.

- `GET /agent/v1/updates?limit&timeout&offset`: long poll. 200 carries
  `entry[].changes[].value.{contacts,messages}` and `next_offset`; 204 means nothing
  arrived. Without `offset` the service starts at the newest message. Sending back
  `next_offset` returns entries from that value on. The client waits `timeout + 15 s`.
- `POST /agent/v1/messages` (text, or image/video/audio/document by media id, optional
  `context.message_id`), `POST /agent/v1/statuses` (read mark plus typing indicator),
  `POST /agent/v1/media` (multipart upload), `GET /agent/v1/media/{id}` then a download
  from the returned URL with the key.
- Errors use `{error:{message,type,code,fbtrace_id}}`. A bad key is 401, code 190, or
  400/100 on `updates` only. 409 or code 1752041 means a newer poll replaced this one.
  429 is a rate limit. 403/131005 is a recipient that is not the owner.
- Limits: text 4,096, caption 1,024, images (jpeg/png) 5 MB, other files 16 MB, page 100,
  poll wait 25 s, per key 12 sends and 15 polls a minute, five agents per WhatsApp
  account. Only the agent's creator can write to it, in one direct conversation.
  Messages are not end-to-end encrypted. No history, edits, deletes or groups.

## Connecting

- Operator opt-in: `WHATSAPP_AGENT_INSTALLS_ENABLED=true` on API and worker. Without it
  the section reports unavailable and no route accepts a request. No public URL is needed,
  because the API polls WhatsApp.
- In Settings → Messaging the owner picks a Mico and pastes the agent's API key
  (trimmed, printable ASCII, 16 to 2,048 characters). The server derives the installation
  id from the key (`wa-` plus 24 hex characters of its SHA-256), asks WhatsApp once
  (`updates`, no offset, no wait) and seals `{"v":1,"apiKey":…}` through the existing
  `SecretStore` in `messaging_installations` (provider `whatsapp-agent`). The key is never
  returned, logged or placed in an error. Errors shown to the owner are only the ones they can
  fix: key not accepted, another app is already reading the agent, rate limited, try again.
- The probe's `next_offset` is stored in the installation's `pollCursor`, so what was
  written before connecting is never answered. A probe that finds the queue empty stores the
  marker `head` instead: "probed, nothing yet". An agent at `head` polls with no offset and
  the long wait, so the owner's first message is delivered (not skipped as a second probe
  would) and the cursor then moves from `head` to that page's `next_offset`. A missing or
  unusable cursor (not `head` and not a non-negative safe integer) is probed again and never
  treated as a refused key.
- One agent answers as exactly one Mico, and one Mico has at most one WhatsApp agent. A Mico
  already linked to another chat app is refused, an account holds at most five agents across
  its Spaces, and the same key cannot belong to two Micos. "Connect again" sends `replaceId`
  (an agent of the same Mico): the store removes the old agent, with its identity, before
  anyone is told about the new one, and rolls the new row back if that fails. Both limits
  are checked again once the new row exists (earlier rows win a race), pending link codes
  for the Mico are deleted, and redeeming a code, `discord.connect` and `installations.start`
  all refuse a Mico that has an agent. A store only ever removes installations of its own
  provider.

## Receiving

- Only the API process polls (`WhatsAppAgentPollers`, modeled on `DiscordInstalledGateways`):
  one loop per installation, started on connect, by a reconcile every minute and when the
  sealed key changes, stopped on removal. The worker only sends.
- Each loop waits at least 4 s between polls, uses no wait on its first poll from a saved
  offset and 25 s after, delivers the page in order, then moves `pollCursor` forward by
  compare-and-swap on the value it read (never backward). The cursor is read again after any
  wait (409, 429, errors, a lost swap), so another process's progress is honored. If the sink
  fails the cursor stays and the page is retried (the downstream client nonce dedupes); after
  five failures on one page it is skipped and logged. No registered consumer, or an agent
  removed mid-page, is not a failure: nothing is counted or advanced.
- Single API process: like the Discord gateways, polling assumes one API process per
  deployment. The compare-and-swap keeps a second process from moving the cursor back, but
  two processes would both deliver a page (the downstream nonce dedupes it) and split the
  service's 409 "replaced" answers, so run one.
- A key WhatsApp refuses stops the loop and shows "refused" until the key changes; saving or
  disconnecting through the API retries. 409 and 429 wait a minute (or the service's hint),
  other failures back off from 2 s to 60 s. Logs carry the installation id and a status only.
- Inbound: text and captions, images, audio (voice notes named `voice-message.<ext>`), video,
  documents and stickers, as attachments fetched on demand with a 16 MB cap. Reactions,
  messages older than a day, unsupported kinds and malformed entries are dropped.
- Thread `whatsapp-agent~<installation>:<sender>`, address `<workspace>:<sender>`, nonce
  `messaging:whatsapp-agent:<workspace>:<wamid>`.

## Owner-only linking

Only the creator can write to an agent, so the first sender is the owner. The inbound handler
links that sender to the installation's own user, Space and Mico (`installationOwnerOnly`,
`linkMessagingInstallationOwner`) without a code, and the first message is answered. Ids come
from the installation row, never from the event. A second sender, a Mico that is archived, an
owner who left the Space or a Mico already linked elsewhere is dropped with a log line and no
reply. Removing the installation removes the identity.

## Replying

- Replies use the existing outbox. `splitOutboundBody("whatsapp-agent", …)` rewrites Markdown
  (`*bold*`, `_italic_`, `~strike~`, headings as bold, links as `text (url)`, tables as code
  blocks) and splits at 4,096 units without cutting a surrogate pair or a code block.
- Files go out by MIME: jpeg/png as image (5 MB), mp4/3gp as video, audio as audio, anything
  else as a document (16 MB). The text is the caption up to 1,024 characters and otherwise a
  second message.
- Acknowledging an inbound message marks it read and shows the typing indicator.
- 400, 401, 403 and 404 are permanent; 429 retries after a minute or the service's hint; other
  failures retry.

## Data

One additive, nullable column: `messaging_installations."pollCursor" TEXT`. It is the only
schema change; the previous release ignores it. Apply it before the release that polls.

## Verification

`npx vitest run packages/adapters/src/whatsapp-agent` and the API, db and adapter tests for
the inbound link, connection rules, routes and cursor store, all against `WhatsAppAgentEmulator`
(a fetch-level fake of the endpoints above). Nothing calls the real service, so behavior
against it is unverified until a real agent is connected in a staging deployment.

## Not in this change

The mobile screens (a later slice), groups, history, edits and a deployment-wide agent. The
web Settings section (Settings → Messaging: connect, connect again, disconnect, state and the
first-message hint) is part of this change.
