# Chat local project start

## Contract

In Desktop, a complete local-start command for the current individual chat opens
its adjacent Browser and invokes the existing native ProjectRunner, exactly as
Execute. Contextual requests, named alternative projects, attachments, mentions,
replies and groups retain ordinary agent routing. Other clients keep their
existing agent route. This is a local Desktop command, not a new cloud tool.

No synthetic user/model message is created. Native account, Space, chat, project,
consent and process ownership checks remain authoritative. Preparation, when
needed, uses the existing idempotent project_prepare run. A refusal retains the
composer draft; acceptance means native submission/preparation was accepted,
not that readiness or authentication succeeded. Only native readiness opens the
preview. Errors and owned process logs remain available in Browser.

Scope changes settle outstanding requests as refused; stale acknowledgements
cannot consume a new request. Existing profiles and selected projects are reused;
no project-specific paths, production credentials or hardcoded launch scripts
are introduced. Repeat requests use the native manager's existing idempotency.

## Reference and verification

Openbot exposes native actions through shared tool declarations and backend
handlers (src/backend/openbot-tools.ts and browser-tools.ts). Its Browser tool
path is a reference for connecting actions to a native lifecycle; it is not
evidence of an identical dev-server runner. Mycellios already owns that runner.

Verify command routing, scope cancellation, duplicate prevention, native consent
and original failures, existing preparation/Stop recovery, incremental web typing,
and actual installed Desktop launch against the existing project profile. Keep
installation receipts under ignored outputs. No push or production deployment.
