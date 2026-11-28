# Share to a Mico from the phone

## Goal

Let a person send text, a link, photos or files from the phone's share sheet to
one of their Micos. The reference app offers a share extension, Shortcuts actions
and a Live Activity; it is a behavior reference only (PolyForm Noncommercial, no
code, prompts or text copied).

Phase 1 covers the installed PWA and the Android host. iOS native targets are
phase 2 and are only described here.

## Behavior (phase 1)

- Shared content never sends itself. It becomes an editable draft in the chosen
  Mico's composer and pending attachments; the person reviews it and taps Send,
  as with the voice shortcut review.
- A "Share to…" dialog lists the account's Micos in the current Space, with the
  last used (open) Mico preselected. Cancel discards the shared content.
- Text, title and URL are joined into one block appended to the Mico's existing
  main-chat draft (never replacing typed text). Files go through the existing
  attachment admission (`ATTACHMENT_MAX_COUNT`, per-file upload limit, allowed
  types, image preparation); skipped files show the existing notice.
- Shared files stay in the browser (memory) until the person sends; a reload
  loses them like any other picked attachment and the unsaved-work guard applies.

### Installed PWA (Web Share Target)

- The manifest declares `share_target` with `action: <base>share-target`,
  `method: POST`, `enctype: multipart/form-data`, params `title`, `text`, `url`
  and `files` (images, audio, video/mp4, PDF, text, JSON, ZIP, Word). The
  manifest `id` and `scope` are unchanged and the action stays inside the
  deployment base.
- The service worker answers only a same-origin POST to that exact path. It
  bounds the form (text 32,000 characters, 20 files, 50 MiB in total, file names
  255 characters), stores it in a separate `mycellios-share-inbox` cache under a
  random id and redirects (303) to `<base>app?share=<id>`. The share cache is
  never touched by shell cache cleanup. Entries expire after 10 minutes and older
  entries are removed when a new one arrives.
- The page reads the entry once (and deletes it) when it sees `?share=<id>`,
  then opens the picker. Unknown, expired or malformed ids are ignored.
- Without an active service worker (first launch before installation finishes,
  or a browser without POST share targets) the POST is not handled; the server
  route is not added.

### Android host

- `MainActivity` accepts `ACTION_SEND` / `ACTION_SEND_MULTIPLE` for text, images,
  audio, MP4, PDF, text, JSON, ZIP and Word. A Recents replay
  (`FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY`) is ignored and the intent is cleared
  after it is read.
- `SharePolicy` (pure Java, unit tested) bounds the content: text 32,000
  characters, 20 items, 10 MiB per file and 50 MiB in total, `content:` URIs only
  (never `file:` or other schemes), sanitized display names. Files are read on a
  background executor; an unreadable or oversize file is dropped.
- The share is offered only to the packaged chat route (`NavigationPolicy.mayRecord`)
  in the foreground after the page reports `chat-ready`, and expires after two
  minutes. Native posts `share` with metadata; the page pulls each file with
  `share-read` requests (bounded base64 chunks below the 64 KiB page message
  limit) and ends with `share-done`. No token, cookie or URI crosses the bridge.
- The web side builds the same payload as the PWA path and opens the same picker.

## Phase 2 (iOS, not built)

- Expo share extension (text, URL, images, files) writing to an App Group
  container; the main app opens the same picker → draft flow, no automatic send.
- App Intents for Shortcuts: list Micos, open a Mico, and "draft a message to a
  Mico" that opens the app on the editable draft. Sending from a Shortcut without
  review would need an explicit separate decision.
- Live Activity for a running turn, fed by existing push/notification state.
- Requires native targets that can be built, signed and qualified on macOS with
  a physical iPhone.

## Boundaries

- No new server routes, migrations, credentials or paid inference.
- The Android bridge keeps exact HTTPS origin, main-frame and packaged chat-route
  checks; incoming page messages stay bounded at 4,096 characters.
- The PWA share cache holds content only until it is opened or expires.

## Verification

- `apps/web/src/pwa/plugin.test.ts` (manifest `share_target` shape and base path).
- `apps/web/src/pwa/share-target.test.ts` (service worker handling, bounds,
  expiry, read-once).
- `apps/web/src/lib/shared-content.test.ts` (draft text join).
- `apps/web/src/lib/android-share.test.ts` (bridge pull protocol and bounds).
- `apps/web/src/pages/shell/share-to-mico.test.tsx` (picker → draft/attachments).
- `apps/android/.../SharePolicyTest.java` (intent bounds) when a JDK/Gradle is
  available.

## NOT RUN

- Physical phone acceptance: installed PWA share sheet on Android Chrome, the
  Android host share sheet, large files on a real device.
- iOS phase 2 (not built).
