# Portable workflows

## User flow

Attach a file or image in an Instructions or Mico step. Select a private
Library file in the current Space or upload through the existing attachment
endpoint. Removing the reference from a step keeps the file in the Library
for other steps, revisions and runs.

Export the current draft from the Workflows menu, including unsaved edits.
Transfer requires a reachable compatible server. Import creates a fresh saved,
paused draft. Open each unassigned step to choose a local Mico or enter a
channel from the Space's connected Slack workspace. The original Mico name is
a hint in the current import view. Activation uses the existing Slack
installation, membership and linked-identity checks. Webhook setup is separate.

## File contract

`mycellios-workflow/2` is JSON with a name, portable graph, optional Mico name
hints keyed by node ID, and assets. Each asset contains a document-local key,
file name, allowed MIME type, byte count, SHA-256 and base64 bytes. The graph
refers to the local keys. One asset can be attached to multiple steps.

The limit is 20 distinct files and 10 MiB total, with the deployment limit also
applied per file. The browser and existing RPC body guard bound input before
parsing. The projection excludes live Mico/channel identifiers, storage keys,
private download URLs, credentials, webhook registrations, history and active
state. The server also refuses recognizable credentials and private links in
graph text and file names. The contents of user-selected files are opaque.
SHA-256 detects byte changes against the manifest and is not authentication.
`mycellios-workflow/1` and historical saved-workflow JSON are supported, with
live assignments discarded even when the original owner imports them.

## Runtime and failure behavior

Validate all references, limits and checksums before staging bytes under the
destination Space. Commit the artifact rows, paused workflow and initial
revision together. Clean staged blobs on upload failure or confirmed rollback.
If PostgreSQL cannot confirm the outcome, retain staged bytes and log the
draft ID for reconciliation so a committed draft cannot lose its files.
Import creates no run, schedule or messaging/webhook registration.

The worker collects distinct files from completed Instructions on enabled
upstream paths and from the Mico step itself, then resolves them under the
flow's owner and Space. It binds its run to a source message in the new Mico
thread. The existing executor hydrates images and materializes files from that
message. Vision still depends on the selected model.

## Messaging outputs

An Output with a Slack or Telegram destination exports a requirement to choose
a destination in the new Space. The Output editor offers the destinations the
owner has linked there. The imported draft cannot run while the assignment is
missing. This also prevents a previously targeted Output from becoming a
default reply to the Slack thread that started the workflow.

Verify the workflow transfer and attachment regressions and
`verify-workflow-thread-db.ts` on its disposable PostgreSQL. The DB fixture
follows imported image bytes through the executor's current-turn image loader.
