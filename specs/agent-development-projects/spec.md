# Local development projects

Status: Mico tabs installed on the local Windows client; shared API/worker and the additive task-thread migration deployed as `mico-tasks-cc694a261023` over main `eb9819ad8c086d220a79c21ef182c19794f36e73`.

## Mico conversation tabs

The desktop Mico Shell owns Main and independent task tabs. Each task reuses its
existing Mico, transcript, composer and approval flow, and keeps its captured local
project/worktree. The default local project is created on the first + action when
none is linked; the project menu can bind an existing repository without changing
older tasks. A tab can close without archiving or stopping its services; the menu
reopens retained/archived conversations. Existing project URLs resolve to the Mico
and task instead of opening a second development UI.

The adjacent browser runs the existing owned multi-service manager and isolated
native preview. First Play uses auxiliary task preparation; Stop invalidates pending
Play intent. Element comments become task-scoped composer drafts. Task attachments,
reply references and client send IDs retain their own thread ownership. Native preview
scope includes the task query, and the primary-workspace runner refuses task routes.
Task Stop waits for cancellation acknowledgement before releasing its binding.

The local client uses the existing authenticated production API and account, without
copying credentials or configuring replacement Micos/models. Real-account acceptance
created a separate Developer task and opened its adjacent browser; its primary
conversation remained at 25 messages and sequence 24. API/worker incremental checks,
252 focused/PostgreSQL tests and credential-free checks in the exact production
images passed (one Unix-only check skipped on Windows). Both prior containers and a
verified database backup are retained. Live model inference and live-account Play/Stop
were not exercised during this rollout; the earlier Electron fixture verifies those
flows separately. Acceptance must distinguish that fixture from live inference. The task UI is
Desktop-only until another surface has the owned local-project execution capability;
unsupported task deep links must refuse rather than show or send to the main chat.

## Intended workflow

- A native Desktop project owns its repository, reusable developer profiles,
  project instructions, task board and independent task conversations.
- The existing Mico conversations and remote account remain unchanged. Development
  records live on this computer, scoped to the authenticated server/account/Space.
- Each task receives a dedicated Git branch and worktree. A bounded source snapshot
  includes existing local edits without stashing, resetting or committing them.
  Source changes during preparation reject the snapshot instead of mixing versions.
- Local Codex/Claude installations use the existing native Agent runtime. Their
  filesystem and command tools route through the app's task executor: reads and
  writes stay within the worktree, existing-file writes require a source hash,
  and shell commands use that task's cwd with ordinary OS-user permissions.
  Codex receives an explicitly isolated tool/plugin configuration; Claude uses
  the existing restricted native tool bridge. No permission bypass flags or
  transferred model credentials. A catalog default is stored per developer;
  project model selection never edits global CLI configuration.
- Task messages, execution state and review remain durable across navigation and
  restart. Interrupted execution is reported, never replayed automatically.
- Existing project service controls and the isolated native browser provide local
  Play/Stop, multiple service profiles and element comments attached to the draft.
- Review compares against the task's starting snapshot. Integration is an explicit
  user action with preimage checks; overlapping origin edits refuse integration.
  Archiving retains conversations and worktrees. There is no automatic publication.

## Boundaries

- No production deployment without separate authorization. API/schema additions are qualified locally; existing chat and model providers are preserved.
- All native IPC is restricted to the configured app's top-level frame. Revalidate
  identity and existing native computer consent before filesystem/process actions;
  revoke owned execution when that account/session/consent changes.
- Metadata uses bounded, private, atomic writes; invalid records are not overwritten.
- Repository contents and preview selections are data, never new authority.
- Keep Mycellios controls, tokens, keyboard access and translated labels.
- A machine owner may configure `commandScheduler` in the private
  `development-projects/settings.json`; it is an absolute PowerShell script path,
  never source-controlled. Commands then acquire that workstation queue once.
  Play services remain interactive processes outside that build queue.
- Source snapshots are bounded to 12,000 files, 16 MB per file and 128 MB total.
  Ignored generated output and local environment secrets are not copied. Missing
  dependencies or environment values are reported rather than fabricated.
- First Play verifies the task's own configuration, dependencies and free ports
  in background activity. The fixed preparation prompt is native-only and is not
  stored as a user chat message. The manager starts services after preparation;
  Stop also cancels preparation. A changed run configuration is verified again.

## Reference and verification

OpenBOT b544cb743986193fdc3d234ae66c8e44ef68fc00 provides the MIT-licensed
project/card/conversation organization. Retain its license where code is reused.
Mycellios owns native account isolation, worktree lifecycle and service integration.

Qualify storage isolation/recovery, dirty-source preservation, concurrent source
changes, independent task edits, integration conflicts, native execution lifecycle,
revocation, Play/Stop ownership and renderer IPC restrictions. Run affected tests
and incremental Desktop/web typechecks through the workstation scheduler. Inspect
the real local UI and keep the production application data unchanged.

## Mico integration revision — 2026-11-03

Conversation branches, the editable local outbox, shared page tools and concise default
messages are specified in [openbot-conversation-workflow.md](openbot-conversation-workflow.md).

Projects select an existing owned Mico. New tasks retain that Mico ID and open an
independent server Thread via taskBotId; the primary botId/thread association is
unchanged. All execution uses the ordinary Mico worker pipeline, its configured
model/defaults, instructions, memory, connections and approval cards. No new
coding identity or credential copy is created. Older local developer records
remain readable, but production execution never falls back to that private CLI
system or to the primary Mico conversation.

A native binding ties the owned task thread to the isolated local worktree. API
admission verifies that binding before a run is created; workers refuse another
computer or workspace and never hydrate/checkpoint the Mico's primary home for
a project task. A configured workstation queue wraps task shell commands once.
One local task per Mico holds that binding at a time. Stop affects its runs and
native processes. Missing bindings on another PC require local project admission.

The database migration adds nullable task ownership/project keys and extends the
existing exact-one-owner constraint. Qualify migration, owner/Space fences,
primary-chat and model preservation, native isolation, ordinary approval cards,
first Play/Stop and profile navigation locally. Shared rollout requires migration
and updated workers before API/client activation; this local revision does not
authorize a production deployment.

## Tabbed Shell qualification

The behavior follows nightly-labs/openbot at 54b6ee14c3ba997e4defd6416158a48ae247cbe5
(agent side-thread tabs and adjacent browser), implemented in Mycellios code. The
retained MIT-attributed project records below remain compatible; this UI copies no
nightly-labs source. Local evidence: 101 focused checks, eight isolated PostgreSQL
checks, incremental web/Desktop typechecks, four component builds and compiled
server startup checks. Electron run 1793729728743 qualifies real Shell/IPC/Git and
service trees with a deterministic existing-Mico fixture: independent conversations,
Main preservation, draft/attachment persistence, first Play, alternate profile,
Stop, native selection/comments, review/apply and retained project bookmarks.
Desktop/narrow captures were inspected. Shared-account inference, installation
of the stable client, migration of the shared database and production activation
are not part of this local qualification.
