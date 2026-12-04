# Network transcription

Add explicit account-scoped network dictation to Agent, independently of spoken
replies. Preserve local and connected-provider choices. Capture stays on the
device until the user selects network dictation; changing accounts cannot inherit
that consent. Recording, cancellation and review must keep their existing owners.

The initial native replica uses pinned openai/whisper-small revision
973afd24965f72e36ca33b3055d56a652f456b4d, verified safetensors and processor files,
CUDA FP32, one slot, two CPU threads and an existing physical contributor's own
policy. A separately booked 2048 MiB native reservation is required. The private
qualification opens no listener and may use only its exact prepared reservation.
Serving requires a committed reservation and fresh source/session/activation proof.

Only canonical mono 16 kHz PCM WAV, at most 30 seconds, is accepted. The browser
converts recorded audio before upload; native inference accepts no media URL or
compressed decoder. Spanish and English are supported. Bind results to the audio
SHA256 and requested language. Silence or invalid results fail without settlement.

Paid transcription runs only on replicas whose fresh native qualification lets
settlement verify it (specs/node-owner-privacy, D7); the
MYCELLIOS_NETWORK_TRANSCRIPTION_IDENTITIES pin the Agent still sends is ignored,
and there is never an HTTP placement override. Both the
saved connection and requested Mico must belong to the authenticated account and
Space. A failed paid request has no automatic replay or provider/funding fallback.
Raw audio is not appended to durable inference conversations.

Usage is the cl100k_base token count of recognized speech, with zero generated
text tokens. Bound the credit reservation by the maximum accepted transcript,
never by base64 bytes. Preserve signed execution receipts, physical contribution
evidence, balanced ledger entries, hold release and provider ownership transfers.

## Continuous call input

Add a separate streaming input route for continuous calls. The current request
requires a complete WAV and returns one transcript. Keep that contract for
recordings. A call opens one authenticated turn and sends ordered 16 kHz mono
PCM frames to one qualified Whisper replica while the caller speaks. Whisper
decodes bounded windows as samples arrive and returns provisional text. On
end-of-turn it finalizes the transcript for the full received audio. Mico sends
only the final transcript to the conversation, once, with the existing call
nonce. Do not shorten the silence detector as part of this change.

Bind the turn to account, Space and Mico before accepting frames. Preserve the
existing 30-second audio bound, cancellation, language selection, and the
requirement for qualified contribution-funded execution. Meter and settle the
final transcript once against the final audio digest. Do not issue separate
paid jobs for rolling windows or replay audio after an interrupted stream.

In a production test, use the same Spanish recording for both paths. Verify
that Whisper starts decoding before the last input frame, that the final
transcript retains names, numbers and words after natural pauses, and that one
hold settles once. Measure input end to final transcript and input end to
first audible reply. Also verify interruption and incomplete uploads with no
conversation turn or final charge.

The isolated Whisper experiment can opt into the unified loopback service with
`MYCELLIOS_WHISPER_STREAM_PROBE=1`. Run `npx tsx scripts/probe-whisper-stream.ts
http://127.0.0.1:8895/ path/to/spanish.wav` against a qualified test node.
The replay sends chunks without declaring the final recording length. The
loopback node starts decoding the prefix before the last chunk arrives and
then runs the authoritative full decode. It
measures upload overlap and checks final transcript parity. Reducing final
decoding requires reusing work from the prefix. This probe has no Agent route
or managed settlement and remains disabled in serving configurations.

The coordinator can opt into a bounded PCM upload with
`MYCELLIOS_TRANSCRIPTION_PCM_UPLOAD=1`. Authenticated account callers send
16 kHz mono signed 16-bit little-endian PCM to `POST /v1/audio/transcriptions/pcm`
using `application/vnd.mycellios.transcription-pcm`,
`X-Mycellios-Funding: contribution-credits` and optionally
`X-Transcription-Language: es`. Once the upload ends, the coordinator submits
one immutable request through normal qualified transcription and settlement.
This ingress can overlap upload with capture. The worker still receives the
complete WAV through an ordinary lease.
The Agent API uses this route when its own deployment has the same opt-in.
It preserves the account, Space and Mico checks and verifies the response
against the canonical WAV. In continuous calls, a browser that supports
streaming request bodies can upload PCM frames to Agent while capturing.
Agent relays those frames to the coordinator in the same request. Both
validate the end marker and length, and Agent verifies the final transcript
against its local audio digest. The coordinator-to-worker path still uses the
full WAV after validating the end marker.

Qualification: focused native contract/qualification/economic/privacy and Python
audio tests, Agent isolation/dictation/audio/settings tests and types. Then six
private GPU samples, three normal coordinator qualification leases, real funded
Spanish/English requests, failed-input hold release and authenticated browser
dictation. Inspect actual debit, settled hold, provider transfer and zero ledger
sum. None of these proves execution split across two physical computers.

Publish only the integrated, built candidate with preserved overlays, an admission
barrier covering all coordinator callers, completed active requests, retained
containers and immutable artifact/health receipts. A worker-maintenance flag or
an empty jobs query alone does not establish that barrier.
