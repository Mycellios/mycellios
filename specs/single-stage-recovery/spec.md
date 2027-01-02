# Single-stage recovery

A connected executor still measuring runtime performance must not consume a
single-node activation attempt. The coordinator checks again during reconciliation.
Existing capacity, reservation and publication checks still apply.

For a single non-GGUF root, hand off the successful preparation to the next
identical start for less than one second within the same worker connection.
The worker must still validate the live formation and process. Reprepare on
expiry, cancellation, mismatch or reconnect. Multi-process plans keep the
preparation barrier and refresh before each start.

On the single-stage SmolLM2 135M pipeline only, cap each publication response
at 16 tokens. Keep one warmup and three independent measured samples bound to
the current session. Store actual token counts and the actual challenge limit.

Measure from coordinator start to a new successful inference and active state.
The two to three minute target is a performance goal, never a readiness timeout.
