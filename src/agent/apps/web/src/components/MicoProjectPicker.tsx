import { useLingui } from "@lingui/react/macro";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Label,
} from "@rakazo/ui-web";
import { FolderGit2, Plus } from "lucide-react";
import { useState } from "react";
import type {
  DevelopmentProject,
  DevelopmentProjectsBridge,
  DevelopmentSnapshot,
} from "../../../../packages/contracts/src/development-projects";

/** Optional source binding. The + task action also works without choosing any folder. */
export function MicoProjectPicker({
  bridge,
  botId,
  botName,
  projects,
  selectedId,
  onSelect,
  onState,
}: {
  bridge: DevelopmentProjectsBridge;
  botId: string;
  botName: string;
  projects: DevelopmentProject[];
  selectedId?: string;
  onSelect(id: string): void;
  onState(state: DevelopmentSnapshot): void;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon-sm" aria-label={t`Project for new tasks`} />}
        >
          <FolderGit2 size={16} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {projects.map((project) => (
            <DropdownMenuItem
              key={project.id}
              aria-current={project.id === selectedId}
              onClick={() => onSelect(project.id)}
            >
              {project.name}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem
            onClick={() => {
              setName(botName);
              setPath("");
              setError("");
              setOpen(true);
            }}
          >
            <Plus size={14} />
            {t`Link local project`}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t`Local project`}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (busy) return;
              setBusy(true);
              setError("");
              void bridge
                .createProject({
                  name: name.trim(),
                  micoId: botId,
                  ...(path.trim() ? { path: path.trim() } : {}),
                })
                .then((state) => {
                  const project = state.projects
                    .filter((project) => project.micoId === botId && !project.archived)
                    .at(-1);
                  onState(state);
                  if (project) onSelect(project.id);
                  setOpen(false);
                })
                .catch((error: Error) => setError(error.message))
                .finally(() => setBusy(false));
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="mico-project-name">{t`Project name`}</Label>
              <Input
                id="mico-project-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                maxLength={120}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mico-project-path">{t`Local folder (optional)`}</Label>
              <div className="flex gap-2">
                <Input
                  id="mico-project-path"
                  value={path}
                  onChange={(event) => setPath(event.target.value)}
                  maxLength={4096}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    void bridge
                      .chooseDirectory()
                      .then((path) => {
                        if (path) setPath(path);
                      })
                      .catch((error: Error) => setError(error.message));
                  }}
                >{t`Browse`}</Button>
              </div>
              <p className="text-xs text-muted-foreground">{t`Leave empty to create a workspace on this computer. Existing tasks keep their project.`}</p>
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button disabled={busy || !name.trim()} type="submit">{t`Link project`}</Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
