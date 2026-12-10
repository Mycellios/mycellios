# Mycellios Agent live voice

Status: plan. No code implements this spec yet.

## Calls with the existing engines

Spoken input follows the chat setting for steering a run in progress. Voice uses
the transcription and speech synthesis already configured, and the Mico keeps its
own reasoning provider. Verify one real correction with Claude and another with
AntSeed. This route keeps turn-based processing.

## Future full-duplex audio

Add an optional mode to the existing web call. The usual mode stays available with
the current voice engines. The chat model selector chooses the Mico and its model
for both modes.

The first integration uses Qwen Audio Live in Client mode. The server
authenticates the participant, checks access to the Space and the Mico, and opens
a session with its own credential. Audio and session events have size, duration
and concurrency limits. The session ends on hang-up, on connection loss or when it
reaches its budget. Never persist audio or credentials in chat events.

### Open local alternative: AmphionLive-1.0

AmphionLive-1.0 follows the same split as this spec: a full-duplex voice model
(Thinker plus shared Talker) talks and hands longer work to a backend agent. Code
and weights are Apache-2.0; the bundled streaming encoder is NVIDIA Nemotron 3.5
ASR under OpenMDW-1.1, marked ready for commercial use. Upstream:
`AmphionTeam/AmphionLive` and the `AmphionLive` Hugging Face organization.

Evaluate it as a Desktop engine for Apple Silicon before any hosted or network use:

- Pin the 4B MLX 4-bit bundle (recommended for 16 GB Macs, about 5.5 GB peak) and
  the 1.7B bundle (about 4.2 GB) by revision and file SHA-256, downloaded on demand
  like the existing local voice models. Require macOS 14+ and 16 GB of memory.
- Audio stays on the machine. The Mico keeps its own provider; a delegation enters
  through the normal chat input with the same deduplication and approvals as the
  Qwen route.
- The bundled `dots` Talker falls behind live calls below M-series Max/Ultra chips
  (reported RTF about 1.3 on a base M4). Its alternative backend downloads separate
  Qwen3-TTS weights on first use; pin those too or keep the mode unavailable on
  slower chips. Never download unpinned weights at call time.
- Spanish is a minority in its training data: English and Mandarin dominate, and
  Spanish appears only in the delegation sessions. Qualify Spanish turn-taking,
  interruption and delegation before enabling it for Spanish-speaking accounts.
- All published quality figures are the authors' own. Do not quote them as
  Mycellios evidence.

Hosting it on NVIDIA servers (about 18–28 GiB of VRAM per call) or as a network
replica needs a live audio session contract that worker leases do not provide.
Both stay out of scope until the two-computer native route is qualified.

## Execution

Bind each Qwen delegation to a single Mico request through the normal chat input.
Associate session, conversation, delegation and run to deduplicate events, and
send only confirmed progress and authorized output. Keep chat approvals. A voice
interruption stops playback. An explicit correction updates the work through the
routes the Mico supports. If the operation already ran, report its result before
proposing another action. Hanging up closes the audio and keeps the work in the
chat.

## Verification

- Complete a real call in Spanish with a Mico connected to Claude and another with
  a Mico connected to AntSeed. Verify the actual provider and model in the run,
  the returned audio and the result shown in the chat.
- Interrupt during playback and correct the scope while the Mico works. Check that
  the run is not duplicated and that the output reflects the final scope.
- Hang up before a task finishes. Check that the billable session closes and that
  the result appears in the chat.
- For the AmphionLive Desktop engine, complete an offline Spanish call on a 16 GB
  Apple Silicon Mac: measure Talker real-time factor, interruption, one delegation
  to a Mico and peak memory. Record the chip; runner checks do not qualify it.
- Verify rejection without permissions, expiry, deduplication and the usual call
  behavior with focused tests.
