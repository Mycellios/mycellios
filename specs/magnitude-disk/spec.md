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

Within the same budget, alternate two smaller read slots whenever every
encoded tensor fits in half a layer. Otherwise use one slot. A reader can
fill the alternate slot during conversion. Only consume a slot after
verification, and finish using its bytes before refilling it. Keep one
FP32 buffer sized for the largest streamed layer. Release views between
layers and join pending reads before freeing storage. Require bitwise Q8_0
agreement with the existing decoder, including signed zeros and scale
extremes. Reject malformed sizes and non-finite scales.

Compare the old and new pagers in fresh processes on the same hardware.
Keep the package, budget, input, warmup, output count and CPU threads
fixed. Check both the measured peak memory and the unchanged planned
bounds, logical bytes read, layer counts and verified token IDs.

Exercise each pinned package in fresh CPU processes with and without paging.
Check reference parity, admission and rejection, resident and transient
weight accounting, read counts, tampering after startup, interrupted execution
and cleanup. Separate process peak memory from budget estimates and logical
file reads from physical storage traffic. This trial covers dense blocks only.
