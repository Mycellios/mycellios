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

export function NetworkActivity({ figures, engine }: { figures: LiveFigures | null; engine?: boolean }) {
  const completedJobs = figures?.completedJobs;
  return <section className="home-shell home-live" aria-label="Mycellios network activity">
    {!engine && <div className="home-live-art">
      <img src="/assets/landing/network-glade.webp" width={2172} height={724} loading="lazy" decoding="async" alt="" />
    </div>}
    <div className="home-live-copy">
      <Heading>{completedJobs === undefined ? "Network stats" : <><strong>{number.format(completedJobs)}</strong> {completedJobs === 1 ? "task completed" : "tasks completed"}</>}</Heading>
      <Text className="home-live-status" data-online={!!figures?.online}>{figures ? nodeStatus(figures) : "Waiting for a fresh update" }</Text>
      <Link href="/stats" variant="primary" size="xl">View network stats <ArrowUpRight size={16} aria-hidden="true" /></Link>
    </div>
  </section>;
}

async function readSnapshot(signal: AbortSignal) {
  const { parseStatsSnapshot } = await import("../stats-model");
  const response = await fetch("/public/v1/snapshot", { cache: "no-store", signal });
  if (!response.ok) return null;
  const snapshot = parseStatsSnapshot(await response.json());
  const serverTime = Date.parse(response.headers.get("Date") ?? "");
  return Number.isFinite(serverTime) && Math.abs(serverTime - Date.parse(snapshot.capturedAt)) >= 60_000 ? null : snapshot;
}

// A slow response never races a newer sample. Discard failed observations.
export function useObservation<T>(read: (signal: AbortSignal) => Promise<T | null>, enabled: boolean, interval: number) {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    if (!enabled) { setValue(null); return; }
    let timer = 0;
    let request: AbortController | undefined;
    async function load() {
      const controller = new AbortController();
      request = controller;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
      const next = await read(signal).catch(() => null);
      if (controller.signal.aborted) return;
      setValue(signal.aborted ? null : next);
      if (interval) timer = window.setTimeout(load, interval);
    }
    function sync() {
      request?.abort();
      clearTimeout(timer);
      if (!document.hidden) void load();
      else if (interval) setValue(null);
    }
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      document.removeEventListener("visibilitychange", sync);
      request?.abort();
      clearTimeout(timer);
    };
  }, [enabled, interval, read]);
  return enabled ? value : null;
}

export function useNetworkSnapshot(refresh: boolean) {
  return useObservation(readSnapshot, true, refresh ? 5000 : 0);
}

export function HomeLiveStats({ engine = false }: { engine?: boolean } = {}) {
  const snapshot = useNetworkSnapshot(false);
  return snapshot && <NetworkActivity figures={snapshot.summary} engine={engine} />;
}
