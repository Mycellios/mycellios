# T3 Code threads for the owner's own Mico

Status: proposed 2026-12-11; nothing built. Open decisions are listed at the end.
Builds on `specs/realtime-mico-calls/spec.md` (calls), `specs/desktop-mico-ownership/spec.md`
(home PC) and the password manager tools in `specs/agent-command-sandbox/spec.md`, whose
gating this spec reuses.

## Outcome

The owner talks to their own Mico, by text or in a call, and asks it about the coding agents
running in T3 Code on their PC: which threads exist, where one of them is, what it said last.
The Mico can send a message to a thread or start one in a project the owner allowed, and says
when a thread it messaged has finished. Nobody else can do any of this: not Space members, not
group chats, not messaging channels, not routines, webhooks or other Micos.

Behavior reference: the public MIT project `javiersgjavi/ade-call`, which drives T3 Code
threads through the `t3` CLI from a voice line. Its design is a reference only; our code and
prompts are our own.

## Current state (checked 2026-12-11)

- No T3 Code integration exists in this repository. Branches named `t3/*` are branches created
  from T3 Code threads, not an integration.
- Realtime calls with a Mico already exist (OpenAI transport behind a flag). Their speech model
  only has `ask_mico`, `read_conversation`, `answer_request` and `end_call`.
- A This PC Mico with `shell` can already run `t3` as the OS user (see "Existing gap").

## Trust boundary

The `t3` CLI talks to the T3 Code server running on the same machine with the OS user's own
local credentials. Whoever can run `t3` as that user can read every project and thread on that
machine, and send messages to agents that usually run with `full-access`. Reaching `t3` is
therefore code execution with the owner's rights on that PC.

Consequences:

1. This is a This PC capability, like password managers: it exists only on the owner's own
   PC, through the Mico's home PC binding, and only after a native opt-in on that PC.
2. The server can never grant it. There is no remote endpoint that turns it on or adds a
   project. The web app, the phone and the API can only show what the PC reports.
3. The PC re-checks every operation itself, so a compromised or buggy server, worker or model
   cannot reach a project or thread the owner did not allow on that PC.

## Who can use it

The executor offers the tools only when all of these hold (next to `passwordManagerAllowed` in
`packages/adapters/src/executor.ts`):

- `computerKind === "desktop"` and the PC's environment reports `t3Code: 1` (opt-in on and at
  least one project allowed for this Mico on this PC). Older Desktops never advertise it.
- The Mico's owner started the turn and owns the Mico: `ownerStartedRun` and
  `run.userId === bot.userId`.
- Trigger `user`, or `follow_up` from the owner's own message. Approval continuations keep the
  run. `call_end` turns get none of the tools: they have no message from the owner.
- Never: member turns or messaging channels (`restrictedRun`), routines and workflows
  (`routineConversation`), webhooks, background triggers (`isBackgroundRunTrigger`), group
  chats (`thread.groupId`), task conversations (`thread.taskBotId`), isolated project work
  (`isolatedProjectRun`, `context.projectSessionId`), delegated or spawned work (`spawn`,
  `bot_message`, `delegated_task`, `agent_task`, `task_report`, `cloud_agent`), or a run held
  for takeover.
- Shared Micos: a Mico shared in a Space is still bound to its owner's PC, but every turn a
  member starts is a member turn and gets nothing. Only the owner's own turns qualify.

The PC applies its own checks on each operation (see "PC-side checks"). Both layers must allow
an operation; neither replaces the other.

## Tools

All four run on the Mico's home PC through the Desktop relay, as a new host method `t3Code`.
Results are untrusted data for the model, as tool results already are.

| Tool | Kind | Does |
| --- | --- | --- |
| `t3_threads` | read | Lists threads of the Mico's allowed projects, newest first: id, project label, title, status, last update, link. At most 20. No message content. |
| `t3_read` | read | One thread's status and its latest messages (at most 10, text truncated to 16 KiB in total). |
| `t3_send` | effect | Sends one message to a thread. A busy thread receives it as its next turn; nothing is interrupted. |
| `t3_start` | effect | Starts a thread in an allowed project with that project's default provider and model. |

Rules:

- `t3_send` and `t3_start` always need the owner's approval through the existing approval flow
  (`packages/core/src/action-approval.ts`). "Always allow" for these tools can be chosen on
  screen per Mico; it is never offered by voice (realtime calls rule 3). (Open decision 1.)
- Messages are at most 8 KiB and reach the CLI on stdin (`-`), never as a process argument.
  The CLI gets a minimal environment.
- Phase 1 passes no `--provider`, `--model`, `--option`, `--worktree`, `--branch` or
  `--output-schema`: the Mico cannot pick a more expensive model or a different mode than the
  project's default.
- Never `--wait`. The tool returns once the CLI confirms the message was accepted.
- Each tool call runs at most once (the relay's no-replay rule). A send whose outcome is
  unknown (timeout, relay lost, CLI exit without a clear answer) is reported as uncertain and
  never retried; the Mico is told to `t3_read` the thread before doing anything else.
- Not offered: stopping or interrupting a thread, archiving, deleting, renaming, project add or
  remove, settings, answering T3 Code's own permission prompts, and any other `t3` subcommand.
  A thread that waits for the owner shows that status, and the Mico tells the owner to answer
  in T3 Code.

## PC-side checks

Desktop keeps the allowlist in its own user data (`t3-code.json`, owner-only permissions),
keyed by the signed-in account and the Mico's folder key (`ref()` of the bot id), holding for
each Mico the project paths the owner chose. Before every operation the host checks:

1. The opt-in is on, PC access is on, and the relay binding's account is the account signed in
   to this Desktop. Otherwise the operation fails as `t3_not_allowed` (settled, not uncertain).
2. The Mico is in the allowlist and the project is one of its projects.
3. For `t3_read` and `t3_send`, the thread belongs to an allowed project: the host reads the
   thread with `t3 thread show --json` and compares its `projectId` with the ids of the allowed
   project paths (resolved with `t3 thread list --project <path> --json`). A thread id the
   model invented or copied from elsewhere is refused before anything is sent.
4. Bounds: ids are T3 Code thread ids (UUID), project references are allowlist entries chosen
   by index, never a free path from the model.

Turning the opt-in off, revoking PC access, signing out, an account change or quitting Desktop
fails operations in flight and stops all watches. The allowlist is deleted on sign-out and when
another account signs in on this PC.

## Settings

- Settings → Computer → "T3 Code on this PC": off by default, shown only when a `t3` executable
  is found on PATH. Turning it on needs a native confirmation (a Desktop dialog, not the web
  page) that says what it allows: "Your Micos can read your T3 Code threads in the projects you
  choose and, with your approval, send them messages. T3 Code agents can change files and run
  commands on this PC."
- In each Mico's computer settings on that PC: "T3 Code projects". "Add project" opens the
  native folder picker; Desktop accepts the folder only if `t3 thread list --project <path>`
  succeeds. Each project can be removed at any time. Other devices only see the project names
  the PC reports; they cannot add or remove projects.
- Copy states that thread titles and messages the Mico reads go to the Mico's model provider,
  as any other tool result does.

## Finish notices

- After a successful `t3_send` or `t3_start`, the PC watches that thread: `t3 thread show
  --json` every 15 s, for at most 2 h, at most 5 watched threads per Mico.
- When the thread settles (finished, waiting for the owner or failed), the PC reports it once.
  The API posts a notice in the Mico's conversation: the thread's title, its status and a link.
  The notice starts no run and no model turn, so a thread's output can never trigger another
  send by itself.
- In a live call, the existing call notices (`call-notices.ts`) read it out ("The thread
  'Fix login' has finished").
- Watches are not persisted: a Desktop restart ends them without a notice.

## Calls

- The call's speech model gets no new tools. The owner asks the Mico through `ask_mico`, and
  the Mico uses the `t3_*` tools inside its normal turn.
- The realtime call safety rules apply unchanged: a send needs new words from the owner, a
  provider call id runs once, uncertain sends are never retried, and an approval answered by
  voice must be a clear spoken yes (`spokenApprovalAction`).
- Turn-based calls behave the same way, since their turns are ordinary owner turns.

## Existing gap: `shell` can already reach `t3`

A This PC Mico with `shell` runs commands as the OS user, so a command can already call `t3`
today, including in the owner's routines, webhooks and channel turns. Member turns get no
computer, so other people cannot use this path. The command sandbox blocks writes outside the
workspace but not reads or loopback connections.

Proposal (open decision 3): while the command sandbox is on, deny shell commands read and write
access to T3 Code's data directory (`~/.t3` or `T3CODE_HOME`), whether or not the opt-in is on,
so `t3` only works through the gated tools. Without the sandbox this cannot be enforced; the
opt-in copy says so. Phase 0 checks that this denial actually stops the CLI on each platform.

## Contracts and code

- `src/contracts/desktop-executor.ts`: the PC advertises `t3Code: 1`; strict request and
  result schemas for `threads`, `read`, `send` and `start`, bounded like the other host
  methods.
- `packages/adapters/src/t3-code.ts`: tool names, request schema, result formatting and
  activity labels (`pi-runtime.ts`).
- `packages/adapters/src/builtin-tools.ts`, `executor.ts`: tool definitions, gating and
  dispatch next to the password manager and app control tools.
- `packages/adapters/src/host-computer-server.ts`: the `t3Code` host method, allowlist checks
  and the watch loop.
- `apps/desktop/src/t3-code-settings.ts`: the allowlist store, native confirmation and folder
  picker.
- `packages/core/src/action-approval.ts`: `t3_send` and `t3_start` require approval.
- API: the watch result reuses the Desktop agent channel and is turned into a conversation
  notice.
- New strings in all 13 languages; a changelog entry under `src/agent/changelog.d/`.

## Phases

0. CLI contract, on Windows, macOS and Linux with a real T3 Code: `thread list`, `show`, `send`
   and `start` with `--json`, exit codes, behavior when the T3 Code server is not running,
   `projectId` and status values in `show --json`, the minimum CLI version, and whether the
   sandbox denial of the data directory stops `t3`.
1. Read only: opt-in, per-Mico projects, `t3_threads`, `t3_read`.
2. Effects: `t3_send`, `t3_start` with approval, finish notices, calls through `ask_mico`.
3. Later, each a separate decision: Private Micos (thread content stays on the PC), starting
   in a new worktree, read-only use in the owner's routines, and a headless Linux server whose
   T3 Code runs as the same OS user as `mycellios-server`.

## Not covered

- A headless Linux server where T3 Code runs as another OS user: Mycellios never gets access
  to another user's T3 Code (no sudo, no shared data directory).
- A T3 Code on another machine reached through T3 Connect or pairing tokens.
- Orca or other coding apps.

## Verification

- Gating matrix in executor tests: owner turn (offered), member turn, messaging channel, group,
  routine, webhook, background, task conversation, delegated work, project session, `call_end`,
  takeover, PC without the capability (none offered).
- Host tests: opt-in off, PC access revoked mid-operation, account change, a Mico without
  projects, a project not allowed, a thread from another project, an invented thread id, the
  message never in argv, an uncertain send not retried, watch limits and cleanup.
- Approval tests for `t3_send`/`t3_start`, including no "always allow" by voice.
- Installed acceptance on a physical PC with a real T3 Code: read, approved send, start, finish
  notice, revoke. Then a real call. Fixtures do not qualify any of these.

## Open decisions

1. Approval on every send and start (proposed), with "always allow" per Mico chosen on screen;
   or no approval once a project is allowed.
2. Routines: none (proposed), or read-only `t3_threads`/`t3_read` in the owner's own routines.
3. Deny T3 Code's data directory to sandboxed shell commands (proposed), or accept the existing
   gap.
4. Which PC comes first for acceptance: the owner's Windows PC with T3 Code installed, or a
   Linux server with a headless Mycellios host and T3 Code under the same OS user.
