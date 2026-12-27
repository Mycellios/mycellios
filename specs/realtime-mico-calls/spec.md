# Realtime calls with a Mico

Status: Managed Qwen and optional OpenAI live calls are implemented. Neither is
qualified with a real provider session, microphone or measured latency. Gemini Live is not
implemented. Live transcription for the turn-based call (Gemini Transcribe Live, the
person's own key) is implemented behind its own operator flag and not yet qualified.

## Outcome

A call with a Mico feels like a phone call: replies start without waiting for a full
transcription and synthesis turn, the person can interrupt naturally, and the Mico still
does its real work with its own model, tools, memory and approvals. The turn-based call
(endpoint silence, transcription, a full Mico turn, then speech synthesis) remains
available separately. Switching away from a managed Qwen call requires an explicit choice.

## Managed Mico voice

Agent uses the configured Qwen relay for individual live conversations. The server keeps
the model, credentials, wallet, authorization and metering outside the browser. The
voice speaks ordinary replies directly and delegates private lookups and actions to
the selected Mico in its original Space and conversation.

- An opening reservation at `/v1/managed/omni` or `/v1/managed/voice` returns
  `{ micros, maxMinutes: 30 }`. The amount is still capped by the available balance,
  operator policy and route maximum. Exhausting it ends the call earlier. The API
  retains the 15-minute maximum without a compatible reservation. It tells the client
  the actual maximum on connection. Neither route opens a second reservation on resume.
- Recover unreceipted voice holds after 35 minutes, including five minutes for setup
  and receipt delivery. Keep Lens on its independent 20-minute recovery window.
  Update the coordinator before enabling longer calls. On rollback, drain outstanding
  long calls and settle their receipts before restoring a shorter recovery window.
- A brief network interruption can reattach the original user, Space, Mico and link
  for up to ten seconds. An uncertain write is never replayed. An interrupted answer
  must not authorize an action. The work itself may continue in the chat.
- Keep the live conversation visible while the Mico works. Open the original chat
  to inspect results and handle requests requiring the screen. Only read confirmed
  results at a pause, after playback drains. Do not store audio or tool arguments.

## Optional WebRTC transport

Behavior reference: the public MIT project `javiersgjavi/ade-call` (a voice line to
coding agents). Its design is a reference only; our code and prompts are our own.

### Shape

The speech model handles the voice while the Mico performs the requested work.

- `POST /api/voice/realtime/call` (`apps/api/src/voice-realtime.ts`) takes the browser's
  WebRTC offer and the Mico id, checks that the Mico belongs to the caller in the current
  Space, loads the caller's own OpenAI voice connection and posts the offer with the
  session to OpenAI's `/v1/realtime/calls`. The key never reaches the browser; the app's
  CSP stays `connect-src 'self'`. The answer SDP goes back to the browser.
- Audio then flows between the browser and the provider over WebRTC; provider events
  arrive on the `oai-events` data channel (`apps/web/src/lib/realtime-call.ts`).
- The session gives the speech model four tools, run in the person's own client by
  `RealtimeCallTools` (`apps/web/src/lib/realtime-call-tools.ts`) through the same RPCs
  a tap uses, with the call's client nonce:
  - `ask_mico(request)`: `threads.send`/`followUp` to the Mico on the call. Waits up to
    900 ms for a saved reply after acceptance, then reports pending work and keeps watching. The
    result arrives as a notice.
  - `read_conversation()`: the latest messages and any request waiting for the person.
  - `answer_request(decision)`: `allow` or `deny` only.
  - `end_call()`.
- The speech model never receives Mico tools, credentials, memory tools or computer
  access. The call keeps its existing card, transcript, mute, hang-up, the server-side
  call close (`threads.endCall`) and the notices about other work (`call-notices.ts`).

## Safety rules

1. A sending tool (`ask_mico`, `answer_request`) runs only if the person has new
   transcribed words since the words that authorized the previous send. If a committed
   utterance is still being transcribed, the tool waits up to 2.5 s for it.
2. Each provider `call_id` runs at most once. An uncertain send is reported as uncertain
   and never retried.
3. `answer_request` re-checks the person's own last words with `spokenApprovalAction`
   (`packages/core/src/speech-text.ts`): it must be a clear yes for `allow` or a clear no
   for `deny`. "Always allow" is never available by voice.
4. While an approval or a credential request waits, `ask_mico` sends nothing; credentials
   are entered on screen.
5. Thread contents and tool results reach the speech model as data.

## Payment, configuration and fallback

- Operator: `MYCELLIOS_REALTIME_CALLS=true`; optional `MYCELLIOS_REALTIME_MODEL`
  (default `gpt-realtime-2.1`), `MYCELLIOS_REALTIME_VOICE` (`marin`) and
  `MYCELLIOS_REALTIME_TRANSCRIPTION_MODEL` (`gpt-4o-mini-transcribe`).
- Person: Settings → Voice → "Live voice" (device preference `realtimeCalls`), or the
  "Live" switch in the voice conversation pill, shown when `GET /api/voice/realtime/status`
  names a payer. Switching it in the pill changes mode without closing the conversation.
- Payer: the person's own OpenAI voice connection first; without one, their Credits (below).
  Never another person's key or account.

### Paid with Credits

- Operator: `MYCELLIOS_REALTIME_CREDITS_API_KEY` (the operator's OpenAI key) enables it;
  optional `MYCELLIOS_REALTIME_CREDITS_MODEL` (`gpt-realtime-2.1-mini`, the same list price as the retiring `gpt-realtime-mini`),
  `MYCELLIOS_REALTIME_CREDITS_MAX_MINUTES` (15), `MYCELLIOS_REALTIME_CREDITS_HOLD_USD` (1)
  and `MYCELLIOS_REALTIME_CREDITS_PRICES` (JSON overriding the list prices).
- Price: OpenAI's list price for each usage report, with no margin (decided 2026-12-06:
  the Credit price already carries it). Defaults in `DEFAULT_REALTIME_MINI_PRICES`
  (`packages/adapters/src/realtime-sideband.ts`); recheck them against OpenAI's page
  before enabling and whenever OpenAI changes them.
- Admission: the Space's organization must be in Credits mode. `reserveModelCredits`
  holds `holdUsd` under the call id `realtime-call:<uuid>` (provider `openai-realtime`)
  before OpenAI is asked; a short balance answers 402 and OpenAI is not called. A refused
  call, or one whose `Location` gives no call id, returns the whole hold.
- Metering (`apps/api/src/voice-realtime-credits.ts`): the API opens OpenAI's control
  socket on the same call (`wss://…/v1/realtime?call_id=`) and adds every
  `response.done` and input-transcription usage report. It hangs the call up at
  `maxMinutes`, when the cost reaches the hold, or when the control socket breaks or never
  opens, so no call runs unmetered. At the end it records usage and settles the hold to
  the measured cost (never above the hold). A call that closed normally is final; a socket
  that broke mid-call leaves the hold pending for the reconciler and review, and a socket
  that never opened records nothing (missing evidence is never settled as free).
- Recovery: every minute the API hangs up Credits calls still pending after
  `maxMinutes + 1` minutes that no live socket in this process follows (a restart lost it).
- Any failure to start (flag off, no OpenAI key, provider refusal, microphone, network)
  continues the same call on the turn-based pipeline and says why.
- The chat's voice conversation pill uses the same transport when the device switch is on,
  as the reference app's opt-in live voice does (`VoiceConversation.tsx`): no greeting, the
  tools act on the open conversation (its side thread included), no playback speed, and mute
  and interrupt reach the live line. Groups stay turn-based. A failure to connect, or a line
  lost mid-conversation, continues on the turn-based pill and says why.
- Every turn of one pill session (live or turn-based) sends with `callClientNonce` of a
  single `voice-<uuid>` call id, so the transcript folds the session into one voice card
  (`groupVoiceChats`) instead of loose bubbles. Turn-based replies to an `end_call` read
  the farewell and close the pill.
- Turn-based voice turns on a Pi reasoning model ask for at most `low` reasoning
  (`voiceCallThinkingLevel`); the saved level is untouched and written turns keep it.
  Native CLI engines keep their effort, since changing it would restart their warm process.
  Measured in Dev before this change: preparation 0.5–1.2 s, model 2–4 s per turn.
- On Desktop, while the main window is out of sight, a focus-less floating pill mirrors
  the conversation (name, state, level, the last words heard or said) with mute, end and
  open; it can be dragged and keeps its place for the session. The main renderer is not
  throttled while the conversation is open.
- The Mycellios network route (Whisper + Kokoro) keeps the turn-based call; it is not a
  realtime transport and must not be presented as one.

## Live transcription in turn-based calls (Gemini)

Phase 1 of streaming speech-to-text for the turn-based call and the turn-based voice
pill. It does not change the realtime transport above.

- Operator: `MYCELLIOS_LIVE_TRANSCRIPTION=gemini` (any other non-empty value fails startup);
  optional `MYCELLIOS_LIVE_TRANSCRIPTION_MODEL` (default `gemini-transcribe-live-1`).
- Payer: the person's own Gemini API key, connected in Settings → Voice. It is stored as a
  `UserVoiceCredential` with provider `gemini` but is not in `VOICE_CATALOG`: it never becomes
  the default voice, a speech-synthesis choice or a call's payer. No Credits in this phase.
- Shape: `GET /api/voice/live-transcription/status` reports `{ enabled, provider, connected }`.
  The browser opens a same-origin WebSocket to `/api/voice/live-transcription?v=1&bot=&space=`;
  the API checks the exact trusted Origin, the session, the Mico in that Space, the key and the
  per-user/process caps before upgrading, then relays to Google's Live API
  (`BidiGenerateContent`, `VERBATIM`, custom vocabulary from the Mico hints, automatic VAD plus
  the client's `audioStreamEnd`). CSP stays `connect-src 'self'`; the key never leaves the server.
- Protocol v1: binary PCM s16le mono 16 kHz frames (100 ms); text `{"type":"end"}`; server
  `ready`, `partial`, exactly one `final` per `end`, `error` + close code, `keepalive`.
- Client: an AudioWorklet (`public/audio/pcm16-capture-v1.js`) downsamples to 16 kHz while
  MediaRecorder keeps recording. Partials drive the caption and interim barge-in only; sends,
  spoken approval and farewells act on the final text. Any live failure (refused key, quota,
  network, timeout, session limit) falls back to the recorded clip on `/api/voice/transcribe`
  and blocks live transcription for a while.
- Limits: 570 s per session, 15 s idle, frame and rate bounds, 2 sessions per person and
  100 per process. Audio and text are never stored or logged.
- Price: Google bills the key about $0.0064 per minute ($2.50/M audio input, $15/M text
  output, December 2026). Google's free tier may use the audio to improve its products; the
  Settings copy says so.

## Not done yet

- Live transcription: a real Gemini session, real microphone and measured latency; whether
  the hosted `/agent/api` proxy passes WebSocket upgrades (outside this repository); reuse of
  one session across turns; language hints; Credits; composer dictation and mobile hosts.

- Credits calls (default `gpt-realtime-2.1-mini`; `gpt-realtime-mini` retires on 2027-01-20 at
  the same list price) are not qualified with a real OpenAI session: control-socket usage
  events, hang-up, settlement and the list prices need a live check before enabling.
- Gemini Live transport.
- Calls the Mico starts (an incoming call with an opening) stay turn-based.
- Qualification: a real OpenAI session on Desktop and a physical phone, first-audio
  latency, barge-in, approval by voice, provider failure mid-call. Fixtures do not
  qualify any of these.

## Verification

`apps/api/src/voice-realtime.test.ts`, `packages/adapters/src/realtime-sideband.test.ts`, `apps/web/src/lib/realtime-call.test.ts`,
`apps/web/src/lib/realtime-call-tools.test.ts`, `apps/web/src/lib/call-session.test.ts`
and `packages/core/src/voice-scenarios.test.ts`.
