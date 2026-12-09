# Bounded admission for parallel PC operations

Parallel tool calls must wait in a bounded account-relay queue before delivery.
Keep the existing eight global and two per-agent execution limits. Polls expose
only operations actually claimed for delivery; queued cancellation or expiry
must never run on a later poll. Retain owner/device/session/generation admission,
request-byte bounds and uncertain-delivery no-replay fences. A full queue is an
explicit busy response, not proof that the PC is disconnected. Qualify parallel
same-agent calls, cross-agent limits, cancellation and actual disconnection.

Deploy API admission and native error classification together. Preserve the
production image-generation route, all existing overlays and remembered PC access.
Verify the installed PC through normal chat work as well as parallel read-only
relay calls. Do not replay the failed historical commands to manufacture success.
