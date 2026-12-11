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

## Current state (checked 2026-12-11)

- No T3 Code integration exists in this repository. Branches named `t3/*` are branches created
  from T3 Code threads, not an integration.
- Realtime calls with a Mico already exist (OpenAI transport behind a flag). Their speech model
  only has `ask_mico`, `read_conversation`, `answer_request` and `end_call`.

## The one rule: only the account that turned it on

The `t3` CLI talks to the T3 Code server on the same machine with the OS user's local
credentials, so whoever reaches it controls every project and thread there. Mycellios is
multi-user, so the line that matters is between accounts:

1. It is turned on in Desktop on that PC (Settings → Computer → "T3 Code on this PC", off by
   default, one native confirmation). Turning it on binds it to the account signed in to that
   Desktop. The server, the web app and the phone cannot turn it on.
2. The server offers the tools only to a run that belongs to that account: the Mico is owned by
   that account (`bot.userId`), the run is that account's (`run.userId`), and the Mico's home
   PC is that PC.
3. Desktop re-checks every operation itself: the relay binding's account must be the account
   that turned it on. A server, worker or model fault cannot reach another account's T3 Code.

Excluded, because another person starts or writes the turn:

- Member turns in a shared Space (`memberRun`), including the owner's Micos shared with others.
- Messaging channel turns (`messagingChannelRun`: WhatsApp, Discord and similar), where the
  text comes from third parties.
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

- After `t3_send` or `t3_start`, the PC watches that thread (`t3 thread show --json` every
  15 s, for up to 2 h).
- When it settles (finished, waiting or failed) the PC reports it once and the API posts a notice
  in the Mico's conversation with the title, status and link. In a live call, the existing call
  notices (`call-notices.ts`) read it out.
- Watches end with Desktop; a restart ends them without a notice.

## Calls

- The call's speech model gets no new tools: the owner asks the Mico through `ask_mico`, and the
  Mico uses the `t3_*` tools in its normal turn.
- The realtime call rules apply as they are today (a send needs new words from the owner, a
  provider call id runs once, uncertain sends are not retried).

## Contracts and code

- `src/contracts/desktop-executor.ts`: the PC advertises `t3Code: 1` while it is on, and strict
  request/result schemas for `threads`, `read`, `send` and `start`.
- `packages/adapters/src/t3-code.ts`: tool names, request schema, result formatting and activity
  labels (`pi-runtime.ts`).
- `packages/adapters/src/builtin-tools.ts`, `executor.ts`: definitions, the account gate above
  and dispatch next to the app control tools.
- `packages/adapters/src/host-computer-server.ts`: the `t3Code` host method, the account check
  and the watch loop.
- `apps/desktop/src/t3-code-settings.ts`: the switch, bound to the signed-in account; cleared on
  sign-out and when another account signs in on the PC.
- API: watch results reuse the Desktop agent channel and become a conversation notice.
- New strings in all 13 languages and a changelog entry under `src/agent/changelog.d/`.

## Phases

0. CLI contract on a real T3 Code: `thread list`, `show`, `send`, `start` with `--json`, exit
   codes, behavior when the T3 Code server is not running, status values, minimum CLI version.
   Project discovery: whether the CLI can list projects, or Desktop asks for project folders.
1. Switch, account gate, the four tools.
2. Finish notices and calls.
3. Later: a headless Linux server whose T3 Code runs as the same OS user as `mycellios-server`;
   Private Micos.

## Verification

- Executor tests: owner chat, routine and call get the tools; member turn, messaging channel
  turn and a Mico of another account do not; a PC without the capability offers nothing.
- Host tests: switch off, another account's binding, account change on the PC, message never in
  argv, uncertain send not retried, watch end.
- Installed acceptance on a physical PC with a real T3 Code: list, read, send, start, finish
  notice, then a real call. Fixtures do not qualify any of these.

## Open decision

Which machine comes first for acceptance: the owner's Windows PC with T3 Code, or a Linux server
with a headless Mycellios host and T3 Code under the same OS user.
