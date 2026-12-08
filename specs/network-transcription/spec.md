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

The Nano replica has its own model id and Q8 artifact identity. It uses the
pinned CUDA 12.6 runtime from CrispASR 0.8.57 and the pinned ECAPA language
classifier on CPU for automatic language selection. Explicit language skips
the classifier. The native process receives canonical audio via pipes and the
service verifies the selected CUDA device before opening admission.

Stage the source-sealed worker runtime, the Nano service files and the verified
model and CUDA artifacts on the enrolled physical node. Run
scripts/qualify-nano-transcription-gpu.py against its exact prepared reservation.
deploy/nano-transcription-start.ps1 requires the six matched samples, source
hashes and the staged worker entry hash. Native qualification uses the new
replica's own worker, deployment, activation, source and physical node.

The coordinator prefers Nano while a connected replica has fresh native
qualification. Agent reads /public/v1/transcription-model before submitting
audio. Long-form requests select one model per upload. Pin either model in
Agent and coordinator with MYCELLIOS_NETWORK_TRANSCRIPTION_MODEL for an
operator override. Retire the Whisper reservation after funded Nano requests
settle and failed-input holds release. Rollback restores its reservation.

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
