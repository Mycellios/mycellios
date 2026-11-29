import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NODE_EVENT_ORIGIN_CURSOR, nodeCommandSchema } from "../src/contracts/node-control.js";
import { NodeCommandStore } from "../src/coordinator/node-command-store.js";
import { NodeReconciliationStore } from "../src/coordinator/node-reconciliation-store.js";
import { NodeCommandApplicator, type NodeCommandAgent } from "../src/node/command-applicator.js";
import { NodeConfigurationStore } from "../src/node/config-store.js";
import { NodeControlStateStore } from "../src/node/control-state.js";
import { MeshDatabase } from "../src/storage/database.js";

/**
 * The Agent sidebar's power levels travel as an account `set-limits` command (see
 * src/agent/apps/api/src/contribution-account.ts). This follows one such command
 * through the coordinator's durable queue and desired state into the node's own
 * configuration, the way a real node applies it before its restart.
 */
const ownerLimits = { maxConcurrency: 1, maxCpuPercent: 90, maxRamMiB: 8_192, maxVramMiB: 0, maxDiskMiB: 32_768, maxTemperatureC: 85 };
const cleanup: string[] = [];
afterEach(async () => Promise.all(cleanup.splice(0).map((path) => rm(path, { recursive: true, force: true }))));

function snapshot(limits: typeof ownerLimits, observedAt: string, cursor: string = NODE_EVENT_ORIGIN_CURSOR) {
  return {
    schema: "mycellios-node-snapshot/1", nodeId: "node-1", generation: 3, cursor, observedAt, state: "ready",
    contributionEnabled: true, draining: false, updateChannel: "stable", limits, activeCommandIds: [],
    build: { version: "1.0.0", sourceRevision: "a".repeat(40) },
    runtime: { ready: true, abi: "runtime-v1", backend: "cuda" },
  };
}

/** The exact command shape the Agent API sends for the Medium level on an 8 GiB GPU. */
function accountPowerCommand(issuedAt: number) {
  return {
    schema: "mycellios-node-command/1", id: randomUUID(), nodeId: "node-1",
    actor: { kind: "account", id: "account-1", scopes: ["node:limits"] }, generation: 3,
    issuedAt: new Date(issuedAt).toISOString(), expiresAt: new Date(issuedAt + 300_000).toISOString(),
    nonce: `nonce_${randomUUID().replaceAll("-", "")}`, type: "set-limits",
    payload: { version: 1, ...ownerLimits, maxCpuPercent: 60, maxConcurrency: 1, maxVramMiB: 4_915 },
  };
}

async function node() {
  const directory = await mkdtemp(join(tmpdir(), "mycellios-power-flow-")); cleanup.push(directory);
  const configStore = new NodeConfigurationStore(join(directory, "node.json"));
  const config = await configStore.save({
    schema: "mycellios-node-configuration/1", revision: 1, nodeId: "node-1",
    coordinator: { url: "https://coordinator.example.test", identityPath: join(directory, "identity.json") },
    worker: { configPath: join(directory, "worker.json") },
    runtime: { pythonExecutable: "/usr/bin/python3", pythonPath: join(directory, "python"), cachePath: join(directory, "cache"), stagePort: 9_850 },
    limits: ownerLimits, isolation: { mode: "linux-cgroup-v2" }, updateChannel: "stable",
  });
  const agent: NodeCommandAgent = {
    setContributionEnabled: vi.fn(async () => true),
    beginRuntimeUpdateDrain: vi.fn(async () => async () => undefined),
    waitForIdle: vi.fn(async () => undefined),
  };
  const control = new NodeControlStateStore(join(directory, "control.json"));
  return { configStore, applicator: new NodeCommandApplicator(agent, control, configStore, config) };
}

describe("contribution power levels end to end", () => {
  it("queues an account power level, updates desired state and applies it to the node's limits", async () => {
    const database = await MeshDatabase.open(":memory:");
    let clock = Date.parse("2026-08-10T12:00:00.000Z");
    const commands = new NodeCommandStore(database, () => clock);
    const reconciliation = new NodeReconciliationStore(database, commands, () => clock);
    await reconciliation.reconcile(snapshot(ownerLimits, new Date(clock).toISOString()));

    clock += 1_000;
    const input = accountPowerCommand(clock);
    // The coordinator accepts the Agent shape under the account's limits scope.
    expect((await commands.enqueue(input, 3)).state).toBe("queued");
    expect((await reconciliation.desiredState("node-1"))?.limits).toEqual({ ...ownerLimits, maxCpuPercent: 60, maxVramMiB: 4_915 });

    const [delivered] = await commands.pull("node-1", 3);
    const local = await node();
    const output = await local.applicator.apply({ command: nodeCommandSchema.parse(delivered!.command), operationKey: `node-command:${input.id}` });
    expect(output).toMatchObject({ configRevision: 2, restartRequired: true });
    expect((await local.configStore.load()).config.limits).toEqual({ ...ownerLimits, maxCpuPercent: 60, maxVramMiB: 4_915 });
    // The node restarts only after the coordinator recorded the ACK.
    expect(local.applicator.takeRestartAfterAck(input.id)).toBe(true);
    await commands.recordResult({ schema: "mycellios-node-command-result/1", id: randomUUID(), commandId: input.id, nodeId: "node-1",
      generation: 3, state: "applied", observedAt: new Date(clock).toISOString(), resultDigest: `sha256:${"a".repeat(64)}`, error: null });

    // After the restart the node reports the applied limits.
    clock += 30_000;
    const after = await reconciliation.reconcile(snapshot((await local.configStore.load()).config.limits, new Date(clock).toISOString(), await commands.latestCursor("node-1")));
    expect(after.snapshot.limits).toEqual(after.desiredState.limits);
    await database.close();
  });

  it("keeps an earlier change that is still waiting for its restart", async () => {
    const local = await node();
    const policy = { schedule: [{ days: [1, 2, 3, 4, 5], startMinuteUtc: 480, endMinuteUtc: 1080 }], modelAllowlist: ["org/model"] };
    const at = Date.parse("2026-08-10T12:00:00.000Z");
    const change = nodeCommandSchema.parse({ ...accountPowerCommand(at), type: "set-policy", payload: { version: 1, policy } });
    await local.applicator.apply({ command: change, operationKey: `node-command:${change.id}` });
    const power = nodeCommandSchema.parse(accountPowerCommand(at));
    await expect(local.applicator.apply({ command: power, operationKey: `node-command:${power.id}` })).resolves.toMatchObject({ configRevision: 3 });
    expect((await local.configStore.load()).config).toMatchObject({ policy, limits: { maxCpuPercent: 60 } });
  });
});
