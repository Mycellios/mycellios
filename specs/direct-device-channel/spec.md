# Direct device channel: phone and web to the owner's PC

Status: phase D1 built (local), not deployed, off by default. Roadmap track 5 item 1
(`specs/roadmap/spec.md`, sections 1b, 1c and 8); phase 5 of `specs/local-first-turns/spec.md`.

## Goal

Use a Private Mico (and later selected This PC features) from a phone or a browser while the PC
is on, without the content passing through the Mycellios cloud. The cloud signs a short ticket
and relays the WebRTC offer, answer and ICE candidates; every byte of the session travels on an
end-to-end encrypted data channel between the two devices.

The reference app (behavior reference only; its code is PolyForm Noncommercial and nothing is
copied) shows the shape: a signed ticket from the account service, signaling only through the
cloud, ICE direct first then a TURN relay, end-to-end authentication with device keys, and
`rpc`, `events` and `files` channels with numbered, permission-filtered events and resync.

## Non-goals

- No cloud fallback for private content. When the PC is unreachable the client says
  "PC not reachable"; it never sends the request through the API, the Desktop relay or a
  server computer.
- No change to ordinary Cloud and This PC Micos: they keep the API and the Desktop relay.
- No new access to the PC: the channel reaches only the scoped local API below, never a shell,
  arbitrary files or the host bearer.
- No public TURN or STUN defaults: the operator configures ICE servers.

## Pieces

| Piece | Where | Role |
|---|---|---|
| Wire contract | `src/contracts/direct-device-channel.ts` | limits, ticket claims, signaling bodies, frame parsers, chunk codec, transcript; pure, no imports |
| Session runtime | `src/agent/packages/contracts/src/direct-channel/` | Ed25519 through WebCrypto, handshake, rpc, events, files, Private Mico methods; isomorphic (Node and browsers) |
| Tickets and signaling | `src/agent/apps/api/src/direct-channel*.ts` | signs tickets, relays SDP/ICE between an authenticated client and its account's online PC; in memory |
| PC host | `src/agent/apps/desktop/src/direct-channel-*.ts`, `direct-peer-window.ts`, `direct-peer.{html,js}`, `direct-peer-preload.cjs` | registers the PC key, answers offers in a hidden WebRTC window, runs the sessions |
| Web connector | `src/agent/apps/web/src/lib/direct-channel.ts` | opens the channel when available; otherwise "unreachable" |

### WebRTC on the PC

Desktop uses Electron's own Chromium WebRTC in a hidden, sandboxed window (`direct-peer.html`)
instead of a Node WebRTC dependency, so no new package is added. The window has its own
in-memory session with every permission refused, no navigation and no popups; it only moves
opaque bytes between the peer connection and Desktop main over a two-method preload. Desktop
main checks each event (known peer, one of the four labels, bounded size) and owns the session,
the keys and the authentication. The window is created on the first offer and closed after five
idle minutes.

## Tickets

The API signs claims with an Ed25519 key (`MYCELLIOS_DIRECT_CHANNEL_SIGNING_KEY`, PKCS#8 in PEM
or base64, from the vault; `kid` is a hash of its public key):

`{ v: 1, kid, jti, sub (account), spc (Space), dev (client device id), pc, pck (PC key), ck
(client key), role, iat, exp }`, encoded `base64url(JSON).base64url(signature)`.

- Lifetime 120 s (`DIRECT_TICKET_TTL_MS`), 30 s tolerated clock skew. One ticket opens one
  session; the PC keeps used `jti`s until they expire and refuses a replay.
- Only the signed-in owner of the account gets a ticket (`requestSession`: owner role in the
  selected Space), and only for one of that account's online PCs. `role` is `owner` (read and
  write) or `viewer` (read only); a client may ask for the narrower role.
- The PC learns the ticket keys from its own authenticated registration and refreshes them every
  five minutes, so a key rotation reaches PCs within that time.

## Signaling (API)

Browser routes (session cookie, same-site check, `x-mycellios-direct: 1` so no form can send
them; no CORS grant beyond the existing trusted origins):

- `GET /api/direct-channel/config`: `{ enabled, version, pcs: [{ pcId, caps }] }`, 404 when off.
- `POST /api/direct-channel/ticket` `{ clientKey, deviceId, pcId?, role?, reauth? }`: a ticket,
  the PC id and key, and ICE servers. Without `pcId` it picks the only online PC
  (`pc_ambiguous` with several, `pc_unreachable` with none). `reauth` opens no signaling session.
- `POST /api/direct-channel/signal` `{ ticket, kind: offer|candidate|bye, payload? }`.
- `POST /api/direct-channel/poll` `{ ticket, wait? }`: the PC's answer, candidates and bye.

PC routes (native Desktop session, `x-mycellios-desktop: 1`, no `Origin`, as for the relay):
`POST /api/direct-channel/pc/register|poll|signal|leave`.

Bounds and isolation: SDP and candidates are opaque strings of at most 16 KiB; 64 signals per
direction per session; 4 open signaling sessions per account, 8 PCs per account, 2,000 sessions
per instance; a PC lease of 90 s renewed by its held poll; a session ends at `bye` or its
ticket's expiry plus 60 s. A client's signals reach only its ticket's PC; a PC's signals reach
only sessions addressed to that PC of the same account and the same sign-in. Nothing is stored
and logs carry codes only, never SDP, candidates (they hold addresses) or tickets. Like the
Desktop relay, the hub lives in one API instance.

ICE: `MYCELLIOS_DIRECT_CHANNEL_STUN_URLS` and `MYCELLIOS_DIRECT_CHANNEL_TURN_URLS`
(comma-separated) with `MYCELLIOS_DIRECT_CHANNEL_TURN_SECRET`, from which the API derives
time-limited TURN REST credentials (coturn `use-auth-secret`: `expiry:accountHash` and
HMAC-SHA1, 10 minutes). The secret never leaves the API. Both peers use
`iceTransportPolicy: "all"`, so ICE prefers host and server-reflexive pairs and falls back to the
TURN relay; TURN sees only DTLS-encrypted packets.

The feature is on only with `MYCELLIOS_DIRECT_CHANNEL=true` and a valid signing key on the API,
and `MYCELLIOS_DIRECT_CHANNEL=1` on Desktop while it is qualified (see Phases).

## Handshake (end to end, on the `control` channel)

1. The PC sends `hello { v, nonce, caps }` as soon as the channel opens.
2. The client sends `auth { v, ticket, nonce, caps, sig }`, where `sig` is its device key's
   signature over the transcript (`mycellios-direct-v1`, kind, `jti`, both nonces and both DTLS
   certificate fingerprints taken from the SDP).
3. The PC checks the ticket signature and times, that `pc` and `pck` are its own and `sub` is its
   signed-in account, the client signature with `ck`, then the replay cache. It answers
   `welcome { caps, permissions, sig }` with its own signature over the same transcript, or
   `refuse { code }` and closes.
4. The client checks the PC signature with `pck` from the ticket and the key it pinned for that
   PC before (first use pins it; a changed key is `pc_key_changed` until the person re-pairs).

Binding both DTLS fingerprints means a signaling path that substituted its own SDP and
terminated DTLS itself cannot complete the handshake, even with a valid ticket.

Device keys: the PC key is Ed25519, sealed by the OS secret store (`safeStorage`) in
`direct-channel-key.json`; without a usable store it lives in memory for that launch only. The
browser key is a non-extractable WebCrypto key kept in IndexedDB (in memory when storage is
blocked). Browsers without Ed25519 in WebCrypto or without WebRTC get `disabled: unsupported`.

Session upkeep: `ping`/`pong` every 15 s, closed after 45 s of silence; the client presents a
fresh ticket (`reauth`, same client key, device and role) every 12 minutes and the PC closes a
session not reauthenticated within 15 minutes (`auth_expired`). The PC re-registers every five
minutes and stops serving when the owner's remembered computer consent is gone.

## Channels

All four are created by the client, ordered and reliable; the PC refuses any other label or an
unreliable channel. Text frames are JSON of at most 64 KiB.

- **rpc**: `call { id, m, p }` → `ok { id, r }` | `err { id, code, message? }`; `cancel { id }`
  aborts the method. Only registered methods, each with a permission; 8 calls at once. A call
  that loses its channel stays uncertain and is never replayed.
- **events**: the PC numbers each event the session may read (`ev { seq, topic, data }`);
  events it may not read are dropped before numbering, so a gap always means loss. Above 1 MiB
  queued the PC stops sending live events and keeps the last 256 (at most 4 MiB). The client
  notices a gap on the next event or the `head` announced with each keepalive, sends
  `resync { after }`, accepts only replayed events until `synced`, and on `reset` (range no
  longer kept) reloads its state through rpc.
- **files**: `offer { x, name, size, sha256, mime?, ref? }` → `accept` | `reject`; binary chunks
  (`0x01`, u32 transfer, u32 index, ≤ 16 KiB) with at most 8 unacknowledged and cumulative
  `ack`; then `end` and `done { fileId? }` | `fail`. 25 MiB per file, 2 transfers per direction,
  30 s idle timeout, size and SHA-256 checked before the receiver keeps anything. Clients number
  transfers odd and the PC even. The client accepts only downloads it asked for (`files.get`);
  uploads need the `files.write` permission and a store on the PC.

### Scoped local API (first version)

The Private Mico bridge from the Private Mico design (`specs/home-runtime/spec.md`, roadmap
track 4): `privateMico.list`, `privateMico.send { micoId, conversationId?, text, clientNonce,
fileIds? }`, `privateMico.stream { conversationId }` / `privateMico.unstream`,
`privateMico.stop { runId }` and `files.get { fileId }`. Streamed changes arrive as events on
`conversation:<id>`. Until a Private Mico store exists on the PC every method answers
`private_mico_unavailable`; the F4 work supplies the bridge and its file store through
`installDirectChannel({ bridge, files })`. This PC features can be added later as further
methods with their own permissions.

## Capability negotiation

- Server: `config` 404 means off; `version` is the protocol version.
- PC: registers `caps { rpc, events, files }`; `hello` repeats them; the session uses the
  intersection with the client's `auth` caps, and a missing feature is never used.
- Client: permissions are the intersection of `welcome.permissions` and the ticket role.

## Failure behavior

| Situation | Client result |
|---|---|
| Server flag or key missing | `disabled: server_off` |
| No WebRTC or no Ed25519 | `disabled: unsupported` |
| No PC online, PC left, ticket refused | `unreachable: pc_offline` |
| Several PCs and none chosen | `unreachable: pc_ambiguous` |
| PC at its 4 sessions | `unreachable: busy` |
| No connection within 20 s (NAT, no TURN) | `unreachable: connect_timeout` |
| Handshake refused or bad signature | `unreachable: refused` with the code |
| Pinned PC key differs | `unreachable: pc_key_changed` |

## Phases

| Phase | Delivers | State |
|---|---|---|
| D1 | Contract, tickets, signaling, PC host in the hidden window, web connector, Private Mico bridge interface; flags off | done (local) |
| D2 | F4 bridge and file store plugged in; Private Mico UI uses the connector; settings switch replaces the Desktop env flag | next, with F4 |
| D3 | Physical qualification: phone on mobile data, symmetric NAT through TURN, reconnect after network change | pending (needs devices) |
| D4 | Selected This PC features over rpc (each with its own permission and approval) | planned |

## Verification

- Unit: `packages/contracts/src/direct-channel/direct-channel.test.ts` (contract, tickets,
  handshake refusals, rpc permissions and cancel, events numbering, resync and reset, chunked
  files with window, limits and digest, Private Mico stream cleanup).
- API: `apps/api/src/direct-channel.test.ts` (flag off, CSRF and native gates, ticket flow,
  account/PC/session isolation, bounds, TURN credentials).
- Desktop: `apps/desktop/src/direct-channel-host.test.ts` (register, signaled offer, session over
  the real API routes, bad offers, consent gate, peer-window bridge checks, sealed key).
- Web: `apps/web/src/lib/direct-channel.test.ts` (open path, disabled, unreachable without any
  cloud fallback, pinned key change, impostor PC).
- Physical, not yet run: a phone on mobile data reaching a home PC (direct and through TURN),
  two NAT types, a network change mid-session, Electron's WebRTC in the hidden window on
  Windows and macOS, and a traffic capture showing no session content reaching the API.
