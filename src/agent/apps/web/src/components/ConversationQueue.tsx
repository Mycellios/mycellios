import { useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import type { useConversationQueue } from "../lib/use-conversation-queue";
import { useState } from "react";

export function ConversationQueue({ queue }: { queue: ReturnType<typeof useConversationQueue> }) {
  const { t } = useLingui();
  const [error, setError] = useState("");
  const act = (promise: Promise<unknown>) => {
    setError("");
    void promise.catch((e: Error) => setError(e.message));
  };
  if (!queue.state.entries.length && !queue.state.paused && !queue.error) return null;
  return (
    <div
      className="mx-4 mb-2 rounded-lg border border-border px-3 py-2 text-sm"
      aria-label={t`Message queue`}
    >
      <div className="flex items-center gap-2">
        <span className="flex-1">
          {t`Waiting messages`} · {queue.state.entries.length}
        </span>
        <Button size="sm" variant="ghost" onClick={() => act(queue.pause())}>
          {queue.state.paused ? t`Resume` : t`Pause`}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t`Saved on this device. Sent in order while this conversation is open.`}</p>
      <ol className="space-y-2">
        {queue.state.entries.map((row, index) => (
          <li key={row.id} className="border-t border-border pt-2">
            {row.status === "editing" && !queue.ownsEdit(row.editor) ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => act(queue.edit(row.id, "takeover"))}
              >{t`Continue editing here`}</Button>
            ) : row.status === "editing" ? (
              <>
                <textarea
                  aria-label={t`Edit waiting message`}
                  className="min-h-20 w-full rounded-md border border-border bg-background p-2"
                  maxLength={16000}
                  value={row.draft ?? ""}
                  onChange={(event) => act(queue.edit(row.id, "draft", event.target.value))}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => act(queue.edit(row.id, "save"))}
                >{t`Save`}</Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => act(queue.edit(row.id, "cancel"))}
                >{t`Cancel edit`}</Button>
              </>
            ) : (
              <>
                <p className="line-clamp-2 whitespace-pre-wrap break-words">
                  {row.payload.text || t`Attachments`}
                </p>
                {!!row.payload.artifactIds?.length && (
                  <span className="text-xs text-muted-foreground">
                    {t`Attachments`}: {row.payload.artifactIds.length}
                  </span>
                )}
                {row.status === "pending" ? (
                  <div className="flex flex-wrap gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => act(queue.edit(row.id, "begin"))}
                    >{t`Edit`}</Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={index === 0}
                      onClick={() => act(queue.move(row.id, -1))}
                    >{t`Move up`}</Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={index === queue.state.entries.length - 1}
                      onClick={() => act(queue.move(row.id, 1))}
                    >{t`Move down`}</Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => act(queue.remove(row.id))}
                    >{t`Remove`}</Button>
                  </div>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => act(queue.retry(row.id))}
                  >{t`Check and retry`}</Button>
                )}
              </>
            )}
          </li>
        ))}
      </ol>
      {(error || queue.error) && (
        <p role="alert" className="mt-1 text-destructive">
          {error || queue.error}
        </p>
      )}
    </div>
  );
}
