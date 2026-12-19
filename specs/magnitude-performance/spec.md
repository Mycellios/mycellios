# Manual LFM2 execution and timing

Keep the existing two-stage GDLP trial private. Measure the complete model
on a single device and the same model with an externally started second
stage. Feed the same public prompt IDs with one active request, identical
prefill chunks and fresh histories. Compare every output, including warmup,
with an independent Transformers reference before reporting any timings.
Report first token, subsequent tokens per second and elapsed generation time.
Record actual hardware separately for each host. A remote socket alone cannot
establish physical distribution.

Admit the 1.2B Instruct variant only as a separate pinned tuple of weights,
configuration, tensor manifest, source and revision. Never mix variants.
Keep CPU as default. Only explicit device requests may try DirectML,
after a physical FP16 check. Keep FP32 computation, bounded state and
wire codecs unchanged. An unavailable device or insufficient memory fails
the run. Preserve automatic placement, accelerator rollout and billing policy.
No production or general performance claims follow from a short trial.
