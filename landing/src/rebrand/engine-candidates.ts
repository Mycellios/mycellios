import type { RequestedModelCapacity } from "../../../src/contracts/dashboard.js";
import { modelSource } from "../../../src/contracts/open-models.js";

type Request = { id?: string } & Pick<RequestedModelCapacity, "source" | "status" | "createdAt" | "compatible">;
export function candidates(requests: Request[]) {
  const seen = new Set<string>();
  return requests.filter(row => typeof row?.source === "string" && modelSource.test(row.source) &&
    !/^(?:qa-|agent-credit-lab-|test-)/i.test(row.id ?? "") &&
    !/(?:^|[\W_])(?:test(?:ing)?|qa|tiny[-_]random)(?:[\W_]|$)/i.test(row.source) &&
    row.compatible !== false && ["profiling", "waiting_capacity", "ready", "activating", "active"].includes(row.status)
    && Number.isFinite(Date.parse(row.createdAt)))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .filter(({ source }) => {
      const key = source.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
