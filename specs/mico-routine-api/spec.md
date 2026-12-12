# Create and manage Mico routines from a script or agent

Status: phase 1 is implemented behind `MYCELLIOS_MICO_ROUTINE_API_ENABLED=true` (off by default):
`mycr_` tokens, their owner limits, the routes below, provenance and audit, revoke and kill-switch pausing,
owner-edit conflicts, the owner settings section and the `mycellios-cli routine` commands. Verified in
isolation with `scripts/verify-mico-routine-api-db.ts`. Not yet built: the stdio MCP server, the OpenAPI
file and docs page, the expiry reminder and automatic pause on expiry, a push notification per change,
showing "Created by script" on the routine card, the Jarvis client, and phase 2 (signed outbound events).
Hosted delivery is unverified.

Phase 3 of `specs/mico-automation/spec.md` lets a script message a Mico, run its existing
routines and read the outcome. It cannot create a routine: a script message is untrusted data,
and a routine's instruction runs with the owner's authority. Today a person has to ask their Mico,
in its direct chat, to create each routine. That blocks setting up recurring work from Jarvis, CI
or another agent, even when the person wants it to be fully automatic.

This spec adds an optional, owner-granted way to create and manage routines over HTTPS, without
letting any script or Mico give itself authority.

## Product scope

This is a general Mycellios capability, not a Jarvis feature. Any user must be able to connect their
Micos with other systems (CI, a home server, an internal tool, another agent platform) and manage them
from there, and to receive what their Micos do. Jarvis is only the first client.

- One versioned public contract under `/api/v1/micos/<id>/`, covering messages and runs (phase 3 of
  `specs/mico-automation/spec.md`), routines (this spec) and, next, outbound events. It is documented
  with an OpenAPI file served next to the API and a docs page, and changes are additive within `v1`.
- Inbound (other systems manage Micos): script token `mycs_` for messages and runs, routine manager
  token `mycr_` for routines. Both are owner-issued, scoped and revocable.
- Outbound (Micos reach other systems): signed event callbacks, the "optional callbacks" still
  proposed in `specs/mico-automation/spec.md`, are phase 2 of this spec (see below). Until then a
  Mico only reaches other systems through the tools and integrations the owner has connected.
- No client is privileged. Jarvis uses the same tokens, routes, CLI and MCP as everyone else.

## Existing behavior (what must not change)

- A Mico creates timed routines and change watches from a person's chat with `schedule_create`,
  `schedule_update`, `schedule_list` and `schedule_cancel` (`packages/adapters/src/schedule-tools.ts`,
  `createScheduleFromTool`).
- A scheduled run may only turn its own routine off; it never writes new unattended work
  (`routineRunMayUpdateSchedule`). Routine runs, workflow steps and other Micos cannot create or
  change a webhook routine.
- A script credential (`packages/contracts/src/mico-scripts.ts`) is scoped to one Mico, account and
  Space, shown once, stored hashed and revocable, at most 5 per Mico. It messages, runs routines and
  reads deliveries. It never approves anything.
- Approvals, credential requests and takeovers stay with the owner inside Mycellios.

## Principle

Creating a routine is writing unattended work. It needs a grant that only the owner can issue, that
is separate from the existing script token, that is bounded by limits the owner chose, and that
leaves an audit trail the owner can see and undo. It never needs a per-routine approval, so a
trusted automation runs without asking again.

## Design

### 1. A separate "routine manager" credential

- A new credential kind, not a new scope on the script token, so a leaked messaging token cannot
  create work. Only the owner creates it, from the Mico's Advanced settings, never a Mico, a routine
  run or a script. Off by default for every Mico.
- Scoped to one Mico, account and Space. Shown once, stored hashed, revocable at any time, at most
  2 per Mico. It expires (default 90 days, owner can choose 30, 90 or 365 days); an expired token
  answers 401 and the owner is notified a week before.
- The prefix is `mycr_` so it is recognized and redacted like `mycs_`.
- The hosted API enables it with `MYCELLIOS_MICO_ROUTINE_API_ENABLED=true`, then it is opt-in per Mico,
  as Scripts is.

### 2. Limits chosen by the owner when issuing it

| Limit | Default | Notes |
| --- | --- | --- |
| Routines it may own | 5 | Hard cap, up to 25. |
| Name prefix | none | Optional, e.g. `ops-`; names outside it are refused. |
| Shortest interval | 60 minutes | The owner may choose 15, 30 or 60 minutes. A cron or `every` faster than this is refused. |
| Trigger types | timed only | Cron, interval and one-off. Change watches are a separate opt-in checkbox when issuing the token. Webhook routines are out of scope (they carry secrets). |
| Prompt length | 8,000 characters | Same bound as the editor. |

The routine inherits the Mico's current tools and permissions at run time. The API can neither
widen them nor choose tools. Any action that needs approval still waits for the owner.

### 3. Routes under `/api/v1/micos/<id>/routines`

Bearer `mycr_` token, 64 KiB bodies, reads do not count against the hourly limit, writes share a
limit of 60 an hour per Mico.

- `GET routines`: the routines this credential created (id, name, schedule, status, last run).
  It does not list the owner's own routines, so least privilege holds.
- `PUT routines/by-name/<name>`: create or update by name, idempotent. Body: `prompt`, `schedule`
  (same shape as `schedule_create`), optional `timezone`, `runIn` (`thread` for its own conversation, the default, or `chat`), optional
  `paused`. Replaying the same body changes nothing and returns the same routine. The `expectedVersion`
  header guards concurrent edits.
- `POST routines/<id>/pause` and `POST routines/<id>/resume`.
- `DELETE routines/<id>`: archives it and its conversation, as the editor does.
- A routine not created by this credential (the owner's own, or another credential's) answers 404, so
  its existence is not leaked and it cannot be edited or deleted.

Validation reuses `createScheduleFromTool` and `updateScheduleFromTool`, so cron, timezone, `runIn`,
duplicate-name and group rules stay in one place. Prompts are stored as written; secrets and tokens are
redacted from logs and from every response.

### 4. Provenance, audit and the owner's controls

- The routine records `createdBy: credential` and the credential id. Its card in Mycellios says
  "Created by script «token name»".
- Every create, update, pause and delete is a history entry and a notification to the owner's devices.
- Revoking the credential pauses every routine it created (default). The owner can resume them one
  by one or reassign them to themselves.
- A kill switch on the Mico pauses all credential-created routines at once without revoking.
- The owner can always edit or delete these routines in the UI. An owner edit takes the routine out
  of the credential's reach (the credential then answers 409 `owner_modified`), so automation cannot
  overwrite a person's change.

### 5. Clients

- `mycellios-cli`: `routine list <mico>`, `routine apply <mico> --file routine.json` (the same body as
  `PUT`), `routine pause|resume|delete <mico> <name>`. It reads `MYCELLIOS_ROUTINE_TOKEN` or a file,
  never an argument. Exit codes follow the existing table, with 6 for a refused limit.
- Jarvis: extend `apps/api/src/services/mycellios-micos.ts` with `listMicoRoutines`,
  `applyMicoRoutine` and `deleteMicoRoutine`, reading a second binding from Infisical
  (`MYCELLIOS_MICO_ROUTINE_BINDINGS`, `mycr_` tokens). Expose them through the owner API tool, which
  already requires a real owner message, so only an owner-authored request can create work. Routine
  content from mail, web or other agents is never an owner instruction.
- MCP: Mycellios ships a small stdio MCP server with the CLI (`mico_run`, `mico_status`,
  `mico_routine_list`, `mico_routine_apply`, `mico_routine_delete`) so any agent host can use a Mico
  without custom code. It reads its token from the environment or a file, never from tool arguments.

### 6. Phase 2: signed outbound events

A Mico or routine run ends, fails or waits, and the owner may register up to 5 HTTPS callback URLs per
Mico. Mycellios sends a Standard Webhooks signed POST (event id, type `run.completed`, `run.failed` or
`run.waiting`, redacted answer, never a secret) with retries and a delivery log. URLs must be public
HTTPS; private ranges, redirects and DNS rebinding are refused. A callback never carries authority
back: it is data for the receiver. This lets other systems react without polling `GET deliveries`.

### 7. First use

The nightly read-only review (`deploy/ops-scan` in the Jarvis repo): create the routine
`ops-nightly-review` (04:30 UTC, own conversation) by API, then confirm its first run ends with an
`ok` receipt in `/var/lib/ops-scan/last-run.json`.

## Security notes

- Holding a `mycr_` token is the authority to write unattended instructions. That is why it is
  separate, owner-issued, capped, expiring and revocable, and why Jarvis uses it only from
  owner-authored requests.
- A Mico must never mint, read or change this credential; the tool surface for Micos does not include it.
- Routine prompts written through the API are instructions, not data. They run with the Mico's normal
  tool limits and approvals; nothing here bypasses `action-approval`.
- Prompt injection: untrusted text must never reach `PUT` unreviewed. Jarvis and agents compose the
  prompt from owner-approved templates, and the owner sees every change in history.

## Non-goals

- Webhook routines, workflows, GitHub or messaging triggers, approvals, credential requests,
  takeovers and billing changes.
- Creating or editing routines the owner made by hand.
- Any path where a Mico or routine run mints credentials for itself or another Mico.

## Decisions

1. Revoking the credential pauses every routine it created. A forgotten token must not leave unattended
   work running.
2. The default shortest interval is 60 minutes, and the owner can lower it to 15.
3. Change watches are off unless the owner ticks them when issuing the token.
4. The MCP server ships with the CLI in Mycellios, for every user.

These were chosen by the owner delegating the recommendation (12/12/2026). Open: the retention of
callback delivery logs and whether callbacks need per-event filters in the first release.

## Verification plan

- Contract and unit tests for the schema, limits (count, prefix, interval, trigger types) and 404
  masking of foreign routines.
- A database verifier in the style of `scripts/verify-mico-script-credentials-db.ts`: hashed storage,
  expiry, revocation pausing, idempotent replay, `owner_modified` conflicts and audit entries.
- Confirm a Mico, a routine run and a script token (`mycs_`) all get 401/403 on these routes.
- End to end on an isolated Space: create `ops-nightly-review`, observe its first scheduled run and
  its history entry, then revoke the token and check that the routine pauses.
- Hosted delivery stays unverified until a real run completes in production.
