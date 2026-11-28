# Live Activities and Apple Watch companion

Status: built locally behind `MYCELLIOS_APPLE_COMPANIONS=1` (roadmap track 5 item 6), app and
server; never built on a Mac, signed or run on a device, and no APNs push has been sent (see
Pending).

The iOS app is the Expo app in `src/agent/apps/mobile` (CNG, no checked-in `ios/`), bundle
`com.mycellios.agent`.

## Pieces

| Piece | Where | What it does |
|---|---|---|
| Build flag | `apps/mobile/app.config.ts` | With `MYCELLIOS_APPLE_COMPANIONS=1`: adds the plugin, `extra.appleCompanions`, and both targets to EAS `appExtensions` so EAS creates their provisioning profiles |
| Config plugin | `apps/mobile/plugins/with-apple-companions.js` | Info.plist `NSSupportsLiveActivities` (+ frequent updates, + `MycelliosAppleCompanions`); Xcode targets `MycelliosTurnActivity` (widget extension, iOS 16.4, `<bundle>.TurnActivity`, embedded in PlugIns) and `MycelliosWatch` (single-target SwiftUI watch app, watchOS 9, `<bundle>.watchkitapp`, embedded under `Watch`); copies `targets/*` sources; idempotent |
| Widget | `apps/mobile/targets/turn-activity` | Lock Screen and Dynamic Island: Mico name, status line, elapsed timer, deep link `mycellios://thread?botId&threadId&name` |
| Native module | `apps/mobile/modules/mycellios-live-activity` | `start/update/endAll` with ActivityKit (`pushType: .token`, token events), WatchConnectivity relay; inert unless the Info.plist flag is set |
| JS | `apps/mobile/lib/live-activity.ts`, `lib/watch-bridge.ts`, wired in `app/thread.tsx` | One activity per conversation, started when a turn begins while the app is open, updated with the status line, ended with the turn; watch context and request handling |
| Watch app | `apps/mobile/targets/watch` | Lists pending asks of the open conversation, answers with one of their actions, sends a short reply |
| Server payloads | `packages/adapters/src/live-activity-push.ts` | Content state, `start`/`update`/`end` APNs payloads and headers, ES256 provider token, HTTP/2 sender; off unless `MYCELLIOS_LIVE_ACTIVITY_PUSH=1` with an APNs key |
| Server tokens and outbox | `packages/adapters/src/live-activity-service.ts`, migration `20261128130000_live_activity_tokens` | `notifications/registerLiveActivity` / `unregisterLiveActivity`, the run lifecycle hook, the durable outbox and its sweep |
| Phone token sync | `apps/mobile/lib/live-activity-sync.ts`, wired in `app/index.tsx` and `app/thread.tsx` | Registers activity and push-to-start tokens (also ones reported before JavaScript listened); reads the owner's `previews` setting |

`TurnActivityAttributes` (and the `AnswerTurnQuestionIntent` in `TurnActivityIntent.swift`) are
defined once in Swift and copied byte-for-byte into the module; a test keeps the copies identical
and checks the content-state keys the server sends (`phase`, `line`, `startedAt`, `askId`, `runId`,
`actions`, `taskThread`). Phone and server share the same status and answer mapping (a test
compares them).

## Server delivery

The server part runs only with `MYCELLIOS_APPLE_COMPANIONS=1` and a valid APNs key
(`MYCELLIOS_LIVE_ACTIVITY_PUSH=1`, `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_PRIVATE_KEY`,
`APNS_BUNDLE_ID`, optional `APNS_ENVIRONMENT=development`) on both the API and the worker. A
missing or invalid key logs which setting is wrong (never its value) and leaves the feature off.

- **Tokens.** `live_activity_tokens` holds encrypted tokens: `activity` rows (one conversation's
  running activity, replaced per session and conversation, kept 12 hours) and `start` rows (an
  iOS 17.2 push-to-start token, one per session, kept 30 days). Registration locks and checks the
  session like mobile push devices, accepts only the account's own one-to-one conversations with
  its own Mico (no group, no Space member's conversation), hands a token to the account that
  registers it last and keeps at most 20 per account. Sign-out removes the session's tokens; a
  session replacement moves them. Owner RLS plus the named system bypass; the API and worker use
  only the system context.
- **Lifecycle hook.** The executor calls `observe` when a turn starts, for each tool status line
  (the same redacted line the open app shows) and next to every notice producer (`notifyRun`,
  including turns whose notices are off). It never blocks or fails the turn. `observe` always looks
  at the conversation's newest run, so a continuation or retry keeps the same activity and a stale
  line from an older turn is dropped. A sweep (every 10 s, on the worker or a single-process
  server) repeats it for registered activities and recent turns, which covers stops, expiries and
  other replicas.
- **Outbox.** `live_activity_deliveries` rows carry only ids; the status, line and Mico name are
  sealed. A phase change queues an update at once; a new line (only with previews) waits for 15 s
  after the last push, and newer progress replaces a waiting update. The end supersedes pending
  updates, and once sent the token is deleted. Rows are claimed once across processes
  (`FOR UPDATE SKIP LOCKED`, 30 s lease), retried after 5 s, 30 s, 2 min and 5 min, and dropped on
  410/`BadDeviceToken`/`Unregistered`, which also forgets the token.
- **Policy.** Content follows the owner's current `previews` setting at delivery: hidden previews
  send only the generic line and `Mycellios` as the name. While the account or the Mico is off or
  paused (`notificationAllowed` for a request), updates are skipped and only the end goes out, so
  nothing stale stays on the Lock Screen. Updates and ends are not held by presence (like request
  closes); the end carries no banner, since the normal finish notice already alerts.
- **Push-to-start.** For a turn with no registered activity, each `start` token gets one start per
  turn, queued 5 s later (so an open app can register its own first) and dropped after 5 minutes.
  It needs a turn created in the last 2 minutes, not started by another Mico (`bot_message`,
  delegated work), the finish-notice rules (`notifyOnFinish` or the routine's `notify`, and
  `notificationAllowed` for a completion, task-reply switch included), and waits while a
  same-account client is focused. Its banner has no sound. The activity iOS starts reports its own
  token to the phone, which registers it; later changes then reach it like any other.
- **Answering a waiting question.** While a turn is `waiting_input` on an ordinary question
  (`currentMicoScriptQuestion`: never an approval, a secret, a plan, a location, a site or a
  takeover) with fixed answers and no typed input, the update carries `askId` (the message that
  holds the question) and `runId`, plus `taskThread` for a task conversation. A new question is a
  change of its own. The answers (`actions`, at most 4, labels ≤ 40 characters) are sent only when
  previews are allowed at delivery; with hidden previews the activity keeps the generic line and
  offers no buttons, so the question's text never leaves the app. On iOS 17 the widget shows the
  answers as `AnswerTurnQuestionIntent` buttons (Lock Screen, Dynamic Island, and a paired watch's
  Smart Stack). iOS runs the intent in the app, which keeps the pick in its own defaults (at most
  10, for 10 minutes) and nudges JavaScript; `lib/live-activity-sync.ts` sends each pick once
  through `threads/answer` with the app's session and an `activity:` nonce, where the server
  applies its normal checks (the question must still wait for that answer). A local update from
  the open app keeps the server's answer offer while the turn still waits.
- **Missing tables.** Until the migration is applied, registration answers PRECONDITION_FAILED and
  the hooks and sweep do nothing (checked again each minute).

## Privacy and safety

- Lock-screen text is generic ("Working…", "Needs your answer") and the name is `Mycellios` unless
  the owner allows notification previews; the phone reads that setting (once a minute at most) and
  stays private until it has it or when it cannot read it.
- Tokens, lines and names are encrypted at rest and never logged; logs carry fixed messages only.
- The watch holds no token or cookie. It sends requests to the phone, which accepts an answer only
  for an ask and action it offered, and a reply only to the Mico it listed (≤ 2,000 characters),
  then calls `threads/answer` / `threads/send` with its own session and idempotent nonces. Secret
  and free-text asks are never offered on the watch.
- The native relay bounds pending watch requests (20) and times them out (20 s).
- APNs tokens are never logged; a 410/`BadDeviceToken`/`Unregistered` tells the caller to forget it.

## Pending (needs real hardware, credentials or later work)

1. Build with the flag on EAS (Xcode 27 image) and fix any compile issue; sign both extra targets;
   add the watch app icon set before App Store submission.
2. Apply `20261128130000_live_activity_tokens` with the migration owner, configure the APNs key on
   API and worker, and confirm on a device that updates, ends and push-to-start arrive (sandbox
   first). The code paths ran only against a fake sender.
3. Measure on a device whether iOS wakes the app to report the token of an activity it started by
   push; if it does not, that activity cannot be updated or ended by the server and stays until
   its stale date (15 minutes) and the system limit.
4. Watch while the phone app is suspended: WatchConnectivity wakes the app, but whether the React
   Native runtime handles the request in time must be measured on a device.
5. Measure on a device that an answer button reaches `threads/answer` when the app is suspended or
   not running (the pick waits in the app's defaults for up to 10 minutes until React Native runs).
   `threads/answer` resolves the conversation in the app's current Space, so a question in another
   Space is refused and has to be answered in the app.

## Verification done

`apps/mobile/plugins/with-apple-companions.test.js` (targets added to the pinned Expo template's
project, embed phases, bundle ids, idempotent, no `undefined` fields, sources copied, attribute
parity, one answer intent in both targets), `apps/mobile/lib/apple-companions.test.ts` (status and
answer mapping parity with the server, watch
request checks, pending asks), `apps/mobile/lib/app-config.test.ts` (flag), and
`packages/adapters/src/live-activity-push.test.ts` (payloads, headers, priority, privacy, quiet
banner, answer ids with labels only under previews, ES256 token verifies, sender paths, configuration), `apps/mobile/lib/live-activity-sync.test.ts`
(token registration, retry, previews, names, answers sent once through `threads/answer`), `apps/api/src/notification-routes.test.ts`
(session binding, validation, unavailable states), `packages/adapters/src/executor-routine-failure.test.ts`
(the lifecycle hook runs even when notices are off) and
`packages/adapters/src/live-activity-service.postgres.test.ts`, run by
`node --import tsx scripts/verify-notification-devices-db.ts` on an embedded, disposable
PostgreSQL (registration rules, bound, phase updates, rate limit, previews, pause, end, retry and
forget, late token, ordinary-question answers offered and hidden, approvals and typed asks never
offered, push-to-start with presence and background turns, owner RLS, session
replacement, missing tables). `scripts/verify-migration-compat-db.ts` passes the migration as
additive against the previous release's schema. Nothing ran on iOS or watchOS.
