import { afterEach, describe, expect, it } from "vitest";
import { createCoordinator, type CoordinatorRuntime } from "../src/coordinator/server.js";
import { CoordinatorLeadership } from "../src/coordinator/coordinator-leadership.js";
import { CoordinatorDrain } from "../src/coordinator/coordinator-drain.js";
import { startCoordinatorControlListener } from "../src/coordinator/coordinator-control.js";
import type { AdvisorySessionLock } from "../src/storage/postgres-driver.js";
import { coordinatorInstancesAccessSql, coordinatorInstancesSchemaSql } from "../src/storage/coordinator-instances.js";
import { loadCoordinatorConfig } from "../src/core/config.js";

const logger = { info() {}, warn() {} };

/** One shared "database" lock: whoever acquires first holds it until release. */
function sharedLock() {
  let holder: object | null = null;
  return (owner = {}): AdvisorySessionLock & { drop(): void } => ({
    async tryAcquire() { if (holder && holder !== owner) return false; holder = owner; return true; },
    async held() { return holder === owner; },
    async release() { if (holder === owner) holder = null; },
    drop() { if (holder === owner) holder = null; },
  });
}

async function waitUntil(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("coordinator leadership", () => {
  it("elects one leader, fails over when it exits and demotes on a lost session", async () => {
    const lock = sharedLock();
    const firstLock = lock();
    const first = CoordinatorLeadership.withLock(firstLock, logger, 20);
    const second = CoordinatorLeadership.withLock(lock(), logger, 20);
    const transitions: string[] = [];
    first.onChange((leader) => { transitions.push(`first:${leader}`); });
    second.onChange((leader) => { transitions.push(`second:${leader}`); });
    expect(await first.acquireAtStartup()).toBe(true);
    expect(await second.acquireAtStartup()).toBe(false);
    first.start(); second.start();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect([first.isLeader, second.isLeader]).toEqual([true, false]);

    // The leader's session vanished (connection drop): it demotes before anyone else leads.
    firstLock.drop();
    await waitUntil(() => !first.isLeader, 1_000);
    await waitUntil(() => first.isLeader || second.isLeader, 1_000);
    await first.close();
    await waitUntil(() => second.isLeader, 1_000);
    await second.settled();
    expect(transitions).toContain("first:false");
    expect(transitions.at(-1)).toBe("second:true");
    await second.close();
    expect(second.isLeader).toBe(false);
  });

  it("treats SQLite as a single always-leading process", async () => {
    const leadership = CoordinatorLeadership.withLock(null, logger);
    expect(await leadership.acquireAtStartup()).toBe(true);
    expect(leadership.isLeader).toBe(true);
  });
});

describe("coordinator owner SQL", () => {
  it("is additive and validates the runtime role", () => {
    expect(coordinatorInstancesSchemaSql).not.toMatch(/\b(DROP|TRUNCATE|DELETE|RENAME)\b/i);
    expect(coordinatorInstancesSchemaSql).toMatch(/ADD COLUMN IF NOT EXISTS owner_boot_id/);
    expect(coordinatorInstancesAccessSql("mycellios_runtime")).toContain('TO "mycellios_runtime"');
    expect(() => coordinatorInstancesAccessSql('x"; DROP')).toThrow();
  });

  it("reads the drain, instance and control settings", () => {
    const config = loadCoordinatorConfig({
      MYCELLIOS_COORDINATOR_INSTANCE_ID: "slot-a",
      MYCELLIOS_COORDINATOR_DRAIN_TIMEOUT_MS: "90000",
      MYCELLIOS_COORDINATOR_CONTROL_PORT: "9790",
      MYCELLIOS_COORDINATOR_CONTROL_TOKEN: "c".repeat(40),
    });
    expect(config).toMatchObject({ coordinatorInstanceId: "slot-a", coordinatorDrainTimeoutMs: 90_000,
      coordinatorControl: { host: "127.0.0.1", port: 9_790 } });
    expect(() => loadCoordinatorConfig({ MYCELLIOS_COORDINATOR_CONTROL_PORT: "9790" })).toThrow(/CONTROL_TOKEN/);
  });
});

describe("coordinator drain", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => { for (const operation of cleanup.splice(0).reverse()) await operation(); });

  const start = async (): Promise<{ runtime: CoordinatorRuntime; address: string }> => {
    const runtime = await createCoordinator({ host: "127.0.0.1", port: 0, databasePath: ":memory:", requestTimeoutMs: 5_000,
      allowDevelopmentAdapters: true, coordinatorDrainTimeoutMs: 2_000 });
    const address = await runtime.app.listen({ host: "127.0.0.1", port: 0 });
    cleanup.push(() => runtime.close());
    return { runtime, address };
  };

  it("keeps single-instance SQLite behavior and reports readiness", async () => {
    const { runtime, address } = await start();
    expect(runtime.handoff.leadership.isLeader).toBe(true);
    expect(runtime.handoff.instances.fenced).toBe(false);
    const ready = await fetch(new URL("/ready", address));
    expect(ready.status).toBe(200);
    expect(await ready.json()).toMatchObject({ status: "ready", leader: true, overlapSafe: false, drain: { state: "serving" } });
  });

  it("stops admitting on drain while /health keeps its revision", async () => {
    const { runtime, address } = await start();
    const drained = await runtime.handoff.drain.start();
    expect(drained).toMatchObject({ state: "drained", forced: false, work: { jobs: 0 } });
    const ready = await fetch(new URL("/ready", address));
    expect(ready.status).toBe(503);
    expect(await ready.json()).toMatchObject({ status: "draining" });
    const chat = await fetch(new URL("/v1/chat/completions", address), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "distributed-small", messages: [{ role: "user", content: "hola" }] }),
    });
    expect(chat.status).toBe(503);
    expect(chat.headers.get("connection")).toBe("close");
    expect(await chat.json()).toMatchObject({ error: { code: "coordinator_draining" } });
    const health = await fetch(new URL("/health", address));
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ coordinator: { draining: true } });
    expect(Object.keys(await (await fetch(new URL("/health", address))).json() as object)).toContain("revision");
  });

  it("caps the wait for in-flight work", async () => {
    let now = 0;
    const drain = new CoordinatorDrain(1_000, () => now);
    const released: string[] = [];
    drain.attach({
      work: () => ({ jobs: 1, requests: 0, workers: 1, mobileWorkers: 0 }),
      closeAdmission: () => { released.push("admission"); },
      releaseIdle: () => { now += 600; released.push("idle"); },
      releaseAll: () => { released.push("all"); },
    });
    expect(await drain.start()).toMatchObject({ state: "drained", forced: true });
    expect(released[0]).toBe("admission");
    expect(released.at(-1)).toBe("all");
  });

  it("authenticates the private drain command", async () => {
    const { runtime } = await start();
    const token = "t".repeat(48);
    const control = await startCoordinatorControlListener({ host: "127.0.0.1", port: 0, token, drain: runtime.handoff.drain,
      readiness: runtime.handoff.readiness });
    cleanup.push(() => control.close());
    expect((await fetch(new URL("/ready", control.address))).status).toBe(200);
    expect((await fetch(new URL("/drain", control.address), { method: "POST" })).status).toBe(401);
    expect((await fetch(new URL("/drain", control.address), { method: "POST", headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    const started = await fetch(new URL("/drain?wait=1", control.address), { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({ state: "drained" });
    expect((await fetch(new URL("/ready", control.address))).status).toBe(503);
  });
});
