# Automatic model failover

## Problem and existing behavior

On 2026-12-12 a Mico on OpenCode Go ran out of balance and stopped. Its backups
were never tried, and 24 Micos ended up in "Needs you" with failed turns. Three
causes:

- The ordered backup list (Settings → Models, up to `MAX_MODEL_BACKUPS`) and the
  automatic switch (Settings → Micos, on by default since #1233) exist, but the
  failover runs inside whichever process executes the turn. A Desktop run executes
  on the person's PC, so an older Desktop never fails over.
- Nothing remembers an exhausted provider. Every turn and routine hits the dead
  route first, then fails over (or fails).
- The person is not told that a switch happened, what it may cost, or that they
  should set their order. Nobody fills the list, so the unconfigured fallback is
  "one model of each other connection, most recently used first".

Reuse: `ModelRoleSettings` (`primary` + `backups`), `automaticBackupChain`,
`isRetryableProviderUnavailable`, the `Ask` approval card
(`model_switch_approved:`), `retryThreadRun`'s guards and the `usage_limit`
failure notices. Do not add a second list or a second switch.

## Principles

1. The person's ordered list is authoritative. Anything added automatically goes
   after it and obeys the cost rule.
2. A failure that can be absorbed is never shown as an error. A switch is shown as
   information; only "nothing left to try" is an error.
3. Cost is never spent silently. Automatic switching without asking stays between
   routes the person already pays for.
4. Every notice carries a way to fix the cause (open the backup list).

## Cost classes

Each route (provider + connection) has one class, derived in one function and
shown next to each model in the list:

- `included`: subscription or local routes (ChatGPT/Codex sign-in, Claude sign-in,
  native engines, device models) and plan routes of providers with a fixed plan.
- `metered`: the person's own API keys and balance-based routes (OpenCode Go
  balance, OpenAI-compatible, Anthropic key).
- `credits`: Mycellios Credits (managed routes), except the exact-zero free route,
  which is `included`.

An unknown route is `metered`. Rules:

- Switching to `included` routes happens automatically.
- Switching to `metered` or `credits` asks once per run through the existing
  approval card, naming the model and its class, unless the person turned on
  "Allow paid backups" (off by default, per account, overridable per Mico).
- A route the person put in their own list is still `metered` for this rule: the
  list sets the order, the setting sets the permission.

## Behavior

### Server-side failover (any Desktop version)

When a run fails, the server decides whether to fail over, not only the executor.
A relayed Desktop run that returns a failover cause is handled by the server:

- Eligible only if: no visible output, no `external_effects`, no uncertain Desktop
  execution, not `modelPinned`, automatic switching on, not a member's run, and
  the same exclusions as `automaticBackup` today (groups, external conversations).
- Causes: billing/credit, usage limit, rate limit, authentication, provider
  unavailable, network, timeout, model gone (HTTP 410). Anything else keeps its error.
- The server picks the next route (list, then other connections, cost rule applied),
  records it in `modelExecution`, increments the lease fence and requeues the same
  run, as `retryThreadRun` does. Each route is tried at most once per run.
- Covers every chat: main, side conversations, delegated tasks, routines and
  messages from other Micos.

### Route holds (memory of exhausted routes)

New additive table `model_route_holds` (owner-applied SQL; the feature stays
unavailable, not crashing, until it exists): user, connection, model or whole
account, cause, `until`, `failures`.

- Billing/credit: 5 h, doubling per repeat, capped at 24 h. Usage limit with a
  known reset: until the reset. Rate limit: 5 min. Unavailable/network/timeout:
  2 min doubling to 30 min. Authentication: until the credential changes.
- A sign-in or credential failure holds the whole account when one sign-in covers
  it; other providers hold the single model.
- Routing skips held routes before dispatch, starting directly on the first healthy
  backup. After `until`, one run probes the primary again; success clears the hold.
  Updating the credential or pressing "Try again now" clears it too.

### Notices

- Switched: a quiet line in the chat, no error styling: "Continued with Sonnet
  because Opus reached its limit." plus the action "Set my backups".
- Needs approval (metered/credits): the existing approval card, with the class and
  the action "Set my backups".
- Nothing usable left, or no list and no other connection: a failure notice (push
  and "Needs you") that says what failed and offers "Set my backups", which opens
  Settings → Models → Backup models. The entry is grouped by cause and clears when
  a route works again.
- Once per day per account, when the list is empty and an automatic switch
  happened: "Your Micos switched models on their own. Choose your order."

### Settings

- Backup models gets a class badge per model, a suggested order when providers are
  connected (strongest included first), and "Allow paid backups".
- Per-Mico override of the list and the permission stays optional.

## Out of scope

Native engine (Claude Code/Codex) to Pi fallback beyond today's quota approvals;
changing quotas or prices; running paid inference to test.

## Implementation notes

- Server-side failover (phase 2a, no migration) lives in the run executor: when a turn that
  produced nothing fails for a provider reason, the run is requeued on the next route and
  records `failover` (routes tried, where it started, reason, cost class) in `modelExecution`.
  The next execution tells the person with the `model_switch` notice.
- A route the person put in their own list is used whatever it costs and the notice says so.
  A route added automatically is used without asking only when it is `included`. When the only
  way forward is such a route that bills (`metered`/`credits`) and the turn is the owner's own
  (not a routine or a messaging channel), the run pauses with the existing `allow-backup` card
  naming the model and its cost, after recording the route and `failover.approval` on the run.
  Answering stores `model_switch_approved:<hash>`; the next execution starts on that route
  only with that approval, consumes it and replies with the usual switch notice. The card
  itself is left out of the model's history.
- "Allow paid backups" (`paidBackup`, Settings → Micos, account default off, per-Mico override
  like `automaticBackup`) skips that card: an automatic route that bills is used at once and the
  reply notice states the cost, which also lets routines and other unattended turns fail over.
  It is stored only when on, so older servers that reject unknown keys keep reading the row.
- Route holds (phase 2b) are the Prisma table `model_route_holds` (migration
  `20261213150000_model_route_holds`, additive, applied with the other Agent migrations at
  deploy; without it every hold call is a no-op). A failed route rests per cause (balance 5 h
  doubling to 24 h, usage limit until its reset or 1 h, rate limit 5 min, outage 2 min doubling
  to 30, sign-in 24 h or until the connection is saved again). Balance, usage and sign-in cover
  the whole connection; an outage or rate limit only the model. A new turn whose primary rests
  starts on the first healthy backup; with none healthy it runs on the primary as a probe, and a
  route that answers has its holds cleared. "Try again now" in Settings is not built yet.

## Phases

1. Cost classes, notices and the badge/suggested order in Settings (executor side).
2. Server-side failover for relayed runs and route holds (migration).
3. Hold-aware routing before dispatch, "Allow paid backups", grouped "Needs you".

## Qualification

- Unit tests: cost class table, chain filtering by class and holds, cause
  classification (including the OpenCode 402 `invalid_request_error` balance case).
- Isolated PostgreSQL: holds, requeue guards (effects, output, pinned), one try per
  route, fence increment.
- Desktop relay fixture returning each cause from an older client.
- UI tests for badges, notices and the Settings link. No paid or live model calls.
