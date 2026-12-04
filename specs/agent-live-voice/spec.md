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
- Verify rejection without permissions, expiry, deduplication and the usual call
  behavior with focused tests.
