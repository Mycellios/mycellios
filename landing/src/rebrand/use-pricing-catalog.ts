import { useEffect, useState } from "react";
import { catalogRates, type Rate } from "./pricing-estimate";

type Catalog = { status: "loading" | "ready" | "error"; models: Rate[]; updatedAt: number | null };
const empty: Catalog = { status: "loading", models: [], updatedAt: null };

export function usePricingCatalog() {
  const [catalog, setCatalog] = useState(empty);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active: AbortController | undefined;
    let timer: number | undefined;
    function stop() {
      active?.abort();
      window.clearTimeout(timer);
    }
    async function refresh() {
      stop();
      if (document.hidden) return;
      const controller = new AbortController();
      active = controller;
      try {
        const result = await fetch("/public/v1/models", {
          credentials: "omit", cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        });
        if (!result.ok) throw new Error("Catalog unavailable");
        const models = catalogRates(await result.json());
        if (!controller.signal.aborted) setCatalog({ status: "ready", models, updatedAt: Date.now() });
      } catch {
        if (!controller.signal.aborted) setCatalog({ ...empty, status: "error" });
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 30000);
      }
    }
    function visibility() {
      setCatalog(empty);
      void refresh();
    }
    void refresh();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [attempt]);
  return { ...catalog, retry: () => { setCatalog(empty); setAttempt(value => value + 1); } };
}
