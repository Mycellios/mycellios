# Local disk paging for dense LFM2

An operator may explicitly allow CPU execution from a single sealed, complete
LFM2 stage when the resident model exceeds the budget. Preserve resident
preference and the existing opt-in GPU and remote paths. Never fall back
after an execution error. Keep worker enrollment and Credits unchanged.

Verify the complete weight digest once per package inspection before
parsing its header on the same handle. Reject a changed file during
inspection. Never cache verification across planning and launch or trust
a path, size or modification time as proof of content. Independently
authenticate tensor ranges on the handle used for paging.

Measure startup from the beginning of selection through the first token
of the warmup. Report selection and engine construction separately. Keep
warmup and startup outside the timing samples used to rank resident routes.
Use a fresh process for each startup observation and alternate version
order when comparing the same package on one host.

Keep 2048 context tokens as the default. The operator may request a smaller
limit for the paged CPU route only. The fixed trial must fit both its prompt
and requested output. Do not shrink the limit in response to memory pressure.
Preserve resident selection and the full context for other routes.

Size all four request histories, including convolution padding, for the chosen
limit. Recheck capacity before loading the stage. Use the same limit for
rotary positions, the executor manifest and incremental execution. Reject
an entire local batch before queueing any request if one prompt plus its
requested output exceeds the limit. Test exact fit, overflow, rollback,
four populated histories and cleanup. Compare the paged result at the
limit against an independent full-prefix reference on both models.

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
extremes. Widen one scale per 32 weights to FP32 in the existing scratch
allowance. Reject malformed sizes and any non-finite scale before writing
that tensor. Compare all finite binary16 scales against the canonical
decoder and test NaN and infinity near the end of a large input.

Between passes, reuse only complete, verified batches. Bound the cache by
the bytes reserved for inactive request histories while at least one request
is active. Count every admitted request at its full history size even before
its first token. Reclaim space under the stage lock before admitting another
request. With all four requests active or none active the cache must be
empty. Preserve all four histories in the original admission calculation.

Plan cache membership under the stage lock whenever the allowance changes.
First compute how many encoded bytes fit by taking whole batches in read
order. With two slots, try keeping all batches after the first in each layer
so the reader can fetch the next layer's first batch during CPU work.
Pack the remaining space with whole layer starts. Use this alternative
only if it covers at least as many bytes. Keep read order for a single slot.
Evict copies outside the new plan before admitting another request. Fill
missing batches only on a verified read.

Keep immutable, stage-local copies independent of the mutable read slots.
Check the open file before passes that reuse cached bytes. Verify every
range read from storage, even after eviction. Join the reader before
clearing its cache on failure or shutdown. Report bytes served by this
cache separately from bytes read from the file. Their sum must match the
uncached schedule for the same successful passes.

For the local paged trial, let up to 32 input tokens share one forward
pass. Bound the last chunk by the same cap and project its final position
once. Keep cancellation checks between chunks and decode one token at a
time. The resident and split trials still use three-token chunks. Report
the effective cap in the disk plan and the timing record. A paged timing
cannot participate in resident ranking.

Test partial and exact chunks, cancellation, and a 65-token prompt crossing
two boundaries. Compare its first token with a full-prefix reference for
each pinned model. Check that the number of paged layer loads matches the
number of input chunks plus subsequent decode passes, multiplied by the
number of streamed layers.

Compare the old and new pagers in fresh processes on the same hardware.
Keep the package, budget, input, warmup, output count and CPU threads
fixed. Check both the measured peak memory and the unchanged planned
bounds, logical bytes read, layer counts and verified token IDs.

Exercise each pinned package in fresh CPU processes with and without paging.
Check reference parity, admission and rejection, resident and transient
weight accounting, read counts, tampering after startup, interrupted execution
and cleanup. Separate process peak memory from budget estimates and logical
file reads from physical storage traffic. This trial covers dense blocks only.
