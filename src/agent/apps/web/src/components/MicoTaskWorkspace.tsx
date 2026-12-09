import { useLingui } from "@lingui/react/macro";
import type { ThreadMessage, ThreadSnapshot } from "@rakazo/contracts";
import { ATTACHMENT_MAX_COUNT } from "@rakazo/contracts";
import { inferAttachmentMimeType, isRunWorking } from "@rakazo/core";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle } from "@rakazo/ui-web";
import { FolderGit2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type {
  DevelopmentMico,
  DevelopmentProject,
  DevelopmentProjectsBridge,
  DevelopmentReview,
  DevelopmentSnapshot,
  DevelopmentTask,
} from "../../../../packages/contracts/src/development-projects";
import { readFileAsBase64, revokePendingAttachmentPreviews } from "../lib/pending-attachments";
import { ReviewWorkspaceProvider, useReviewWorkspace } from "../lib/review-workspace";
import { createSpaceRpc, selectedSpaceId } from "../lib/rpc";
import type { PendingAttachment } from "../pages/shell/chat-shared";
import { Composer } from "../pages/shell/composer";
import { MicoTaskBrowser } from "./MicoTaskBrowser";
import { MicoTaskConversation } from "./MicoTaskConversation";
import { ConversationQueue } from "./ConversationQueue";
import { useConversationQueue } from "../lib/use-conversation-queue";

type MicoTaskWorkspaceProps = {
  mico: DevelopmentMico;
  task: DevelopmentTask;
  project: DevelopmentProject;
  bridge: DevelopmentProjectsBridge;
  owner: string;
  browserOpen: boolean;
  enterToSend: boolean;
  previewRequest?: { id: number; url: string };
  onBrowserClose(): void;
  onState(state: DevelopmentSnapshot): void;
  onSettings(): void;
  onBranch?(message: ThreadMessage, threadId: string): void;
  attachments: PendingAttachment[];
  onAttachments(value: PendingAttachment[]): void;
};
export function MicoTaskWorkspace(props: MicoTaskWorkspaceProps) {
  return (
    <ReviewWorkspaceProvider
      scope={JSON.stringify([props.owner, selectedSpaceId(), props.mico.id, props.task.id])}
    >
      <MicoTaskWorkspaceContent {...props} />
    </ReviewWorkspaceProvider>
  );
}
function MicoTaskWorkspaceContent({
  mico,
  task,
  project,
  bridge,
  owner,
  browserOpen,
  enterToSend,
  previewRequest,
  onBrowserClose,
  onState,
  onSettings,
  onBranch,
  attachments,
  onAttachments,
}: MicoTaskWorkspaceProps) {
  const { t } = useLingui();
  const [rpc] = useState(() => createSpaceRpc(selectedSpaceId()));
  const review = useReviewWorkspace();
  const [threadId, setThreadId] = useState<string>();
  const navigate = useNavigate();
  const [branchSource,setBranchSource] = useState<{messageId:string;taskKey:string|null}>();
  useEffect(() => {
    if (!threadId) return;
    document.documentElement.setAttribute("data-preview-thread", threadId);
    return () => { if (document.documentElement.getAttribute("data-preview-thread") === threadId) document.documentElement.removeAttribute("data-preview-thread"); };
  }, [threadId]);
  const [thread, setThread] = useState<ThreadSnapshot>();
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(0);
  const [sending, setSending] = useState(false);
  const [reply, setReply] = useState<ThreadMessage | null>(null);
  const [quote, setQuote] = useState<string | null>(null);
  const [changes, setChanges] = useState<DevelopmentReview | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const current = useRef(true);
  const draftKey = `mico-task:${JSON.stringify([location.origin, owner, selectedSpaceId(), mico.id, task.id])}`;
  useEffect(() => {
    current.current = true;
    let active = true;
    setError("");
    setThreadId(undefined);
    void rpc.development
      .open({ botId: mico.id, projectKey: project.id, taskKey: task.id, title: task.title })
      .then((result) => {
        if (task.threadId && task.threadId !== result.threadId)
          throw new Error(t`The server did not confirm this task conversation.`);
        if (active) { setThreadId(result.threadId); setBranchSource(result.branchSource); }
      })
      .catch((error: Error) => {
        if (active) setError(error.message);
      });
    return () => {
      active = false;
      current.current = false;
    };
  }, [rpc, mico.id, project.id, task.id, opening]);
  const appendDraft = (text: string) => {
    review?.comment(text);
  };
  const target = useMemo(
    () => ({ botId: mico.id, ...(threadId ? { taskThreadId: threadId } : {}) }),
    [mico.id, threadId],
  );
  const running =
    (task.run.status === "running" && !task.run.background) ||
    Boolean(thread?.activeRuns?.some((run) => isRunWorking(run.status)));
  const messageQueue = useConversationQueue({
    scope: threadId ? JSON.stringify([location.origin,owner,selectedSpaceId(),mico.id,threadId]) : null,
    canDispatch: async () => {
      if (!threadId || !current.current) return false;
      await rpc.development.capabilities();
      const local = await bridge.state();
      if (local.tasks.some((item) => item.micoId === mico.id && item.run.status === "running")) return false;
      const fresh = await rpc.threads.get({botId:mico.id,taskThreadId:threadId});
      return fresh.threadId === threadId && !fresh.activeRuns?.length;
    },
    dispatch: async (payload) => {
      if (!threadId || !current.current) throw new Error("Conversation changed.");
      const next = await bridge.send({taskId:task.id,...payload,text:payload.text ?? "",queueOnlyWhenIdle:true});
      if (current.current) onState(next);
    },
  });
  const send = async (text: string, clientNonce: string) => {
    if (!threadId || sending) return false;
    setSending(true);
    setError("");
    try {
      const artifactIds: string[] = [];
      for (const pending of attachments) {
        const mimeType = inferAttachmentMimeType(pending.file.name, pending.file.type);
        if (!mimeType) throw new Error(t`Unsupported file type: ${pending.file.name}`);
        const artifact = await rpc.artifacts.create({
          ...target,
          name: pending.file.name,
          mimeType,
          contentBase64: await readFileAsBase64(pending.file),
        });
        artifactIds.push(artifact.id);
      }
      if (!task.messages.length && text.trim() && task.title === t`New task`)
        await bridge.updateTask({ id: task.id, title: text.trim().split("\n")[0]!.slice(0, 100) });
      await messageQueue.enqueue({
        text,
        clientNonce,
        ...(artifactIds.length ? { artifactIds } : {}),
        ...(reply ? { replyToMessageId: reply.id, ...(quote ? { replyQuote: quote } : {}) } : {}),
      });
      if (current.current) {
        setReply(null);
        setQuote(null);
      }
      revokePendingAttachmentPreviews(attachments);
      onAttachments([]);
      return true;
    } catch (error) {
      if (current.current) setError(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      if (current.current) setSending(false);
    }
  };
  return (
    <div
      id="mico-conversation-panel"
      role="tabpanel"
      aria-label={task.title}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      data-testid="mico-task-workspace"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-sm">
        <FolderGit2 size={15} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate" title={project.path}>
          {project.name}
        </span>
        <Button
          variant="ghost"
          size="sm"
          disabled={reviewBusy}
          onClick={() => {
            setReviewBusy(true);
            void bridge
              .review(task.id)
              .then(setChanges)
              .catch((error: Error) => setError(error.message))
              .finally(() => setReviewBusy(false));
          }}
        >{t`Review changes`}</Button>
        <details className="relative">
          <summary className="cursor-pointer text-muted-foreground">{t`Local workspace`}</summary>
          <div className="max-w-lg break-all py-2 text-xs text-muted-foreground">
            {task.workspace?.cwd ?? project.path}
            {task.forkedFromTaskId && <p>{t`Changes in this branch are reviewed into the source task.`}</p>}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                void bridge.reveal(task.id).catch((error: Error) => setError(error.message));
              }}
            >{t`Open task folder`}</Button>
          </div>
        </details>
      </div>
      <div className="flex min-h-0 flex-1 max-lg:flex-col max-lg:overflow-y-auto">
        <section
          aria-label={t`Task conversation`}
          className="flex min-h-0 min-w-0 flex-1 flex-col max-lg:min-h-[25rem] max-lg:flex-none"
        >
          {branchSource && <p className="px-4 py-2 text-xs text-muted-foreground">
            <Button variant="ghost" size="sm" onClick={() => {
              const query = new URLSearchParams({m:branchSource.messageId});
              if(branchSource.taskKey)query.set("task",branchSource.taskKey);
              navigate(`/app/${mico.id}?${query}`);
            }}>{t`View source conversation`}</Button>
            {t`Copied history. Workspace files keep their current state.`}
          </p>}
          {threadId ? (
            <MicoTaskConversation
              key={threadId}
              mico={mico}
              threadId={threadId}
              onDraft={appendDraft}
              onSnapshot={setThread}
              onBranch={onBranch ? (message) => onBranch(message, threadId) : undefined}
              onReply={(message, quote) => {
                setReply(message);
                setQuote(quote ?? null);
              }}
            />
          ) : (
            <div className="grid flex-1 place-content-center p-6 text-sm text-muted-foreground">
              {error ? (
                <>
                  <p role="alert">{error}</p>
                  <Button
                    variant="outline"
                    onClick={() => setOpening((value) => value + 1)}
                  >{t`Retry`}</Button>
                </>
              ) : (
                t`Opening conversation…`
              )}
            </div>
          )}
          <ConversationQueue key={messageQueue.key} queue={messageQueue} />
          <Composer
            draftKey={draftKey}
            activeName={mico.name}
            running={running}
            disabled={!threadId || (task.run.background && task.run.status === "running")}
            pendingAttachments={attachments}
            attachmentNotice={null}
            sendError={error || (!task.run.background ? task.run.error : null) || null}
            onOpenModels={onSettings}
            onOpenConnections={onSettings}
            onOpenComputerSettings={onSettings}
            runError={null}
            runErrorId={null}
            onRunErrorPresented={() => {}}
            onDismissError={() => setError("")}
            sending={sending}
            fileInputRef={fileInput}
            artifactTarget={target}
            enterToSend={enterToSend}
            replyTarget={reply}
            replyQuote={quote}
            replyTargetName={mico.name}
            onClearReply={() => {
              setReply(null);
              setQuote(null);
            }}
            onAttachmentPick={(files) => {
              const picked = Array.from(files ?? []);
              if (picked.length + attachments.length > ATTACHMENT_MAX_COUNT) {
                setError(t`Too many attachments.`);
                return false;
              }
              if (picked.some((file) => !inferAttachmentMimeType(file.name, file.type))) {
                setError(t`Unsupported file type.`);
                return false;
              }
              onAttachments([
                ...attachments,
                ...picked.map((file) => ({
                  id: crypto.randomUUID(),
                  threadKey: draftKey,
                  file,
                  ...(file.type.startsWith("image/")
                    ? { previewUrl: URL.createObjectURL(file) }
                    : {}),
                })),
              ]);
              return picked.length > 0;
            }}
            onRemoveAttachment={(attachment) => {
              revokePendingAttachmentPreviews([attachment]);
              onAttachments(attachments.filter((item) => item.id !== attachment.id));
            }}
            onSend={(text, _mentions, nonce) => send(text, nonce)}
            onStop={async () => {
              try {
                  if (messageQueue.state.entries.length && !messageQueue.state.paused) await messageQueue.pauseForStop();
                onState(await bridge.stop(task.id));
              } catch (error) {
                setError(error instanceof Error ? error.message : String(error));
              }
            }}
          />
        </section>
        {browserOpen && (
          <MicoTaskBrowser
            key={task.id}
            bridge={bridge}
            taskId={task.id}
            preparationError={task.run.background ? task.run.error : undefined}
            navigateTo={previewRequest}
            onDraft={appendDraft}
            onClose={onBrowserClose}
          />
        )}
      </div>
      <Dialog
        open={Boolean(changes)}
        onOpenChange={(open) => {
          if (!open) setChanges(null);
        }}
      >
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t`Review changes`}</DialogTitle>
          </DialogHeader>
          {changes?.conflicts.map((conflict) => (
            <p key={conflict} role="alert" className="text-sm text-destructive">
              {conflict}
            </p>
          ))}
          {changes?.changes.map((change) => (
            <details key={change.path} open>
              <summary className="break-all text-sm">{change.path}</summary>
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap p-3 text-xs">
                {change.diff}
              </pre>
            </details>
          ))}
          {!changes?.changes.length && (
            <p className="text-sm text-muted-foreground">{t`No changes to review.`}</p>
          )}
          <Button
            disabled={
              !changes?.changes.length ||
              Boolean(changes?.conflicts.length) ||
              changes?.truncated ||
              reviewBusy ||
              running
            }
            onClick={() => {
              if (!changes) return;
              setReviewBusy(true);
              void bridge
                .integrate({ taskId: task.id, fingerprint: changes.fingerprint })
                .then((next) => setChanges((open) => (open ? next : null)))
                .catch((error: Error) => setError(error.message))
                .finally(() => setReviewBusy(false));
            }}
          >{t`Apply reviewed changes`}</Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
