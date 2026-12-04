# Conversation responsiveness

Keep the existing conversation layout, selected model and provider, approval rules,
queue/steering semantics and authoritative event reducer.

- A submitted message appears immediately as a local pending row, including its
  attachment names. It is not a committed message or a model reply. Scope it to
  the current account, Space and thread; reconcile using the exact client nonce
  from a durable event or the acknowledged message ID, never matching text or
  confusing message sequences with event cursors. Older APIs without receipt IDs
  retain their pre-existing acknowledgement/refresh presentation.
- Failed sends remove the local row and retain existing draft/attachment recovery.
  An SSE delivery before the HTTP response must not produce a duplicate bubble.
- Reduce every event in order and advance the authoritative reference immediately.
  Paint the first progress event immediately and coalesce subsequent progress to
  animation frames. Structural events, completion, errors, navigation and explicit
  preference changes flush immediately. Cancel pending frames on unmount.
- Web cold loads ask for the latest 24 stored messages through the existing thread
  or bootstrap read. Keep the older-history cursor, identity, and consistent event
  cursor. Active runs use the regular 100-message window so pending questions and
  takeovers can still be reached. Older clients and explicit history reads retain
  their existing page size. Do not preload the roster's full transcripts.
- An uncached chat gives history priority over secondary reads from its controls.
  Allow those reads after the first transcript can paint, and cap the delay for
  a slow or failed history request. Sends, auth recovery and realtime stay direct.
  Resume deferred reads with at most two outstanding requests per tab. Start an
  uncached same-Space roster destination at selection and share its result with
  the incoming shell to avoid a second request. Reuse fresh model and account data.
- Motion acknowledges pending send, first live reply and control changes. Do not
  replay a streamed reply on completion or animate history loads and token updates.
  Preserve scroll ownership, reduced motion, keyboard and assistive feedback.
  A sent message moves from the composer text to its place in the transcript and
  keeps that one motion when the server confirms it; new replies ease in over
  500 ms. Opening another conversation never animates its history.
- Completed natural replies retain meaningful symbols, including emoji-only replies.
  A jump into a folded routine opens the group and scrolls to the exact run.
- In a direct, person-started chat, a Mico may acknowledge a short social turn
  with a reaction on its source message. Keep two ordinary human turns between
  reactions. Never substitute a reaction for an answer or a tool outcome.
- Keep a single history-page read in flight for the selected conversation visit.
  A read finishing after navigation must not clear another conversation's loader.
  Reuse unchanged message render inputs while the live tail updates.
- Fetch routine mention summaries once per account and Space when the composer
  opens its mention search. Opening a chat must not load every Mico's routines.
- An empty transcript with a failed run explains the failure and preserves the
  existing composer error and recovery controls.
- Switching Spaces cannot wait indefinitely for a browser transition capture.
  If the capture stalls, commit the same scoped navigation without the crossfade.
- Measure real components in a deterministic browser fixture at desktop and mobile
  widths, including slow acknowledgements, SSE-first delivery, rejection, navigation,
  long transcripts and progress bursts. This is UI evidence, not a live model's
  first-token latency or installed Desktop qualification.
- After a tab switch, render the recent transcript rows first and mount the rest
  of the already loaded history on the next frames. Explicit jumps and unread
  boundaries keep the complete projection; the short-transcript older-page fill
  waits for the complete rows.
- Desktop may paint up to three plain-text messages of a side conversation in the
  account's default Space while its authorized history read is pending. The
  record is sealed with the OS secret store (nothing is written without one),
  bound to the window's sign-in session and the exact account/Space/Mico/thread,
  capped at 24 conversations and seven days, and deleted on sign-out. It is read
  on selection only when no snapshot is in memory, has no actions, never delays
  navigation and disappears when the snapshot (or its error) arrives or after 30
  seconds. Installed-Desktop restart qualification is NOT RUN.

Use existing components and CSS; add no animation dependency or artificial
typewriter delay. Publish exact integrated API/worker/web artifacts with rollback
and public health checks, preserving active configuration and immutable assets.

## First visible agent activity

Display the first observed model activity and the first reply text as separate
milestones. Native Codex emits one content-free activity event on its first
reasoning fragment for the current turn. Tool activity and reply text continue
through the existing stream. Activity does not count as a first response.
After the send commits, wake the worker without waiting on realtime fanout.
The persisted sequence orders browser delivery. Steering that releases a
takeover retains its existing notification, release and wake order.

For a live comparison, hold model, reasoning effort, service tier and prompt
constant. Measure fresh and warm conversations separately for both server and
Desktop routes. Record send to acknowledgement, queue wait, native process and
session preparation, provider request to first activity and text, and delivery
to the first visible activity and text. Correlate by run ID using durations
without prompt, reply, reasoning or credential data. Aim for useful activity
within two seconds on a warm direct chat. Record text latency separately.

A reusable Codex process must be scoped to the same account, Space, Mico,
conversation, private CLI home and sandbox configuration. Recheck authorization
before reuse. Revoke on any binding or runtime change, Stop, timeout or protocol
failure. Keep one active turn per process and ensure stale notifications and
callbacks cannot enter a later turn. Qualify idle expiry and resource limits
alongside latency. One clean Codex process may stay warm for 30 seconds. It
retains its Desktop process slot, is evicted for a different native conversation,
and discards the previous turn's callbacks. The persisted session receipt allows
a new process to resume the conversation after eviction.
