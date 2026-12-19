# Private LFM2 route selection

Use the two pinned dense Q8_0 artifacts in the existing offline trial. Pick
a complete local stage when it fits. Compare local CPU and explicitly allowed
DirectML by median elapsed generation time for the same verified workload on
the same device and Torch build. Keep CPU as the default without measurements.
Do not transfer timings across models or let measurements grant device access.

Compute admission from FP32 shapes, all four request histories and workspace,
including the tied embedding on each end. Bound each device independently by
its owner's limit and current capacity. Recheck before decoding weights. This
is an admission estimate, not a process memory limit or a reservation service.

When the full stage is absent or cannot fit, permit only a matching, ready
external tail over the existing private two-stage FP16 route. Require explicit
peer addresses, package IDs and a fresh generation. Keep the endpoints under
operator control. Reject stale evidence, model mixing and insufficient capacity.
Never spawn a substitute, replay a failed request or start paid inference.

Provide a read-only plan, an explicit run of the same fixed-reference trial
and a bounded tail listener. Check both models, actual device selection and
a budget below the complete model on two hosts. Leave automatic deployment,
public workers, accelerator rollout and settlement unchanged.
