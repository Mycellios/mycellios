# Space export

Status: phase 1 implemented; ownership transfer (phase 2) specified only.

The reference app lets the owner of a workspace export it (agents, their settings, skills,
history, channels and routines) to an archive, copy it to another server and transfer
ownership. It is a behavior reference only; nothing here copies its code or text.

## Goal

The owner of a Space takes its content away in one versioned, documented file, and can bring
its Micos into another Mycellios server through the existing agent import. No credential,
connection or secret ever leaves the server through it.

## Behavior (phase 1)

- Space settings show **Export space** to the owner only (`canRename`, the owner flag). The
  procedure is `spaces.export({ spaceId })`. Two independent checks refuse everyone else:
  `assertSpaceRoleAllows` refuses non-owners of the request's Space before any handler, and
  `exportSpaceForOwner` reads the caller's membership of the target Space and requires the
  `owner` role (admins and members get FORBIDDEN, a missing or deleting Space NOT_FOUND).
- Content is read as the target Space's tenant (`runAsTenant`, RLS) through the encrypting
  Prisma client, so it arrives decrypted; no raw SQL and no ciphertext. Only the owner's own
  rows are read: members' conversations (`Thread.memberUserId`) and uploads
  (`Artifact.memberUserId`), external conversations and threads pending deletion stay out.
- The archive (`packages/contracts/src/space-archive.ts`, `SpaceArchiveSchema`, format
  `mycellios.space-archive`, version 1) holds:
  - Micos: name, title, description, instructions, color, archived, parent, model by
    reference (provider name, model id, thinking level), engine name, concurrency, notification
    and voice choices, disabled tools, team-chat rules, memory scope and pinned skill
    revisions;
  - the Space's user skills (current SKILL.md), routines (schedule, prompt, model reference,
    whether webhooks were on, watch and filter settings), workflows (name, version, graph),
    memory notes (general, Mico and task notes) and groups (purpose, lead, members);
  - conversations (main chats, side conversations, groups): per message the role, Mico,
    time, the conversational text from `historyMessageText` (no tool traces, progress, secret
    prompts or answers) and attachment ids;
  - attachments: name, type, size and stored hash, with the bytes embedded only within the
    per-file and total budgets, otherwise marked `file_too_large`, `archive_budget` or
    `unreadable`.
- Never read: model and voice connections, OAuth sessions, MCP servers and their credentials,
  integrations, messaging channels and bot tokens, routine/workflow webhook secrets, Mico
  Script tokens, push subscriptions, computers, folders and native CLI settings
  (`Bot.nativeConfig`), Credits and billing, runs and usage. `notExported` lists these kinds
  in every archive. The builder maps an explicit allowlist of columns, so a field a reader
  returns by mistake never reaches the file.
- Text shaped like a credential (the import's `looksLikeCredential` shapes) is replaced with
  `[redacted credential]` everywhere, including JSON settings; `redactedCredentials` counts
  the replacements, never their values.
- Bounds (`SPACE_ARCHIVE_LIMITS`): row counts per kind, 5,000 newest messages per
  conversation and 50,000 in all, 48 Mi characters of text, 8 MiB per embedded file and 16 MiB
  of embedded files, and 60 seconds of reading. Whatever a bound leaves out is counted in
  `omitted` (with `timedOut`) and `complete` is false; the newest messages of a conversation are
  kept. The export runs inside the request; the job system adds nothing for a bounded read
  whose result goes straight to the person.
- Each export records one `space.exported` security event with counts only (Micos,
  conversations, lines, embedded attachments, complete) and the owner's name, which the Space
  audit log shows. Metadata keys that look like content are dropped by `recordSecurityEvent`.

## Copy to another server

There is no server-to-server flow and no credential exchange. To copy a Space: export it here,
then on the other server open **Import an agent → Another assistant → Choose file** and pick
the `.json` export. The importer chooses a Mico (when there are several), turns it into the
existing agent document (`spaceArchiveMicoDocument`: name, instructions, that Mico's own notes
and the Space's skills, headings demoted so text never opens a section) and shows the usual
preview, where the person ticks what to bring. What does not fit in one import is left out and
the preview says so. Models, routines, workflows, groups and conversations stay in the file
until a whole-Space import exists; the person connects their own providers on the new server.

Next (import a Space): a new import source reads the whole archive, creates every Mico, skill
and note with new ids, maps archive ids in routines and workflow graphs, recreates routines and
workflows paused, imports conversation text as read-only history and never activates webhooks
without issuing new secrets.

## Phase 2: ownership transfer (spec only)

Not implemented. A transfer changes who pays for runs and who can delete the Space, so it
needs its own migration and review:

- Only the owner starts it, from Space settings, naming an existing member of that Space
  (`specs/space-members`); a pending transfer is one row with an expiry (7 days) and the target
  accepts or declines it themselves. The Personal Space is never transferable.
- Acceptance runs in one serializable transaction under the Space deletion lock: the target
  becomes `owner`, the previous owner becomes `admin` (or leaves, if they chose to), and the
  Space moves to the target's organization so its billing account and Credits pay for later
  runs. Credits already in the old organization stay there; nothing is converted or moved.
- Content rows are keyed by the owner's `userId` (RLS); they are rewritten to the new owner
  in the same transaction (a contract migration with a snapshot), together with the Space
  content key binding, or the transfer is refused. Model connections, OAuth sessions, MCP
  credentials, channels, webhook secrets and push subscriptions stay with the person who
  connected them and are disconnected from the Space, so the new owner connects their own.
- Shared Micos keep their shares; queued and running turns are stopped first; members are
  told. Both sides get `space.ownership.*` security events.

## Boundaries

- Additive only: no migration; the new security event type is a string value.
- Contracts own the format; the API owns reading; core owns turning a Mico into the import's
  document; the web owns the buttons. Nothing here changes the import's own limits.

## Verification

- `apps/api/src/space-export.test.ts`: schema match, allowlisted fields only, credential
  redaction, text-only messages, message/text/attachment bounds, time limit, owner-only
  refusals (route guard and handler) and the reader's owner/member filters.
- `packages/core/src/space-archive.test.ts`: archive detection, strict schema, conversion to an
  agent document that the existing parser reads back, the single-file bound.
- `packages/contracts/src/space-archive.test.ts`: format header and schema.

NOT RUN: a real export of a large account, an isolated-PostgreSQL run with encryption on (a
`scripts/verify-*-db.ts` verifier is not part of phase 1), a browser download and a real
import on a second server.
