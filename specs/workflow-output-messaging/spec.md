# Workflow messaging outputs

An Output step can publish its result to a Slack or Telegram chat selected in the editor. The selection works with manual, scheduled, and event-triggered executions. The trigger chooses when to run. The Output step chooses where its own result goes.

## Binding and authorization

- `outputDestination?: { kind: "channel" | "direct"; id: string }` belongs exclusively to Output nodes. `channel` identifies an approved messaging channel membership, and `direct` identifies a linked Telegram identity with an established direct chat.
- `workflows.outputDestinations` returns the binding kind, opaque ID, provider and display label for the current Space owner. Slack requires the owner's active installation and identity for the same Mico and Space. Telegram uses an existing configured bot and linked identity in the same Space. Groups require the owner's approved membership and keep the recorded chat or thread. The selection and workflow graph contain no credentials.
- The server checks bindings on create and save. It resolves them again when committing a successful execution and before the outbox sends, checking that the source revision is still current and the workflow is available. A revoked or mismatched binding fails closed. The provider still enforces its own ability to post. Binding IDs are local to the owner and Space. Portable import and export must omit or rebind them.

## Delivery

- Queue nonempty results computed by Output steps in the successful run. Step tests and results reused by downstream restarts never send. The existing outbox uses `workflow-output:<execution ID>:<step ID>` as a unique key and claims each row before sending. Retries keep the same row. The existing job reconciler reschedules due outbox rows if publication was interrupted after commit.
- Text uses the existing sensitive-value redactor, a 3,500-character cap and Slack mention escaping. Pending rows cannot retarget if a binding changes. Queued and delivered are distinct states.
- A Slack mention still receives the combined results from completed Output steps with the workflow default, in the original thread. An explicitly targeted Output sends its own result to its chosen destination.

## Verification

Run the focused workflow contract tests and `src/agent/scripts/verify-workflow-thread-db.ts` with its isolated PostgreSQL database and Slack and Telegram doubles. Cover manual and scheduled runs, approved and unapproved destinations, the original Slack thread, execution/step deduplication, and revocation before enqueue and before delivery.
