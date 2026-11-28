# Agent media price approval

## Goal

When a Mico asks to generate an image or a video with the person's Credits, the person sees
the model, the real price and the prompt before anything is submitted, can pick another model
or duration, and approves exactly that choice. Without enough Credits the Mico waits on the
card with a top-up instead of failing or retrying. The reference app's approval cards were a
behavior reference only; no code, prompts or text were taken from it.

## Behavior

- Provider selection is unchanged when an operator provider (`MEDIA_GENERATION_PROVIDER`) or
  the local desktop image tool is available. Otherwise, with
  `MYCELLIOS_MEDIA_STUDIO_ENABLED=true` (or `MYCELLIOS_MANAGED_APPS_ENABLED=true`), a run of
  a person-started trigger uses their own saved Mycellios connection key and the existing
  authenticated media service: `/v1/managed/media/{models,quote,execute,status,content}`.
  No key means no media tools; there is no operator, fixture or personal-provider fallback.
- A `generate_image`/`generate_video` submission on that provider always asks, in every
  approval mode, with one-time actions only. Before the card the worker reads the live catalog,
  quotes the first model of that kind (first duration for video) and reads the available
  balance. With no model to offer the tool returns "nothing submitted or charged" and asks
  nothing. A failed quote or balance read is shown as unavailable, never as a guessed price
  or zero.
- The ask block carries `media` (`src/agent/packages/contracts/src/media-approval.ts`):
  kind, prompt, catalog models, selection, quote and balance. Text surfaces get the same
  facts in `detail`. The web `MediaApprovalCard` lets the person change model and duration;
  each change re-quotes through the existing `models.mycelliosMedia` quote action (viewer
  pinned). Allow is enabled only with a ready quote and a balance that is unknown or enough.
- The answer is `{"media":{model,duration?,maximumMicrounits}}` (or a bare `allow` for the
  card's own quote). `commitAnswerRunInput` accepts it only from the run user, only for a
  model/duration on the card, stores it as `mediaApproval` on the approved effect request and
  recomputes its key, as edited instructions do. Model-supplied `mediaApproval` is stripped
  before any approval exists.
- Execution runs only with that approval: it quotes again, refuses any quote above the
  approved ceiling (`price_changed`), then executes once with the signed quote under the
  stable purchase key `mico-media-<reservation id>`. An uncertain execute is recovered only by
  reading the same key's status; nothing is resubmitted. `not_submitted` answers map to
  `insufficient_credits` or `price_changed`; these mark the reservation failed and tell the
  Mico nothing was charged and not to retry.
- Low balance: the card says how many Credits are available, keeps Allow disabled and offers
  the existing wallet checkout (`checkout` action, 5 USD, its own idempotency key, Stripe-hosted
  URL only). The run stays waiting on the card; "Check again" re-quotes and rereads the balance.
- Images may be PNG, JPEG or WebP; bytes must match the declared signature before attaching.

## Boundaries

- Credits stay on the canonical user's wallet; catalog admission, quote, reservation and
  settlement remain in the coordinator. The worker never invents a price.
- Polling an existing video job (`jobId`) spends nothing and keeps the ordinary approval rules.
- Aspect ratio, resolution and sound are fixed per offer by the coordinator's cost contract and
  are not exposed by the catalog, so the card does not offer them.

## Phase 2 (not in this change)

- A per-account spending threshold in Settings → Approvals below which a person may opt in to
  generate without the card (default: always ask). It needs an additive approval-preference
  column and migration; until then every Credit-funded generation asks.
- Catalog support for aspect/resolution/audio options, then the same re-quote flow for them.

## Verification

- `packages/contracts/src/media-approval.test.ts`, `packages/adapters/src/mycellios-media-provider.test.ts`,
  `packages/adapters/src/media-generation-tools.test.ts`, `apps/web/src/components/MediaApprovalCard.test.tsx`,
  `AskCard.test.tsx`, `apps/web/src/lib/i18n-catalog.test.ts`.
- Typecheck contracts, adapter-kit, adapters, db and web.

## NOT RUN

- The answer path in `packages/db/src/events.ts` against PostgreSQL (only its contract resolver
  is unit-tested).
- Any live supplier inference, real Credits, quotes or payments; a full executor run that
  pauses on the card and resumes on a real worker.
