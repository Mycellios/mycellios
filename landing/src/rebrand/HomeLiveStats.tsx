import { useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import type { NetworkSnapshot } from "../NetworkPage";
import { Heading, Link, Text } from "../ui/primitives";

type LiveFigures = Pick<NetworkSnapshot["summary"], "online" | "registered" | "completedJobs">;

const number = new Intl.NumberFormat("en");

function nodeStatus({ online, registered }: LiveFigures) {
  if (!registered) return "No nodes registered";
  if (registered === 1) return online ? "1 node online" : "1 registered node · Offline";
  return online
    ? `${number.format(online)} of ${number.format(registered)} nodes online`
    : `${number.format(registered)} registered nodes · None online`;
}

export function NetworkActivity({ figures, engine }: { figures: LiveFigures; engine?: boolean }) {
  const { online, completedJobs } = figures;
  return <section className="home-shell home-live" aria-label="Mycellios network activity">
    {!engine && <div className="home-live-art">
      <img src="/assets/landing/network-glade.webp" width={2172} height={724} loading="lazy" decoding="async" alt="" />
    </div>}
    <div className="home-live-copy">
      <Heading><strong>{number.format(completedJobs)}</strong> {completedJobs === 1 ? "task completed" : "tasks completed"}</Heading>
      <Text className="home-live-status" data-online={online > 0}>{nodeStatus(figures)}</Text>
      <Link href="/stats" variant="primary" size="xl">View network stats <ArrowUpRight size={16} aria-hidden="true" /></Link>
    </div>
  </section>;
}

/** Public snapshot only. Leave the section out when the coordinator is unavailable. */
export function HomeLiveStats({ engine = false }: { engine?: boolean } = {}) {
  const [figures, setFigures] = useState<LiveFigures | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const { parseStatsSnapshot } = await import("../stats-model");
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      const response = await fetch("/public/v1/snapshot", { cache: "no-store", signal });
      if (!response.ok) return;
      const { summary } = parseStatsSnapshot(await response.json());
      if (!signal.aborted) setFigures(summary);
    }
    void load().catch(() => { /* No fallback statistics. */ });
    return () => controller.abort();
  }, []);
  return figures && <NetworkActivity figures={figures} engine={engine} />;
}
