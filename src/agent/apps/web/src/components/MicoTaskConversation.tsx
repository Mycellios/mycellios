import { useLingui } from "@lingui/react/macro";
import type { ThreadMessage, ThreadSnapshot } from "@rakazo/contracts";
import {
  answerableAskMessageIds,
  chatUserBubbleColors,
  dismissableAskMessageIds,
  foldPeerReplies,
  isRunWorking,
} from "@rakazo/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { DevelopmentMico } from "../../../../packages/contracts/src/development-projects";
import { authClient } from "../lib/auth";
import { matchesMicoTaskThread } from "../lib/mico-task-tabs";
import { createSpaceRpc, selectedSpaceId } from "../lib/rpc";
import { Transcript } from "../pages/shell/transcript";

/** Tasks use the normal transcript, approval cards and artifact ownership. */
export function MicoTaskConversation({
  mico,
  threadId,
  onDraft,
  onSnapshot,
  onReply,
  onBranch,
}: {
  mico: DevelopmentMico;
  threadId: string;
  onDraft(text: string): void;
  onSnapshot?(snapshot: ThreadSnapshot): void;
  onReply?(message: ThreadMessage, quote?: string): void;
  onBranch?(message: ThreadMessage): void;
}) {
  const { t } = useLingui();
  const rpc = useMemo(() => createSpaceRpc(selectedSpaceId()), []);
  const navigate = useNavigate();
  const userId = authClient.useSession().data?.user.id;
  const [snapshot, setSnapshot] = useState<ThreadSnapshot>();
  const [error, setError] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const callbacks = useRef({ onSnapshot });
  callbacks.current = { onSnapshot };
  const scroll = useRef<HTMLDivElement>(null);
  const target = { botId: mico.id, taskThreadId: threadId };
  useEffect(() => {
    let active = true,
      pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const value = await rpc.threads.get({ botId: mico.id, taskThreadId: threadId });
        if (!matchesMicoTaskThread(value, mico.id, threadId))
          throw new Error(t`The server did not confirm this task conversation.`);
        if (active) {
          setSnapshot((previous) => ({
            ...value,
            messages:
              previous && previous.messages.length > value.messages.length
                ? [
                    ...previous.messages.filter(
                      (message) => !value.messages.some((next) => next.id === message.id),
                    ),
                    ...value.messages,
                  ]
                : value.messages,
          }));
          callbacks.current.onSnapshot?.(value);
          setError("");
        }
      } catch (error) {
        if (active) setError(error instanceof Error ? error.message : String(error));
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 1200);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [rpc, mico.id, threadId]);
  const refresh = async () => {
    const value = await rpc.threads.get(target);
    if (!matchesMicoTaskThread(value, mico.id, threadId))
      throw new Error(t`The server did not confirm this task conversation.`);
    setSnapshot(value);
    callbacks.current.onSnapshot?.(value);
  };
  const transcript = useMemo(
    () => foldPeerReplies(snapshot?.messages ?? [], { includePeerReceipts: true }),
    [snapshot?.messages],
  );
  const answer = async (
    message: ThreadMessage,
    text: string,
    username?: string,
    dismiss?: boolean,
  ) => {
    if (!message.runId) throw new Error("Missing task run");
    await rpc.threads.answer({
      ...target,
      runId: message.runId,
      messageId: message.id,
      answer: text,
      ...(username ? { username } : {}),
      ...(dismiss ? { dismiss: true as const } : {}),
    });
    await refresh();
  };
  return (
    <>
      {error && (
        <p role="alert" className="px-4 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <Transcript
        embedded
        scrollRef={scroll}
        scrollRequest={null}
        onScrollRequestHandled={() => {}}
        artifactTarget={target}
        transcript={transcript}
        userBubble={chatUserBubbleColors(mico.color ?? "forest", mico.id)}
        showToolActivity={false}
        olderCursor={snapshot?.olderCursor ?? null}
        unreadAfterSeq={null}
        loadingOlder={loadingOlder}
        answerableAskIds={answerableAskMessageIds(snapshot ?? null)}
        dismissableAskIds={dismissableAskMessageIds(snapshot ?? null, userId)}
        running={Boolean(snapshot?.activeRuns?.some((run) => isRunWorking(run.status)))}
        workingBots={[]}
        activeRun={snapshot?.activeRuns?.find((run) => isRunWorking(run.status))}
        lastRun={snapshot?.run}
        onLoadOlder={async () => {
          if (snapshot?.olderCursor == null || loadingOlder) return;
          setLoadingOlder(true);
          try {
            const page = await rpc.threads.messages({ ...target, before: snapshot.olderCursor });
            if (page.threadId !== threadId)
              throw new Error(t`The server did not confirm this task conversation.`);
            setSnapshot((current) =>
              current
                ? {
                    ...current,
                    olderCursor: page.olderCursor,
                    messages: [
                      ...page.messages.filter(
                        (message) => !current.messages.some((next) => next.id === message.id),
                      ),
                      ...current.messages,
                    ],
                  }
                : current,
            );
          } catch (error) {
            setError(error instanceof Error ? error.message : String(error));
          } finally {
            setLoadingOlder(false);
          }
        }}
        onOpenBot={(id) => navigate(`/app/${id}`)}
        onAnswer={answer}
        onReply={(message) =>
          onReply
            ? onReply(message)
            : onDraft(
                message.blocks
                  .flatMap((block) => (block.kind === "text" ? [block.text] : []))
                  .join("\n"),
              )
        }
        onBranch={onBranch}
        onQuote={(message, quote) => (onReply ? onReply(message, quote) : onDraft(quote))}
        onMarkUnread={(message) => {
          void rpc.threads.markUnread({ ...target, messageId: message.id });
        }}
        onReact={async (message, reaction) => {
          await rpc.threads.react({
            ...target,
            messageId: message.id,
            reaction,
            clientNonce: crypto.randomUUID(),
          });
          await refresh();
        }}
        onJumpToMessage={(id) =>
          document.getElementById(`message-${id}`)?.scrollIntoView({ block: "center" })
        }
        onOpenPeerMessages={(peer) => navigate(`/app/${peer.peerBotId}`)}
        peerBot={(id) =>
          id === mico.id ? { name: mico.name, color: mico.color ?? "forest" } : undefined
        }
        onRefresh={refresh}
        onBotChanged={refresh}
        onAddRoutine={() => navigate(`/app/${mico.id}`)}
        voiceReady={false}
        speakingMessageId={null}
        onSpeak={() => {}}
        onOpenComputer={() => navigate(`/app/${mico.id}`)}
      />
    </>
  );
}
