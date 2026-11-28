import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NodeControlStateStore, type NodeControlState } from "../src/node/control-state.js";
import { detectLegacyResourcePause, legacyResourcePauseIsRecoverable } from "../src/node/resource-incident.js";

const cleanup: string[] = [];
afterEach(async () => Promise.all(cleanup.splice(0).map((path) => rm(path, { recursive: true, force: true }))));

const paused: NodeControlState = {
  schema: "mycellios-node-control-state/2",
  revision: 343,
  contributionEnabled: false,
  draining: false,
  updatedAt: "2026-11-28T08:00:00.000Z",
};

function health(overrides: Record<string, unknown> = {}) {
  return {
    schema: "mycellios-node-health/1",
    state: "failed",
    pid: 4242,
    configRevision: 7,
    updatedAt: "2026-11-28T09:30:00.000Z",
    error: "node_disk_limit_exceeded",
    ...overrides,
  };
}

describe("legacy resource pause recovery", () => {
  it("recognizes the pause the pre-eviction governor persisted before its last failed exit", () => {
    expect(detectLegacyResourcePause(health(), paused)).toEqual({ code: "node_disk_limit_exceeded", controlRevision: 343 });
    expect(detectLegacyResourcePause(health({ error: "node_temperature_limit_exceeded" }), paused))
      .toMatchObject({ code: "node_temperature_limit_exceeded" });
  });

  it("never treats other pauses as resource pauses", () => {
    // A pause persisted after the failure record is a later owner decision.
    expect(detectLegacyResourcePause(health(), { ...paused, updatedAt: "2026-11-28T09:31:00.000Z" })).toBeNull();
    expect(detectLegacyResourcePause(health({ state: "ready" }), paused)).toBeNull();
    expect(detectLegacyResourcePause(health({ state: "stopped" }), paused)).toBeNull();
    expect(detectLegacyResourcePause(health({ error: "node_command_client_error" }), paused)).toBeNull();
    expect(detectLegacyResourcePause(health({ error: undefined }), paused)).toBeNull();
    expect(detectLegacyResourcePause(health({ schema: "other" }), paused)).toBeNull();
    expect(detectLegacyResourcePause(health(), { ...paused, contributionEnabled: true })).toBeNull();
    expect(detectLegacyResourcePause(health(), { ...paused, draining: true })).toBeNull();
    expect(detectLegacyResourcePause(null, paused)).toBeNull();
  });

  it("recovers only while the coordinator still enables contribution without a drain", () => {
    const pause = detectLegacyResourcePause(health(), paused);
    expect(legacyResourcePauseIsRecoverable(pause, { contributionEnabled: true, drain: false })).toBe(true);
    // An owner pause command sets the desired state to disabled.
    expect(legacyResourcePauseIsRecoverable(pause, { contributionEnabled: false, drain: false })).toBe(false);
    expect(legacyResourcePauseIsRecoverable(pause, { contributionEnabled: true, drain: true })).toBe(false);
    expect(legacyResourcePauseIsRecoverable(null, { contributionEnabled: true, drain: false })).toBe(false);
  });

  it("resumes the persisted state only if nothing changed it since inspection", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mycellios-resource-incident-"));
    cleanup.push(directory);
    const store = new NodeControlStateStore(join(directory, "control.json"));
    const pausedState = await store.setContributionEnabled(false);
    const inspected = pausedState.revision;
    // A fresh owner pause/resume cycle after startup must win.
    await store.setContributionEnabled(true);
    await store.setContributionEnabled(false);
    expect(await store.resumeIfUnchanged(inspected)).toBeNull();
    expect((await store.load()).contributionEnabled).toBe(false);
    const current = await store.load();
    expect(await store.resumeIfUnchanged(current.revision)).toMatchObject({ contributionEnabled: true, revision: current.revision + 1 });
    expect(await store.resumeIfUnchanged(current.revision)).toBeNull();
  });
});
