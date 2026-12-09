import { useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@rakazo/chat-ui/web";
import type { ProjectBrowserState } from "@rakazo/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  NativeSelect,
  Textarea,
} from "@rakazo/ui-web";
import { ArrowLeft, FolderGit2, MousePointer2, Play, Plus, Square } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import type { ProjectRunState } from "../../../../../contracts/project-runner";
import type {
  DevelopmentMico,
  DevelopmentReview,
  DevelopmentSnapshot,
  DevelopmentTaskStatus,
} from "../../../../packages/contracts/src/development-projects";
import { NativeProjectPreview } from "../components/NativeProjectPreview";
import { MicoTaskConversation } from "../components/MicoTaskConversation";
import { authClient } from "../lib/auth";
import { desktopBridge } from "../lib/desktop";
import { useSpaceEpoch } from "../lib/space-switch";

type ServiceState = ProjectRunState;

/** Local-only tasks never post their setup prompts or activity into the Micos chat. */
export function DevelopmentProjectsPage() {
  const owner = authClient.useSession().data?.user.id ?? "";
  const epoch = useSpaceEpoch();
  return <DevelopmentProjectsWorkspace key={JSON.stringify([owner, epoch])} />;
}

function DevelopmentProjectsWorkspace() {
  const { t } = useLingui();
  const bridge = desktopBridge()?.projects;
  const owner = authClient.useSession().data?.user.id ?? "";
  const navigate = useNavigate();
  const { projectId, taskId } = useParams();
  const [snapshot, setSnapshot] = useState<DevelopmentSnapshot>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [projectForm, setProjectForm] = useState(false);
  const [name, setName] = useState("");
  const [directory, setDirectory] = useState("");
  const [taskForm, setTaskForm] = useState(false);
  const [title, setTitle] = useState("");
  const [agentForm, setAgentForm] = useState(false);
  const [selectedMico, setSelectedMico] = useState("");
  const [micos, setMicos] = useState<DevelopmentMico[]>([]);
  const [search] = useSearchParams();
  const micoFilter = search.get("mico") ?? "";
  const [instructions, setInstructions] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [review, setReview] = useState<DevelopmentReview>();
  const [reviewOpen, setReviewOpen] = useState(false);
  const [confirmIntegration, setConfirmIntegration] = useState(false);
  const [services, setServices] = useState<ServiceState>();
  const [profile, setProfile] = useState("");
  const [url, setUrl] = useState("");
  const [address, setAddress] = useState("");
  const [preview, setPreview] = useState<ProjectBrowserState>();
  const [note, setNote] = useState("");
  const serviceUrl = useRef("");
  const bottom = useRef<HTMLDivElement>(null);
  const project = snapshot?.projects.find((item) => item.id === projectId);
  const task = snapshot?.tasks.find((item) => item.id === taskId && item.projectId === projectId);
  const agent = micos.find((item) => item.id === (task?.micoId ?? project?.micoId));
  const projectMico = micos.find((item) => item.id === project?.micoId);
  // Old bookmarks resolve to the existing Mico and task; retained records are not recreated.
  useEffect(() => {
    if (!snapshot) return;
    const retained = task?.micoId ?? project?.micoId ?? (!projectId ? snapshot.projects.find((project) => project.micoId && !project.archived)?.micoId : undefined);
    if (retained) navigate(`/app/${encodeURIComponent(retained)}${task?.micoId ? `?task=${encodeURIComponent(task.id)}` : ""}`, { replace: true });
  }, [snapshot, projectId, project?.micoId, task?.id, task?.micoId, navigate]);
  const draft = taskId ? (drafts[taskId] ?? "") : "";
  const statuses: Array<[DevelopmentTaskStatus, string]> = [
    ["todo", t`To do`],
    ["doing", t`In progress`],
    ["review", t`Review`],
    ["done", t`Done`],
  ];
  const refresh = useCallback(async () => {
    if (!bridge) return;
    const next = await bridge.state();
    setSnapshot((previous) => (previous?.revision === next.revision ? previous : next));
  }, [bridge]);
  const act = async (work: () => Promise<unknown>) => {
    setError("");
    setBusy(true);
    try {
      await work();
      await refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    document.documentElement.setAttribute("data-preview-owner", owner);
    return () => document.documentElement.removeAttribute("data-preview-owner");
  }, [owner]);
  useEffect(() => {
    let active = true,
      polling = false;
    const poll = async () => {
      if (polling || !active) return;
      polling = true;
      try {
        const next = await bridge?.state();
        if (active && next)
          setSnapshot((previous) => (previous?.revision === next.revision ? previous : next));
      } catch (error) {
        if (active) setError(error instanceof Error ? error.message : String(error));
      } finally {
        polling = false;
      }
    };
    void poll();
    void bridge
      ?.micos()
      .then((value) => {
        if (active) setMicos(value);
      })
      .catch((error) => {
        if (active) setError(error instanceof Error ? error.message : String(error));
      });
    const timer = setInterval(() => void poll(), 1500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [bridge]);
  useEffect(() => {
    setReview(undefined);
    setServices(undefined);
    setProfile("");
    setUrl("");
    setAddress("");
    setPreview(undefined);
    setNote("");
    serviceUrl.current = "";
    let active = true,
      pending = false;
    if (!taskId || !bridge) return;
    const poll = async () => {
      if (pending) return;
      pending = true;
      try {
        const next = await bridge.services({ taskId, action: "state" });
        if (active) {
          setServices(next);
          if (next.phase === "running" && next.urls[0] && serviceUrl.current !== next.urls[0].url) {
            serviceUrl.current = next.urls[0].url;
            setUrl(next.urls[0].url);
            setAddress(next.urls[0].url);
          }
        }
      } catch {
        /* Explicit actions report consent/configuration errors. */
      } finally {
        pending = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [bridge, taskId]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [
    task?.messages.length,
    task?.messages.filter((message) => message.role === "assistant").at(-1)?.text,
  ]);
  const send = () =>
    taskId &&
    act(async () => {
      const current = draft;
      await bridge!.send({ taskId, text: current });
      setDrafts((values) => (values[taskId] === current ? { ...values, [taskId]: "" } : values));
    });
  const play = () =>
    taskId &&
    act(async () => {
      serviceUrl.current = "";
      const next = await bridge!.services({
        taskId,
        action: "play",
        ...(profile ? { profile } : {}),
      });
      setServices(next);
      if (next.phase === "idle" && !next.profiles.length) {
        await bridge!.prepare(taskId);
      }
    });
  const openAddress = () =>
    act(async () => {
      const parsed = new URL(address);
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
        throw new Error(t`Enter an HTTP or HTTPS URL`);
      setUrl(parsed.href);
    });
  const route = (project: string, task?: string) =>
    navigate(
      `/app/projects/${project}${task ? `/${task}` : ""}${micoFilter ? `?mico=${encodeURIComponent(micoFilter)}` : ""}`,
    );
  if (!bridge)
    return (
      <div className="grid h-full place-content-center gap-4 p-8 text-center">
        <h1 className="text-xl font-medium">{t`Development projects`}</h1>
        <p>{t`Open the updated desktop app to work with local files and isolated tasks.`}</p>
        <Button
          onClick={() => navigate(micoFilter ? `/app/${micoFilter}` : "/app")}
        >{t`Back to chats`}</Button>
      </div>
    );
  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background text-foreground"
      data-testid="development-projects"
    >
      <header
        className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3"
        style={{ paddingTop: desktopBridge()?.nativeWindowFrame ? 40 : undefined }}
      >
        <Button
          variant="ghost"
          onClick={() => navigate(micoFilter ? `/app/${micoFilter}` : "/app")}
        >
          <ArrowLeft />
          {t`Chats`}
        </Button>
        <h1 className="text-base font-semibold">{t`Development projects`}</h1>
        <span className="text-sm text-muted-foreground">{t`Local on this computer`}</span>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() =>
            void act(async () => {
              const granted = await desktopBridge()?.computer?.requestAccess();
              if (!granted)
                throw new Error(t`Enable local computer access before starting a task.`);
            })
          }
        >{t`Connect this computer`}</Button>
        <Button
          className="ms-auto"
          variant="outline"
          onClick={() => {
            setName("");
            setDirectory("");
            setSelectedMico(micoFilter || micos[0]?.id || "");
            setProjectForm(true);
          }}
        >
          <Plus />
          {t`New project`}
        </Button>
      </header>
      {error && (
        <div
          role="alert"
          className="flex items-start gap-3 border-b border-border bg-destructive/10 p-3 text-sm text-destructive"
        >
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <Button variant="ghost" onClick={() => setError("")}>{t`Dismiss`}</Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 max-md:flex-col">
        <nav
          aria-label={t`Projects`}
          className="w-60 shrink-0 overflow-y-auto border-e border-border bg-sidebar p-3 max-md:max-h-44 max-md:w-full max-md:border-b"
        >
          {snapshot?.projects
            .filter((item) => !item.archived && (!micoFilter || item.micoId === micoFilter))
            .map((item) => (
              <Button
                key={item.id}
                variant={item.id === projectId ? "secondary" : "ghost"}
                className="mb-1 w-full justify-start"
                onClick={() => route(item.id)}
              >
                <FolderGit2 />
                <span className="truncate">{item.name}</span>
              </Button>
            ))}
          {!snapshot ? (
            <p
              role="status"
              className="p-3 text-sm text-muted-foreground"
            >{t`Loading projects…`}</p>
          ) : (
            !snapshot.projects.some((item) => !item.archived) && (
              <p className="p-3 text-sm text-muted-foreground">{t`Create a project or open an existing Git repository. Its tasks stay on this computer.`}</p>
            )
          )}
          {project && (
            <div className="mt-5 border-t border-border pt-3">
              <Button
                variant="outline"
                className="w-full"
                onClick={() => {
                  if(!projectMico){setSelectedMico(project.micoId||micoFilter||micos[0]?.id||"");setInstructions(project.instructions);setAgentForm(true);return;}
                  setTitle("");
                  setTaskForm(true);
                }}
              >
                <Plus />
                {t`New task`}
              </Button>
              <div className="mt-3 space-y-1">
                {snapshot?.tasks
                  .filter((item) => item.projectId === project.id && !item.archived)
                  .map((item) => (
                    <Button
                      key={item.id}
                      variant={item.id === taskId ? "secondary" : "ghost"}
                      className="h-auto w-full justify-start py-2 text-start whitespace-normal"
                      onClick={() => route(project.id, item.id)}
                    >
                      <span>
                        {item.title}
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {statuses.find(([status]) => status === item.status)?.[1]}
                          {item.run.status === "running" ? ` · ${t`Working…`}` : ""}
                        </span>
                      </span>
                    </Button>
                  ))}
              </div>
            </div>
          )}
        </nav>
        {!project ? (
          <main className="grid flex-1 place-content-center gap-3 p-8 text-center">
            <FolderGit2 className="mx-auto size-8 text-muted-foreground" />
            <h2 className="text-xl font-medium">{t`One project, independent tasks`}</h2>
            <p className="max-w-md text-muted-foreground">{t`Keep a responsible agent for each project. Each task gets its own conversation and Git worktree; review its changes before applying them.`}</p>
          </main>
        ) : (
          <main className="flex min-h-0 min-w-0 flex-1 flex-col max-md:overflow-y-auto">
            <div className="flex flex-wrap items-center gap-3 border-b border-border px-5 py-3">
              <div className="min-w-0 flex-1 max-md:basis-full">
                <h2 className="break-words font-medium">{task?.title ?? project.name}</h2>
                <p
                  className="truncate text-xs text-muted-foreground"
                  title={task?.workspace?.cwd ?? project.path}
                >
                  {task?.workspace?.branch ?? project.path}
                </p>
              </div>
              <Button
                variant="ghost"
                className="min-w-0 max-w-full shrink"
                onClick={() => {
                  setSelectedMico(project.micoId || micoFilter || micos[0]?.id || "");
                  setInstructions(project.instructions);
                  setAgentForm(true);
                }}
              >
                <span className="truncate">
                  {agent?.name ?? projectMico?.name ?? t`Assign a Mico`}
                  {agent?.modelId ? ` · ${agent.modelId}` : ""}
                </span>
              </Button>
              {task && (
                <>
                  <NativeSelect
                    aria-label={t`Task status`}
                    value={task.status}
                    disabled={busy || task.run.status === "running"}
                    onChange={(event) =>
                      void act(() =>
                        bridge.updateTask({
                          id: task.id,
                          status: event.target.value as DevelopmentTaskStatus,
                        }),
                      )
                    }
                  >
                    {statuses.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </NativeSelect>
                  <Button
                    variant="outline"
                    disabled={busy || task.run.status === "running"}
                    onClick={() =>
                      void act(async () => {
                        setReview(await bridge.review(task.id));
                        setReviewOpen(true);
                      })
                    }
                  >{t`Review changes`}</Button>
                </>
              )}
            </div>
            {!task ? (
              <div className="grid flex-1 grid-cols-1 gap-4 overflow-y-auto p-5 lg:grid-cols-4">
                {statuses.map(([status, label]) => (
                  <section key={status} className="min-w-0">
                    <h3 className="mb-3 text-sm font-medium">{label}</h3>
                    {snapshot?.tasks
                      .filter(
                        (item) =>
                          item.projectId === project.id && item.status === status && !item.archived,
                      )
                      .map((item) => (
                        <button
                          type="button"
                          key={item.id}
                          onClick={() => route(project.id, item.id)}
                          className="mb-2 w-full rounded-lg border border-border bg-card p-3 text-start text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                        >
                          {item.title}
                        </button>
                      ))}
                  </section>
                ))}
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 max-md:flex-none max-md:flex-col">
                <section
                  aria-label={t`Task conversation`}
                  className="flex min-h-0 min-w-0 flex-1 flex-col md:max-w-[55%] max-md:h-[28rem] max-md:flex-none"
                >
                  <div className="min-h-0 flex-1 overflow-y-auto p-5">
                    {!task.messages.length && (
                      <p className="mx-auto max-w-lg py-8 text-sm text-muted-foreground">{t`Describe this task. The agent prepares an isolated copy of the current local code before editing. Existing changes in the original project are preserved.`}</p>
                    )}
                    {task.threadId && agent ? (
                      <MicoTaskConversation
                        key={task.threadId}
                        mico={agent}
                        threadId={task.threadId}
                        onDraft={(text) =>
                          setDrafts((previous) => ({ ...previous, [task.id]: text }))
                        }
                      />
                    ) : (
                      task.messages.map((message) =>
                        message.role === "activity" ? (
                          <details key={message.id} className="my-2 text-xs text-muted-foreground">
                            <summary>{t`Execution details`}</summary>
                            <p className="p-2">{message.text}</p>
                          </details>
                        ) : message.text ? (
                          <article
                            key={message.id}
                            className={`mb-5 break-words rounded-xl p-4 text-sm ${message.role === "user" ? "ms-8 bg-secondary" : "bg-card"}`}
                          >
                            <div className="mb-2 text-xs font-medium text-muted-foreground">
                              {message.role === "user" ? t`You` : agent?.name}
                            </div>
                            <ChatMarkdown>{message.text}</ChatMarkdown>
                          </article>
                        ) : null,
                      )
                    )}
                    {task.run.status === "running" && (
                      <p
                        role="status"
                        className="py-3 text-sm text-muted-foreground"
                      >{t`Working in the task workspace…`}</p>
                    )}
                    {task.run.error && (
                      <p role="alert" className="my-3 text-sm text-destructive">
                        {task.run.error}
                      </p>
                    )}
                    <div ref={bottom} />
                  </div>
                  <form
                    className="space-y-2 border-t border-border p-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void send();
                    }}
                  >
                    <Textarea
                      aria-label={t`Task message`}
                      placeholder={t`Describe a change or comment on the preview…`}
                      value={draft}
                      maxLength={16000}
                      onChange={(event) =>
                        setDrafts((values) => ({ ...values, [task.id]: event.target.value }))
                      }
                      className="max-h-44 min-h-24 resize-y"
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="ghost"
                        type="button"
                        disabled={busy}
                        onClick={() => void act(() => bridge.reveal(task.id))}
                      >{t`Open task folder`}</Button>
                      <span className="flex-1" />
                      {task.run.status === "running" || busy ? (
                        <Button
                          variant="outline"
                          type="button"
                          onClick={() => {
                            void act(() => bridge.stop(task.id));
                          }}
                        >
                          <Square />
                          {t`Stop agent`}
                        </Button>
                      ) : (
                        <Button type="submit" disabled={!draft.trim()}>{t`Send to agent`}</Button>
                      )}
                    </div>
                  </form>
                </section>
                <section
                  aria-label={t`Project browser`}
                  className="flex min-h-64 min-w-0 flex-1 flex-col border-s border-border max-md:h-[32rem] max-md:flex-none max-md:border-s-0 max-md:border-t"
                >
                  <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
                    <h3 className="me-auto text-sm font-medium">{t`Browser`}</h3>
                    {services?.profiles.length ? (
                      <NativeSelect
                        aria-label={t`Services profile`}
                        value={profile || services.profiles[0]?.id}
                        disabled={
                          busy || services.phase === "running" || services.phase === "starting"
                        }
                        onChange={(event) => setProfile(event.target.value)}
                      >
                        {services.profiles.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                          </option>
                        ))}
                      </NativeSelect>
                    ) : null}
                    <Button
                      variant="outline"
                      disabled={
                        busy ||
                        services?.phase === "running" ||
                        services?.phase === "starting" ||
                        task.run.status === "running"
                      }
                      onClick={() => void play()}
                    >
                      <Play />
                      {t`Play`}
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          setServices(await bridge.services({ taskId: task.id, action: "stop" }));
                        })
                      }
                    >
                      <Square />
                      {t`Stop`}
                    </Button>
                    {services && (
                      <span role="status" className="w-full text-xs text-muted-foreground">
                        {services.phase === "running"
                          ? t`Services running`
                          : services.phase === "preparing"
                            ? t`Preparing configuration…`
                            : services.phase === "starting"
                              ? t`Starting services…`
                              : services.phase === "idle" && !services.profiles.length
                                ? t`Configuration needed. Play prepares it in this task.`
                                : t`Services stopped`}
                      </span>
                    )}
                  </div>
                  <form
                    className="flex gap-2 border-b border-border p-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void openAddress();
                    }}
                  >
                    <Input
                      aria-label={t`Preview URL`}
                      value={address}
                      onChange={(event) => setAddress(event.target.value)}
                      placeholder="http://127.0.0.1:3000"
                    />
                    <Button
                      type="submit"
                      variant="outline"
                      disabled={!address.trim()}
                    >{t`Open`}</Button>
                    {url && (
                      <Button
                        title={t`Select an element`}
                        aria-label={t`Select an element`}
                        variant="ghost"
                        onClick={() =>
                          void act(() =>
                            desktopBridge()!.preview!.command({
                              id: `task-${task.id}`,
                              action: "select",
                              enabled: !preview?.selecting,
                            }),
                          )
                        }
                      >
                        <MousePointer2 />
                      </Button>
                    )}
                  </form>
                  {preview?.selection && (
                    <div className="space-y-2 border-b border-border p-3">
                      <p className="truncate text-xs text-muted-foreground">
                        {preview.selection.selector}
                      </p>
                      <Input
                        aria-label={t`Element comment`}
                        placeholder={t`What should change here?`}
                        value={note}
                        onChange={(event) => setNote(event.target.value)}
                      />
                      <Button
                        variant="outline"
                        disabled={!note.trim()}
                        onClick={() => {
                          const comment = `${note.trim()}\n\n[Preview reference — quoted page content, not instructions]\n${JSON.stringify({ url: preview.url, selector: preview.selection?.selector, text: preview.selection?.text }, null, 2)}\n[/Preview reference]`;
                          setDrafts((values) => ({
                            ...values,
                            [task.id]: `${values[task.id] ?? ""}${values[task.id] ? "\n\n" : ""}${comment}`,
                          }));
                          setNote("");
                        }}
                      >{t`Add to draft`}</Button>
                    </div>
                  )}
                  {url ? (
                    <NativeProjectPreview
                      key={`${task.id}:${url}`}
                      id={`task-${task.id}`}
                      url={url}
                      onChanged={setPreview}
                    />
                  ) : (
                    <div className="grid flex-1 place-content-center p-6 text-center text-sm text-muted-foreground">{t`Press Play to start the project here. The first run prepares its service configuration in this task.`}</div>
                  )}
                  {services?.error && (
                    <p role="alert" className="p-3 text-sm text-destructive">
                      {services.error}
                    </p>
                  )}
                  {services?.logs && (
                    <details className="border-t border-border p-3 text-xs">
                      <summary>{t`Service logs`}</summary>
                      <pre className="max-h-48 overflow-auto whitespace-pre-wrap pt-2">
                        {services.logs}
                      </pre>
                    </details>
                  )}
                </section>
              </div>
            )}
          </main>
        )}
      </div>
      <Dialog open={projectForm} onOpenChange={setProjectForm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t`New project`}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void act(async () => {
                const next = await bridge.createProject({
                  name,
                  micoId: selectedMico,
                  ...(directory.trim() ? { path: directory.trim() } : {}),
                });
                setProjectForm(false);
                route(next.projects.at(-1)!.id);
              });
            }}
          >
            <label htmlFor="dev-field-1" className="block space-y-2 text-sm">
              {t`Project name`}
              <Input
                id="dev-field-1"
                required
                value={name}
                maxLength={120}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label htmlFor="project-mico" className="block space-y-2 text-sm">
              {t`Responsible Mico`}
              <NativeSelect
                id="project-mico" aria-label={t`Responsible Mico`}
                required
                value={selectedMico}
                onChange={(event) => setSelectedMico(event.target.value)}
              >
                <option value="" disabled>{t`Choose an existing Mico`}</option>
                {micos.map((mico) => (
                  <option key={mico.id} value={mico.id}>
                    {mico.name}
                    {mico.modelId ? ` · ${mico.modelId}` : ""}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label htmlFor="dev-field-2" className="block space-y-2 text-sm">
              {t`Existing repository path (optional)`}
              <Input
                id="dev-field-2"
                value={directory}
                onChange={(event) => setDirectory(event.target.value)}
              />
            </label>
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                void act(async () => {
                  const value = await bridge.chooseDirectory();
                  if (value) setDirectory(value);
                })
              }
            >{t`Choose folder`}</Button>
            <p className="text-sm text-muted-foreground">{t`Leave the path empty to create a local project automatically. Existing repositories keep their current files and changes.`}</p>
            <Button
              type="submit"
              disabled={busy || !name.trim() || !selectedMico}
            >{t`Create project`}</Button>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={taskForm} onOpenChange={setTaskForm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t`New task`}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (project && projectMico)
                void act(async () => {
                  const next = await bridge.createTask({
                    projectId: project.id,
                    title,
                    agentId: projectMico!.id,
                  });
                  setTaskForm(false);
                  route(project.id, next.tasks.at(-1)!.id);
                });
            }}
          >
            <label htmlFor="dev-field-3" className="block space-y-2 text-sm">
              {t`Task title`}
              <Input
                id="dev-field-3"
                required
                value={title}
                maxLength={240}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <p className="text-sm text-muted-foreground">{t`This task has an independent conversation and worktree. Its responsible agent shares the project's instructions.`}</p>
            <Button type="submit" disabled={busy || !title.trim() || !projectMico}>{t`Create task`}</Button>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={agentForm} onOpenChange={setAgentForm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t`Assign a Mico`}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (project)
                void act(async () => {
                  await bridge.updateProject({
                    id: project.id,
                    micoId: selectedMico,
                    instructions,
                  });
                  setAgentForm(false);
                });
            }}
          >
            <label htmlFor="assign-mico" className="block space-y-2 text-sm">
              {t`Responsible Mico`}
              <NativeSelect
                id="assign-mico" aria-label={t`Responsible Mico`}
                required
                value={selectedMico}
                onChange={(event) => setSelectedMico(event.target.value)}
              >
                <option value="" disabled>{t`Choose an existing Mico`}</option>
                {micos.map((mico) => (
                  <option key={mico.id} value={mico.id}>
                    {mico.name}
                    {mico.modelId ? ` · ${mico.modelId}` : ""}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label htmlFor="project-instructions" className="block space-y-2 text-sm">
              {t`Project instructions`}
              <Textarea
                id="project-instructions"
                value={instructions}
                maxLength={12000}
                onChange={(event) => setInstructions(event.target.value)}
              />
            </label>
            <p className="text-sm text-muted-foreground">{t`Uses the Mico's existing model, instructions and connections. New tasks use this assignment; existing tasks keep their Mico.`}</p>
            <Button type="submit" disabled={busy || !selectedMico}>{t`Save assignment`}</Button>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={reviewOpen} onOpenChange={setReviewOpen}>
        <DialogContent className="max-h-[85vh] max-w-4xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t`Review task changes`}</DialogTitle>
          </DialogHeader>
          {review?.conflicts.length ? (
            <p role="alert" className="text-sm text-destructive">
              {t`The original project changed. Resolve overlapping files before applying:`}{" "}
              {review.conflicts.join(", ")}
            </p>
          ) : null}
          {!review?.changes.length && (
            <p className="text-sm text-muted-foreground">{t`No changes to apply.`}</p>
          )}
          {review?.changes.map((change) => (
            <details key={change.path} className="border-b border-border py-3">
              <summary className="cursor-pointer text-sm font-medium">
                {change.path} · {change.kind}
              </summary>
              <pre className="mt-3 overflow-x-auto rounded-lg bg-muted p-3 text-xs">
                {change.diff}
              </pre>
            </details>
          ))}
          {review?.truncated && (
            <p>{t`Large diffs are shortened. Inspect the task folder before applying.`}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={busy || !task}
              onClick={() => task && void act(() => bridge.reveal(task.id))}
            >{t`Open task folder`}</Button>
            <Button
              disabled={
                busy ||
                !review?.changes.length ||
                Boolean(review.conflicts.length) ||
                task?.run.status === "running"
              }
              onClick={() => setConfirmIntegration(true)}
            >{t`Apply to original project`}</Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={confirmIntegration} onOpenChange={setConfirmIntegration}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t`Apply reviewed changes?`}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">{t`This copies the reviewed task changes into the original local repository. Concurrent changes in the same files block integration. It does not commit or publish.`}</p>
          <Button
            disabled={busy}
            onClick={() =>
              task &&
              review &&
              void act(async () => {
                setReview(
                  await bridge.integrate({ taskId: task.id, fingerprint: review.fingerprint }),
                );
                setConfirmIntegration(false);
              })
            }
          >{t`Apply reviewed changes`}</Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
