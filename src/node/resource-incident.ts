import { readFile } from "node:fs/promises";
import type { NodeControlState } from "./control-state.js";
import { isNodeResourceLimitCode, type NodeResourceLimitCode } from "./resource-governor.js";

/**
 * Releases before node-cache-eviction stopped the node on a resource limit and
 * persisted `contributionEnabled: false`, indistinguishable from an owner
 * pause; reconciliation never undoes such a pause (specs/node-cache-eviction).
 *
 * Current releases never write a `failed` health record with a resource code:
 * a resource incident is a self-clearing hold reported as `ready` + error. So a
 * previous `failed` record carrying a resource code was written by the legacy
 * governor as the last thing the previous process did.
 */
export interface LegacyResourcePause {
  code: NodeResourceLimitCode;
  /** The control revision inspected at startup; any later change cancels recovery. */
  controlRevision: number;
}

export async function readPreviousNodeHealth(path: string): Promise<unknown> {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return null; }
}

export function detectLegacyResourcePause(health: unknown, control: NodeControlState): LegacyResourcePause | null {
  if (typeof health !== "object" || health === null) return null;
  const record = health as { schema?: unknown; state?: unknown; error?: unknown; updatedAt?: unknown };
  if (record.schema !== "mycellios-node-health/1" || record.state !== "failed") return null;
  if (!isNodeResourceLimitCode(record.error)) return null;
  if (control.contributionEnabled || control.draining) return null;
  // The legacy governor wrote health, then the pause, then the final health on
  // exit. A pause persisted after that record is a later, deliberate change.
  const healthAt = typeof record.updatedAt === "string" ? Date.parse(record.updatedAt) : Number.NaN;
  const controlAt = Date.parse(control.updatedAt);
  if (!Number.isFinite(healthAt) || !Number.isFinite(controlAt) || controlAt > healthAt) return null;
  return { code: record.error, controlRevision: control.revision };
}

/**
 * The coordinator is the owner's source of truth: an owner `pause` command sets
 * its desired state to disabled. Recovery therefore needs a desired state that
 * still enables contribution without a drain. Clearing is safe even while a
 * limit is still exceeded: current releases hold such a node without
 * persisting anything, and resume on their own once usage recovers.
 */
export function legacyResourcePauseIsRecoverable(
  pause: LegacyResourcePause | null,
  desired: { contributionEnabled: boolean; drain: boolean },
): boolean {
  return pause !== null && desired.contributionEnabled && !desired.drain;
}
