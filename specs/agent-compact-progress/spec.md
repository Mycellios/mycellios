# Compact conversation progress

Show the current turn as one avatar/action/duration line with an accessible
steps toggle. Summarize only reported activity; never invent stages, percentages,
completion or hidden reasoning. Retain unknown/blocked/recovery health states.
Known tool/command kinds become localized, short actions rather than command
arguments or filesystem paths. Unknown tools keep a neutral label.

Keep recent ordered steps within a bounded disclosure, with repeated tool counts
and the newest step marked. Put raw activity behind a separate, closed technical
disclosure. Remove lease-expiry and executor timestamps from the conversation UI.
Preserve disclosure choices within a run, keyboard focus, wrapping and reduced
motion. Only the current run supplies its activity. During that run, its single
indicator owns live tool steps; retain historical tool cards and public narration.

The expanded view shows the run's executor-reported model/provider, never the
bot's present configuration. Missing metadata remains explicitly unreported.
Reflect fallback updates and retain at most eight observed model transitions,
labelled as observations in this view rather than a complete execution history.
Keep the last completed run's metadata folded under its own final message,
with valid duration and the existing cost states when available. Do not infer
execution location or token counts from commands or computer configuration.

Consume existing called/completed audit events rather than discarding their
outcomes. Keep at most sixteen per-call observations keyed by execution ID;
never infer success from a later command, a heartbeat or a summary count.
Expose reported tool status and duration, with raw activity and sanitized errors
folded per tool. Preserve observed metadata across same-run snapshots from older
servers, without reviving removed runs or mixing threads. Older summaries must
explain that individual results were not received. Quiet runs show the age of
the last reported activity outside the disclosure, without claiming failure or
silently cancelling/retrying. Public narration stays in the conversation; no
private reasoning or unreported command output is invented or exposed.

Observer polling, execution ownership, permissions, retries and cancellation do
not change. Qualify with focused presentation tests, scoped incremental typing,
a real local chat and a clearly labelled local UI fixture without starting a
production task. Keep existing local and staged work. Local commit only; no push
or production deployment.

Architecture reference, independently implemented in React with existing Mycellios
components and tokens: Openbot AgentActivity/AgentSteps at commit
21369e1eec420772a7db9f6bbfeae2ef9b3ab83a.
https://github.com/nightly-labs/openbot/blob/21369e1eec420772a7db9f6bbfeae2ef9b3ab83a/packages/ui/src/features/conversation/AgentActivity.tsx
