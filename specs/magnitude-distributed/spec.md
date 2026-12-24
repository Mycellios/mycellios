# Magnitude LFM2 layer distribution

Use the existing Mycellios native GGUF package, executor and GDLP transport
contracts to split one dense LFM2.5-350M Q8_0 inference. Adapt the Magnitude
LFM2 evaluation reference to CPU stages. The first stage embeds token IDs,
each stage evaluates only its contiguous blocks, and only the last stage
normalizes and projects to greedy token IDs. Keep tied embeddings on both
ends. Transfer hidden states between stages. Keep attention and convolution
history private to each request and rank, with explicit limits and rollback.
For two remote stages, return port zero reuses the same GDLP connection.
Keep one reader, the existing sequence numbers and generation binding.
Preserve the independent return socket for ordinary and longer routes.

Require explicit executor selection, pinned weights, authenticated package
identities and matching model coordinates. Reject incompatible executors,
tiering and acceleration. Leave automatic placement, network replica policy,
Credits and external Magnitude services unchanged.

Check independent reference parity for the pinned weights, one-stage versus
split generation over GDLP, range coverage, request isolation, rollback,
context overflow and bad bindings. Record host count separately. Qualification
on two physical computers requires independent evidence from both machines.
