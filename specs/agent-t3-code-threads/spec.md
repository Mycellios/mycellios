# T3 Code threads for the owner's own Micos

Status: proposed 2026-12-11; nothing built. Owner decision 2026-12-11: the only limit is
identity. T3 Code on a PC is usable by the Mycellios account that turned it on there, and by
no other account. Within that account there are no extra restrictions.

Builds on `specs/realtime-mico-calls/spec.md` (calls) and `specs/desktop-mico-ownership/spec.md`
(home PC).

## Outcome

The owner talks to their own Mico, by text or in a call, and it works with the coding agents
running in T3 Code on their PC: lists threads, reads where one is, sends it a message, starts a
new one, and says when a thread it messaged has finished. The owner's routines and other own
automations can do the same. No other Mycellios user can reach that T3 Code: not Space
members, not guests, not people writing through a messaging channel.

Behavior reference: the public MIT project `javiersgjavi/ade-call`, which drives T3 Code
threads through the `t3` CLI from a voice line. Its design is a reference only; our code and
prompts are our own.

## Current state (2026-12-11)

- Phase 1 is implemented for the headless Linux server (`mycellios-server`): the account gate,
  the four tools and the bridge described below.
- Phase 2: the Desktop switch (Settings → Computer → "T3 Code on this PC") for Windows, macOS
  and Linux Desktop, and finish notices that wake the Mico. Calls need nothing new: the Mico
  uses the tools from `ask_mico`, and call notices announce the wake.
- Realtime calls with a Mico already exist (OpenAI transport behind a flag). Their speech model
  only has `ask_mico`, `read_conversation`, `answer_request` and `end_call`.

## The one rule: only the account that turned it on

The `t3` CLI talks to the T3 Code server on the same machine with the OS user's local
credentials, so whoever reaches it controls every project and thread there. Mycellios is
multi-user, so the line that matters is between accounts:

1. It is turned on on that machine, off by default. On a headless server the machine's
   administrator runs `mycellios-server t3 on --user <os-user>`; on Desktop it is a switch
   (Settings → Computer → "T3 Code on this PC") with a native confirmation, shown only when the
   T3 Code CLI is installed. Turning it on binds it to the account signed in
   to that host. The server, the web app and the phone cannot turn it on.
2. The server offers the tools only to a run that belongs to that account: the Mico is owned by
   that account (`bot.userId`), the run is that account's (`run.userId`), and the Mico's home
   PC is that PC.
3. Desktop re-checks every operation itself: the relay binding's account must be the account
   that turned it on. A server, worker or model fault cannot reach another account's T3 Code.

Excluded, because another person starts or writes the turn:

- Member turns in a shared Space (`memberRun`), including the owner's Micos shared with others.
- Messaging turns (`messagingChannelRun` and every run with the `messaging` trigger: WhatsApp,
  Discord, team chats and similar), where the text comes from third parties.
- Guest and event-demo sessions, which never reach a PC anyway.

Everything else that runs as the owner keeps the tools: the owner's chats, calls, routines,
webhooks the owner created, groups of the owner's own Micos, side tasks and work delegated
between the owner's own Micos. The Mico's normal approval settings apply, as for any other tool.

## Tools

All four run on the Mico's home PC through the Desktop relay, as a new host method `t3Code`.

| Tool | Does |
| --- | --- |
| `t3_threads` | Lists projects and their threads, newest first: id, project, title, status, last update, link. Optional project filter. |
| `t3_read` | One thread's status and latest messages. |
| `t3_send` | Sends a message to a thread. A busy thread receives it as its next turn; nothing is interrupted. |
| `t3_start` | Starts a thread in a project, optionally with provider, model, options or a new worktree and branch, as `t3 thread start` allows. |

Robustness, not limits:

- Messages reach the CLI on stdin (`-`), never as a process argument, so long text and quotes
  are safe and nothing leaks into process lists.
- Never `--wait`; the tool returns once the CLI confirms the message was accepted.
- Each tool call runs once (the relay's no-replay rule). A send whose outcome is unknown is
  reported as uncertain and not retried automatically; the Mico reads the thread to check.
- Results are bounded like other host results (long message lists are truncated with a note).
- T3 Code's own permission prompts are answered in T3 Code; the Mico reports that a thread is
  waiting.

## Finish notices

The owner chose to wake the Mico, so it reads the result and tells the owner, rather than a
plain card.

- After a `t3_send` or `t3_start` that T3 Code accepted, the server records a watch
  (`t3_code_watches`: conversation, T3 thread, the run the CLI reported) and asks the Mico's PC
  for that thread through the relay every 15 s, for up to 2 h. A new message to the same thread
  from the same conversation restarts it.
- It settles when the thread is no longer running and its latest run is the one that was sent;
  a queued message keeps it waiting while an older run shows. A PC on an older version reports
  no run: then the thread must have been seen running, or 45 s must have passed.
- Then it wakes the Mico once in that conversation (a run with the `t3_code` trigger, as cloud
  agents do). The prompt holds only the thread id and a known status phrase ("finished", "is
  waiting for an answer", "was interrupted", ...), never T3 Code's text; the Mico reads the
  thread with `t3_read` and tells the owner. In a live call, the existing call notices
  (`call-notices.ts`) announce that run.
- A PC that is away or busy is retried with backoff until the deadline. The watch ends quietly
  when T3 Code is turned off on the PC, the thread is gone, the Mico or its owner's membership or
  the conversation is gone, the Mico leaves the PC, or 2 h pass.
- Checks are serialized by a fenced lease like cloud agents; the table has row-level security.

## Calls

- The call's speech model gets no new tools: the owner asks the Mico through `ask_mico`, and the
  Mico uses the `t3_*` tools in its normal turn.
- The realtime call rules apply as they are today (a send needs new words from the owner, a
  provider call id runs once, uncertain sends are not retried).

## Contracts and code

- `packages/adapters/src/t3-code.ts`: tool names, the strict request schema (`threads`, `read`,
  `send`, `start`), the CLI runner, project discovery and the bridge server and client.
- `packages/adapters/src/host-computer-protocol.ts`: the `t3Code` host method; the host
  advertises `t3Code: 1` in its environment only while it is on.
- `packages/adapters/src/builtin-tools.ts`, `executor.ts`: definitions, the account gate above
  and dispatch next to the app control tools. The four tools follow the Mico's normal approval
  settings without an extra pause (`action-approval.ts`).
- `apps/desktop/src/host-computer.ts`: the opt-in, stored with the account scope and re-checked
  against the relay binding; cleared when the PC is unlinked.
- `apps/desktop/src/main.ts`: finds the CLI, the native confirmation and the
  `desktop.computer.t3Code` / `setT3Code` IPC; `ComputerUseSettings.tsx` shows the switch.
- `packages/adapters/src/t3-code-watch.ts`: the watch, its `t3_code.poll` job and the wake.

### Desktop

- The CLI is `t3` on PATH. On Windows the `t3` on PATH is a `.cmd` launcher, which cannot be
  started without a shell, so Desktop uses the newest
  `%USERPROFILE%\.t3\runtime\versions\<version>\t3.exe` instead (checked on T3 Code 0.1.15).
- Projects are the T3 Code projects among the folders in the home `projects` and `Github`
  folders.
- Thread ids are UUIDs or ids such as `mcp:launch:<hash>`; an id never starts with `-`.
- The switch's text exists in English and Spanish, like the rest of this settings panel; other
  languages show English.

### Headless server bridge

`mycellios-server` runs as its own system user with a read-only home, so it cannot run the
owner's `t3`. The owner's T3 Code is reached through a small bridge instead:

- `mycellios-t3-bridge@<user>.socket` listens on `/run/mycellios-t3/<user>.sock`, owned by that
  user and readable only by the `mycellios-server` group. systemd starts
  `mycellios-t3-bridge@<user>.service` as that user on the first connection.
- The bridge (`mycellios-server t3-bridge`) accepts one validated request per connection and
  turns it into a fixed `t3 thread …` argument list. It cannot run anything else.
- Projects are the folders under `~/projects` that T3 Code knows; the CLI has no project list.
- If the connection drops after a send or start was written, the result is uncertain and is
  not retried.
- The installer copies the units but never enables them. To turn it on:
  `systemctl enable --now mycellios-t3-bridge@<user>.socket`, then
  `mycellios-server t3 on --user <user>` as the service user. `t3 status` shows whether the
  bridge answers; `t3 off` turns it off.

## Phases

0. CLI contract on a real T3 Code: `thread list`, `show`, `send`, `start` with `--json`, exit
   codes, behavior when the T3 Code server is not running, status values, minimum CLI version.
   Project discovery: whether the CLI can list projects, or Desktop asks for project folders.
1. Account gate, the four tools, the headless server bridge. Done; installed acceptance pending.
2. Desktop switch and finish notices (done; installed acceptance on the owner's Windows PC and
   the server pending), calls (no new code).
3. Later: Private Micos.

## Verification

- Executor tests: owner chat, routine and call get the tools; member turn, messaging channel
  turn and a Mico of another account do not; a PC without the capability offers nothing.
- Host tests: switch off, another account's binding, account change on the PC, message never in
  argv, uncertain send not retried, watch end.
- Installed acceptance on a physical PC with a real T3 Code: list, read, send, start, finish
  notice, then a real call. Fixtures do not qualify any of these.

Phase 0 result (T3 Code CLI 0.1.15): `thread list` and `show` need a project; `start --json`
prints the new thread with its `threadId`; `send --json` prints `threadId`, `runId` and
`delivery` (`started`, `queued`, `steered` or `restarted`). A stopped T3 Code server is reported
as `T3_NOT_RUNNING`.

Acceptance runs first on the Linux server (nc-agents-01), then on the owner's Windows PC.
