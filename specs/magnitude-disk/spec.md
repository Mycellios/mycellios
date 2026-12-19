# Local disk paging for dense LFM2

An operator may explicitly allow CPU execution from a single sealed, complete
LFM2 stage when the resident model exceeds the budget. Preserve resident
preference and the existing opt-in GPU and remote paths. Never fall back
after an execution error. Keep worker enrollment and Credits unchanged.

Choose the largest prefix that fits with the tied embedding, final norm,
one temporary FP32 layer, one encoded layer, histories and workspace.
Recheck the chosen plan against current capacity before loading weights.
Read ahead by at most one layer. Bind range digests to the original package,
verify every reread, and release buffers and the file handle on failure.
Preserve per-request state, rollback and generation results.

Exercise each pinned package in fresh CPU processes with and without paging.
Check reference parity, admission and rejection, resident and transient
weight accounting, read counts, tampering after startup, interrupted execution
and cleanup. Separate process peak memory from budget estimates and logical
file reads from physical storage traffic. This trial covers dense blocks only.
