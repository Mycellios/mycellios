import { useLingui } from "@lingui/react/macro";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
} from "@rakazo/ui-web";
import { Archive, ChevronDown, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  DevelopmentSnapshot,
  DevelopmentTask,
} from "../../../../packages/contracts/src/development-projects";
import { desktopBridge } from "../lib/desktop";
import {
  micoProjects,
  micoTasks,
  readClosedTaskTabs,
  taskProject,
  taskTabsKey,
} from "../lib/mico-task-tabs";
import { MicoProjectPicker } from "./MicoProjectPicker";

export function useMicoTaskTabs(owner: string, space: string | null, botId?: string) {
  const bridge = desktopBridge()?.projects;
  const [snapshot, setSnapshot] = useState<DevelopmentSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const epoch = useRef(0);
  useEffect(() => {
    const generation = ++epoch.current;
    setSnapshot(null);
    setError("");
    if (!bridge || !botId) return;
    let reading = false;
    const refresh = async () => {
      if (reading) return;
      reading = true;
      try {
        const next = await bridge.state();
        if (epoch.current === generation) {
          setSnapshot(next);
          setError("");
        }
      } catch (error) {
        if (epoch.current === generation)
          setError(error instanceof Error ? error.message : String(error));
      } finally {
        reading = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 1500);
    return () => {
      ++epoch.current;
      clearInterval(timer);
    };
  }, [bridge, botId, owner, space]);
  return {
    bridge,
    snapshot,
    error,
    setError,
    busy,
    setBusy,
    setSnapshot,
    tasks: botId ? micoTasks(snapshot, botId) : [],
    projects: botId ? micoProjects(snapshot, botId) : [],
  };
}

export function MicoTaskTabs({
  botId,
  botName,
  owner,
  space,
  selected,
  onSelect,
  state,
}: {
  botId: string;
  botName: string;
  owner: string;
  space: string | null;
  selected: string | null;
  onSelect(id: string | null): void;
  state: ReturnType<typeof useMicoTaskTabs>;
}) {
  const { t } = useLingui();
  const { bridge, snapshot, tasks, projects, setSnapshot, busy, setBusy, setError } = state;
  const key = taskTabsKey(owner, space, botId);
  const [closed, setClosed] = useState(() => readClosedTaskTabs(key));
  const [rename, setRename] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [projectId, setProjectId] = useState(() => {
    try {
      return localStorage.getItem(`${key}:project`) ?? "";
    } catch {
      return "";
    }
  });
  useEffect(() => {
    setClosed(readClosedTaskTabs(key));
    setRename(null);
  }, [key]);
  const remember = (next: string[]) => {
    setClosed(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Session tabs still work. */
    }
  };
  const open = async (task: DevelopmentTask) => {
    try {
      if (task.archived) setSnapshot(await bridge!.updateTask({ id: task.id, archived: false }));
      remember(closed.filter((id) => id !== task.id));
      onSelect(task.id);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  };
  const create = async () => {
    if (!bridge || busy) return;
    setBusy(true);
    setError("");
    try {
      let next = await bridge.state();
      let project =
        micoProjects(next, botId).find((project) => project.id === projectId) ??
        taskProject(
          tasks.find((task) => task.id === selected),
          projects,
        ) ??
        micoProjects(next, botId)[0];
      if (!project) {
        next = await bridge.createProject({ name: botName, micoId: botId });
        project = micoProjects(next, botId).at(-1);
      }
      if (!project) throw new Error(t`Could not prepare the local workspace.`);
      const previous = new Set(next.tasks.map((task) => task.id));
      next = await bridge.createTask({ projectId: project.id, title: t`New task`, agentId: "" });
      const task = next.tasks.find((task) => !previous.has(task.id) && task.micoId === botId);
      if (!task) throw new Error(t`Could not create the task.`);
      setSnapshot(next);
      remember(closed.filter((id) => id !== task.id));
      onSelect(task.id);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  const visible = tasks.filter(
    (task) => !task.archived && (!closed.includes(task.id) || task.id === selected),
  );
  return (
    <div
      className="flex min-w-0 items-center gap-1 border-b border-border px-3 pt-16 pb-2"
      data-testid="mico-task-tabs"
    >
      <div
        role="tablist"
        aria-label={t`Mico conversations`}
        className="flex min-w-0 flex-1 gap-1 overflow-x-auto"
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
          const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? tabs.length - 1
                : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
          event.preventDefault();
          tabs[next]?.focus();
          tabs[next]?.click();
        }}
      >
        <Button
          role="tab"
          aria-selected={!selected}
          aria-controls="mico-conversation-panel"
          tabIndex={!selected ? 0 : -1}
          variant={!selected ? "secondary" : "ghost"}
          onClick={() => onSelect(null)}
        >{t`Main`}</Button>
        {visible.map((task) => (
          <div key={task.id} className="flex shrink-0 items-center rounded-md bg-muted/30">
            {rename === task.id ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void bridge!
                    .updateTask({ id: task.id, title })
                    .then(setSnapshot)
                    .then(() => setRename(null))
                    .catch((error: Error) => setError(error.message));
                }}
              >
                <Input
                  autoFocus
                  aria-label={t`Task name`}
                  value={title}
                  maxLength={240}
                  onChange={(event) => setTitle(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setRename(null);
                  }}
                  className="h-8 w-44"
                />
              </form>
            ) : (
              <Button
                role="tab"
                aria-selected={selected === task.id}
                aria-controls="mico-conversation-panel"
                tabIndex={selected === task.id ? 0 : -1}
                variant={selected === task.id ? "secondary" : "ghost"}
                className="max-w-48"
                title={task.title}
                onClick={() => onSelect(task.id)}
                onDoubleClick={() => {
                  setTitle(task.title);
                  setRename(task.id);
                }}
              >
                {task.run.status === "running" && !task.run.background && (
                  <span
                    role="img"
                    aria-label={t`Working`}
                    className="size-1.5 shrink-0 rounded-full bg-primary"
                  />
                )}
                <span className="truncate">{task.title}</span>
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t`Close tab: ${task.title}`}
              onClick={() => {
                remember([...closed, task.id]);
                if (selected === task.id) onSelect(null);
              }}
            >
              <X size={13} />
            </Button>
          </div>
        ))}
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={busy || !snapshot}
        aria-label={t`New task`}
        onClick={() => void create()}
      >
        <Plus size={16} />
      </Button>
      {bridge && (
        <MicoProjectPicker
          bridge={bridge}
          botId={botId}
          botName={botName}
          projects={projects}
          selectedId={projectId || projects[0]?.id}
          onState={setSnapshot}
          onSelect={(id) => {
            setProjectId(id);
            try {
              localStorage.setItem(`${key}:project`, id);
            } catch {
              /* Session selection remains valid. */
            }
          }}
        />
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon-sm" aria-label={t`All conversations`} />}
        >
          <ChevronDown size={16} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {tasks.map((task) => (
            <DropdownMenuItem key={task.id} onClick={() => void open(task)}>
              {task.archived && <Archive size={14} />}
              <span className="max-w-64 truncate">{task.title}</span>
            </DropdownMenuItem>
          ))}
          {selected && (
            <DropdownMenuItem
              onClick={() => {
                const task = tasks.find((task) => task.id === selected);
                if (task) {
                  setTitle(task.title);
                  setRename(task.id);
                }
              }}
            >{t`Rename task`}</DropdownMenuItem>
          )}
          {selected && (
            <DropdownMenuItem
              disabled={tasks.find((task) => task.id === selected)?.run.status === "running"}
              onClick={() => {
                void bridge!
                  .updateTask({ id: selected, archived: true })
                  .then((next) => {
                    setSnapshot(next);
                    onSelect(null);
                  })
                  .catch((error: Error) => setError(error.message));
              }}
            >
              <Archive size={14} />
              {t`Archive task`}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
