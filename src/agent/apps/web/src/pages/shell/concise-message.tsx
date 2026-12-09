import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";

export function conciseMessagePreview(text: string) {
  if (text.length < 900) return null;
  const opening =
    text
      .replace(/```[\s\S]*?```/g, "")
      .split(/\n\s*\n/)
      .find((part) => part.trim()) ?? "";
  const plain = opening
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return null;
  if (plain.length <= 280) return plain;
  const sentence = plain.match(/^.{24,}?[.!?](?=\s|$)/)?.[0];
  if (sentence && sentence.length <= 280) return sentence;
  const first = plain.slice(0, 280);
  return `${first.slice(0, first.lastIndexOf(" ") > 180 ? first.lastIndexOf(" ") : 280)}…`;
}

/** Display-only disclosure: history, copying, replies and model context retain the full message. */
export function ConciseMessage({
  text,
  live,
  children,
}: {
  text: string;
  live: boolean;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const preview = live ? null : conciseMessagePreview(text);
  if (!preview) return <>{children}</>;
  return (
    <details className="group" data-testid="concise-message">
      <summary
        data-quote-message-id=""
        className="cursor-pointer list-none rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="whitespace-pre-wrap break-words group-open:hidden">{preview}</span>
        <span className="mt-2 block text-xs text-muted-foreground underline underline-offset-2 group-open:hidden">{t`Show details`}</span>
        <span className="hidden text-xs text-muted-foreground underline underline-offset-2 group-open:block">{t`Hide details`}</span>
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}
