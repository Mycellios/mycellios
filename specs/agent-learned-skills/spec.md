# Skills a Mico learns by itself

Status: phase 1 implemented; phase 2 (per-site browsing notes) specified only.

Behavior reference: the reference app saves a reusable skill on its own after a person
corrects the agent or a method clearly worked (Automatic / Ask first / Off), and has a
separate opt-in that keeps short notes about how specific websites work. Its license is
PolyForm Noncommercial: this is a behavior reference only. No code, prompt or UI text is
copied.

## Goal

When the person corrects a Mico, or confirms that a multi-step method worked, the Mico keeps
that lesson as an ordinary skill (SKILL.md) so the next task starts from it, without adding a
model call to the answering turn or a new billing path.

## Behavior (phase 1)

- Setting `skillLearning` in the account's Mico defaults (`MicoDefaults`, JSON column, no
  migration): `automatic`, `ask` or `off`. Unset means `ask`.
  - Scope follows the memory review it rides on: `memoryReview` is an account default with no
    per-Mico override, so `skillLearning` is too. Skills themselves are owned by user and
    Space and shared by every Mico, so a per-Mico switch would not isolate what is learned.
    A per-Mico override can be added later as an enum-valued override.
  - Default `ask` rather than `off`: nothing is saved without an explicit Save, the proposal
    costs no extra request (it shares the review's single paid POST and its unchanged
    `max_tokens`), and `off` would leave the feature undiscoverable. `automatic` is opt-in.
  - When the memory review is off (or its daily limit is 0) no proposal is made.
- The existing `memory.review` job (`packages/adapters/src/local-memory-review.ts`) is the only
  producer. When learning is on and the reviewed thread may teach, the system prompt gains
  `LEARNED_SKILL_REVIEW_INSTRUCTION` and the user prompt a bounded catalog of the person's own
  skills (names and short descriptions, at most 3,000 characters; left out when the whole
  prompt would pass the existing 28,000-character bound). The model may return
  `{facts, skill}` where `skill` is null or one proposal. Same quote, reservation, daily cap
  (0.01 Credits/Space/UTC day, 0.002 per review), worst-case claim before one paid POST,
  reconciliation without replay. `max_tokens` stays 1,200, so the worst-case quote is
  unchanged.
- The proposal is untrusted model output (`parseLearnedSkillProposal`): strict schema
  (`LearnedSkillProposal`: one-line name ≤ 80, one-line description ≤ 400, body ≤ 4,000 with
  no `---` line, reason `correction|method`, optional `updates` naming an existing skill),
  its `sourceMessageId` must be a **user** message of the reviewed snapshot, the secret
  redaction must leave every field unchanged, builtin skill names are refused and the
  SKILL.md must round-trip through `buildSkillMd`/`parseSkillMd`. An invalid skill is dropped
  while the facts of the same answer still apply. At most one per review.
- Application runs after the facts, under the same freshness checks (thread not deleting, same
  compaction generation and context start, policy still on), and posts one system message in
  the Mico's **main chat** with a `learned_skill` block, idempotent by client nonce
  `learned-skill:<reviewId>` under the main chat's row lock:
  - **Ask first**: a pending card with name, description, body preview and Save / Edit /
    Dismiss. Nothing is saved until Save.
  - **Automatic**: a new skill is created through `skillCreateFromTool` (the service behind
    `skill_create`) in the same transaction as a short "Learned the skill X" note with Open
    skill. A proposal that improves an existing skill (`updates`, or a name the person
    already uses) always becomes a pending card, so the person's own text is never rewritten
    without them.
  - **Off**: nothing.
- Card actions: `agentSkills.saveLearned({messageId, edited?})` and
  `agentSkills.dismissLearned({messageId})` (`decideLearnedSkillCard`). Only a system message
  in the owner's Mico main chat qualifies; the decision takes the thread row lock, rechecks the
  card is pending, writes through `skillCreateFromTool`/`skillUpdateFromTool` (edited fields
  validated with `LearnedSkillDraft`) and repaints the card in the same transaction
  (`thread.message.updated`). Repeating a decision returns the one that won. A taken name or
  a refused edit returns CONFLICT/BAD_REQUEST with its reason shown on the card.
- `learned_skill` blocks never enter model history (`blocksToAgentHistoryText` returns "").
  Saved skills reach the Mico through the normal skill catalog.
- Open skill links to `?view=marketplace&market=skills&skill=<id>`; the Skills library opens
  that skill once and drops the parameter.

## Boundaries

- Never from groups, messaging channels/outside chats (`externalConversationId`), shared-member
  turns (`memberUserId`), routine, workflow, delegated or project threads, nor from a Mico
  whose effective memory scope is `isolated` (`canLearnSkillsFrom`). Main chat and the
  person's ordinary side conversations only. The memory review's own exclusions still apply.
- No new model call, payer, model fallback, budget or retry path. No new table or migration:
  the proposal travels in the encrypted `local_memory_reviews.result` and in the encrypted
  message blocks.
- Space members cannot reach `agentSkills.*` (unchanged role gate).

## Phase 2: per-site browsing notes (not implemented)

An opt-in "Learn from my browsing" (default off) would let the same review keep short notes
about how a specific website works (where a setting lives, which flow succeeds), keyed by
registrable domain, and offer them to page-browser turns on that domain:

- Stored as Mico-scope memory documents under `sites/<domain>.md` (existing encryption,
  revisions, user-controlled edits and deletions); never general scope, never for isolated
  memory, never from channels, groups, shared members or routines.
- Produced only from browser tool steps of the reviewed snapshot, bounded (≤ 1,200 characters
  per site, ≤ 2 sites per review), with credentials, query strings, personal data and page
  instructions stripped; page text stays untrusted data.
- Injected as data, only into turns that use page-browser tools on that exact domain, under
  the existing essential/searchable selection caps.
- Same single paid review request; needs its own spec update and DB verification before it
  ships.

## Verification

- `packages/adapters/src/learned-skills.test.ts`: proposal parsing/validation, thread gating,
  catalog bound, automatic/ask application, card decisions and isolation.
- `packages/adapters/src/local-memory-review.test.ts`: review prompt carries the skill
  instruction only while learning is on and the thread may teach; an invalid skill keeps the
  facts.
- `packages/contracts/src/mico-settings.test.ts`: setting validation.
- `apps/web/src/components/LearnedSkillCard.test.tsx`: Save / Edit / Dismiss and the saved note.
- `apps/web/src/pages/marketplace/marketplace.test.tsx`: the `?skill=` deep link.
- Typechecks of contracts, core, adapters, api and web.

NOT RUN: live model compliance with the instruction (fixtures only), paid inference, the
isolated PostgreSQL memory suite (`scripts/verify-local-memory-db.mjs`) and browser E2E of the
card. Remote CI is the primary gate.
