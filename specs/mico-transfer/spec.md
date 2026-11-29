# Mico and Space transfer between servers

Status: built locally (roadmap track 5 item 4), not deployed. Covers Cloud ↔ self-hosted ↔ light
self-hosted. Private Mico (track 4) reuses the same file format when its local store lands.

The reference app (a desktop agent app used as a behavior reference only; its code is PolyForm
Noncommercial, nothing is copied) offers an instance transfer file, importing agents from a joined
server and a zip export. Mycellios adds owner-only scoping, a passphrase-sealed file, idempotent
imports and per-item consent for credentials.

## What moves

| Item | Exported | Imported as |
|---|---|---|
| Mico settings | name, title, description, instructions, color, notify, model, thinking, disabled tools, voice auto-speak, busy mode, preferences | a new Mico (new id, new computer per the server's default mode) |
| Conversations | main chat and side conversations: text of user and Mico messages, attachment names, reply links, dates; last 5,000 messages each, up to 200 per Mico | the new Mico's main chat and new side conversations |
| Memory notes | the Mico's notes; for a Space export also the owner's own Space notes | notes; the starter `MEMORY.md` is replaced; clashing paths get `-2`, `-3` |
| Skills | the owner's user skills, and which ones each Mico pinned | reused when identical, else created (renamed `name-2` on a clash, SKILL.md name too); pins re-pointed |
| Artifacts | metadata only (name, type, size, hash, version, date) | a `transfer/files.md` note listing them; bytes stay on the source |
| Credentials | only the Mico credentials the owner ticks, one by one | stored through the normal credential checks; refusals are reported, never fatal |

Not moved: tool calls, approvals, asks, plans and cards (they point at runs, servers and effects of
the source), routines, MCP servers, integrations, model keys, computers, files' bytes, Space
members and shares. The UI says so before export.

## File

`<name>-<date>.mycellios-transfer`, JSON envelope (`packages/contracts/src/mico-transfer.ts`):

- Readable header: `format`, `version` (1), `bundleId` (random UUID), `scope` (`mico` | `space`),
  `createdAt`, KDF (scrypt, `logN` 14–17, r 8, p 1, 16-byte salt), cipher (AES-256-GCM, 12-byte
  IV, tag), `compression: gzip`. No names or counts.
- `ciphertext`: gzip of the payload JSON, sealed with the passphrase-derived key. The header fields
  are the GCM additional data, so changing scope, id or KDF makes the file unreadable.
- Bounds: envelope ≤ 24 MiB of text, payload ≤ 64 MiB after decompression (checked while
  inflating), ≤ 50 Micos, ≤ 50 credentials, passphrase ≥ 12 characters.

The server builds and opens the file (it already holds the plaintext of the owner's content); the
passphrase is never stored or logged, and the envelope never reaches logs.

## Procedures (`transfer.*`, owner-only)

- `transfer.export {scope, botId?, passphrase, includeConversations, includeSecrets[]}` →
  `{fileName, envelope, summary}`. Reads only the caller's own Micos in the current Space under
  row-level security. A named credential that is missing, or belongs to a Mico outside the export,
  refuses the export.
- `transfer.preview {envelope, passphrase}` → summary, source, Micos already imported from this
  file, skills that will be renamed, models this server will not accept, and `confirmation` (the
  SHA-256 of the canonical payload).
- `transfer.import {envelope, passphrase, confirmation}` → created Micos (with `replayed`), skills
  created/reused, Space notes written, credentials skipped. A confirmation that does not match
  the opened payload is refused (`confirmation_mismatch`): the import always follows a preview of
  exactly that file and an explicit confirm in the UI.

Space members who are not the owner are refused by `assertSpaceRoleAllows` (no procedure is in the
shared list). Errors carry `data.reason`: `wrong_passphrase`, `unreadable`, `unsupported_version`,
`too_large`, `confirmation_mismatch`, `not_found`.

## Identity, idempotency and encryption

- Source ids are references only. Every row gets a new id on the target; reply links are remapped
  inside each conversation.
- Each Mico is created through `repos.createBot` with `spawnKey = transfer:<sha256(bundleId, ref)>`,
  the existing idempotent create: importing the same file again returns the same Micos and writes
  nothing (`replayed: true`); a race on the key resolves to the winner. Skills and notes are matched
  by content, so they are not duplicated either.
- Content is read through the source Space's encrypting client and written through the target's,
  so messages, notes and credentials are sealed with the target Space's key. The isolated test
  shows the source server's master key cannot read the imported rows.
- Skills and Space notes are written first, then each Mico in its own transaction (with its
  conversations, notes and pins). An interrupted import leaves whole Micos only; running the same
  file again finishes it without duplicates. Credentials are stored after their Mico commits.
- Sub-Micos travel as ordinary Micos; their parent link is not kept.
- Models: the Mico keeps its model only when this server's `bots.update` model check accepts it;
  otherwise it starts on the default model and the preview lists it.

## UI

Settings → Account → Transfer (`apps/web/src/pages/settings/TransferSettings.tsx`): export (this
Space or one Mico, conversations on/off, credentials opt-in per item for a single Mico, passphrase
twice) and import (file, passphrase, review, confirm dialog). Spanish and English catalog entries.

## Verification

- `apps/api/src/transfer/codec.test.ts`, `portable.test.ts`: sealing, header authentication, wrong
  passphrase, tampering, version and cost bounds, canonical digest, portable blocks, skill and
  note placement, idempotency keys.
- `apps/web/src/pages/settings/TransferSettings.test.tsx`: credential opt-in, Space export without
  credentials, review before import, explicit confirmation, error copy.
- `node --import tsx scripts/verify-mico-transfer-db.ts` (from `src/agent`): disposable loopback
  PostgreSQL with the real migrations, two clients with different master keys; owner-only export,
  wrong passphrase, confirmation mismatch, import, idempotent replay, remapped ids, conversations,
  memory, pins, file note, one opted-in credential, and target-Space encryption at rest.

Pending real verification: a transfer between two real deployments (cloud → light server) through
the browser, with a file of realistic size.
