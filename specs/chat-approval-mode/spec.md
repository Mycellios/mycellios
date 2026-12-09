# Chat approval mode and wider always-allow scopes

## Problem

The approval mode lived only in Settings and applied to the whole account or Space.
A person who told a Mico to automate work still received a card for every action,
and "Always allow" only covered one exact tool or one exact hostname. A single
Gmail or Drive workflow therefore asked again for every new action, and each new
subdomain asked as if it were a different site.

## Behavior

- A private conversation carries its own approval mode: Ask, Auto or Never ask.
  The composer's add (+) menu offers it as an Approvals submenu
  (`threads.setApprovalMode`); the default choice clears the override and follows
  the account or Space setting again.
- The override is stored on `threads.approvalMode` (nullable, additive migration),
  read by the executor before every tool, and does not affect other conversations.
- Only the owner of an ordinary private conversation can change it. Groups, shared
  member conversations and other people's threads keep the account/Space mode.
- A connector approval card offers "Always allow <app>" beside "Always allow this
  tool". It saves a `connector` rule for that app (for example `gmail`), never for
  the generic Composio batch tool. Security-boundary actions keep their one-time
  approval and never offer a permanent scope.
- A site rule now covers the domain and its subdomains: `example.com` allows
  `api.example.com`, while `notexample.com` and `example.com.evil.test` stay out.
  Explicit deny rules widen the same way.
- Sending Gmail, Credit-funded media, private approvals, one-time command watches
  and security-boundary tools keep their existing mandatory behavior in Auto and
  Ask; Never ask remains the owner's standing choice except where the code already
  forces a one-time card.

## Verification

- `packages/core/src/action-approval.test.ts`: mode parsing, connector scope,
  subdomain matching and lookalike rejection.
- `packages/adapters/src/approval-ask.test.ts`: connector action offered and
  withheld for security boundaries.
- `packages/adapters/src/executor-readonly-approval.test.ts`: existing approval
  behavior unchanged.
- `packages/db/src/events.test.ts`: answering "Always allow <app>" saves the
  connector rule.
- `apps/api/src/thread-target.test.ts`: the snapshot carries the override.
- Typechecks for contracts, core, db, adapters, API and web.

## Rollout

Additive migration; older clients ignore the snapshot field. The selector is web
and Desktop first; the mobile app keeps its settings page and reads the same
snapshot field for a later control.
