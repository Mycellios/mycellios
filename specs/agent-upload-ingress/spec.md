# Agent upload ingress alignment

The attachment contract accepts 10 MiB per file; JSON base64 expands those bytes.
The API and inner Agent proxy allow 16 MiB. The public ingress must also allow
16 MiB inside its existing `/agent/` location, rather than nginx's default 1 MiB.
Keep the API's per-file and authentication limits unchanged.

Generate a candidate from the current mounted configuration with
`scripts/agent-proxy-upload-limit.mjs INPUT CANDIDATE`. It preserves unrelated
routes, releases, headers and cookies; refuses ambiguous/missing upstreams; and
does not edit its input. Verify its focused node tests and API body-limit tests.
Before an authorized promotion, qualify with the actual nginx image, compare
the active configuration hash, retain a recoverable backup and reload gracefully.
Probe a nonexistent RPC route with a >1 MiB body before/after; never send an
attachment's user message automatically. Retain drafts and attachments.
