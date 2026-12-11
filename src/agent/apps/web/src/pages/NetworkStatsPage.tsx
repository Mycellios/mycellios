import { useLingui } from "@lingui/react/macro";
import { Button } from "@mycellios/ui-web";
import { ExternalLink, X } from "lucide-react";

/** The public Mycellios network page (live globe and stats), shown inside the app. */
// In development the site runs locally (`npm run dev` at the repository root); production refuses other framers.
export const NETWORK_STATS_URL = import.meta.env.VITE_NETWORK_STATS_URL
  || (import.meta.env.DEV ? "http://127.0.0.1:5173/network" : "https://www.mycellios.com/network");

export function NetworkStatsPage({ onExit }: { onExit: () => void }) {
  const { t } = useLingui();
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-testid="network-stats">
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-sm">
        <span className="font-medium">{t`Network stats`}</span>
        <a className="ms-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" href={NETWORK_STATS_URL} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={13} aria-hidden="true" />{t`Open in browser`}
        </a>
        <Button variant="ghost" size="icon-sm" aria-label={t`Back to chat`} title={t`Back to chat`} onClick={onExit}><X size={15} aria-hidden="true" /></Button>
      </header>
      <iframe title={t`Network stats`} src={NETWORK_STATS_URL} className="min-h-0 w-full flex-1 border-0" referrerPolicy="strict-origin-when-cross-origin" />
    </section>
  );
}
