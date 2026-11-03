# Factual command activity

The chat joins existing redacted `computer.command` events to tool observations by
execution ID. Show the real command, working directory, exit code and bounded
output in folded details. Do not persist arbitrary model/tool result bodies.

Command lifecycle takes precedence over tool-call completion: a shell can keep
running after its tool returns. Show total task time separately from tool-call
time. Command time is the observed start/end interval only when both are known;
never reconstruct a start from a tool duration or a late history snapshot.

Older servers expose authorized command history separately. Poll without overlap
only for current computer tools, join exact IDs from the current run, and discard
late responses after account/Space/run changes. Observation never executes or
retries a command. Keep the last 16 actions and at most 12000 output characters.

Qualify event projection, delayed completion, errors, empty output, restored
history, scope isolation, disclosures and time labels locally. Ship locally only.
