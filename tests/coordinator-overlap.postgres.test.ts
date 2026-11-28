import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { createServer, connect, type Server, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { request as httpRequest } from "node:http";
import postgres from "postgres";
import { createCoordinator, type CoordinatorRuntime } from "../src/coordinator/server.js";
import { whileLeader } from "../src/coordinator/coordinator-leadership.js";
import { NativeReplicaPlacementBroker, type NativeReplicaPlacementConfig } from "../src/coordinator/native-replica-placement.js";
import { coordinatorInstancesAccessSql, coordinatorInstancesSchemaSql } from "../src/storage/coordinator-instances.js";
import { workerConfigSchema } from "../src/contracts/schemas.js";
import { WorkerAgent } from "../src/worker/agent.js";
import { generateWorkerAdmissionCredential, workerAdmissionSigner } from "../src/worker/admission-credential.js";
import { createCoordinatorPostgresFixture, createCoordinatorRuntimeRole } from "./fixtures/coordinator-postgres-schema.js";

const url = process.env.MYCELLIOS_REFERRAL_TEST_POSTGRES_URL;

async function waitUntil(predicate: () => boolean | Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for " + what);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** One request per connection, so a drain closing idle keep-alive sockets cannot race the test client. */
function call(address: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const outgoing = httpRequest(new URL(path, address), {
      method: payload === undefined ? "GET" : "POST",
      agent: false,
      headers: payload === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) },
    }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => { text += chunk; });
      response.on("end", () => {
        try { resolve({ status: response.statusCode ?? 0, json: JSON.parse(text) as Record<string, unknown> }); }
        catch (error) { reject(error); }
      });
    });
    outgoing.on("error", reject);
    outgoing.end(payload);
  });
}

/** A switchable TCP ingress in front of the two coordinators, like the production proxy. */
async function startIngress(initial: string): Promise<{ address: string; route(target: string): void; close(): Promise<void> }> {
  let target = new URL(initial);
  const sockets = new Set<Socket>();
  const server: Server = createServer((client) => {
    const upstream = connect(Number(target.port), target.hostname);
    sockets.add(client); sockets.add(upstream);
    const end = () => { client.destroy(); upstream.destroy(); sockets.delete(client); sockets.delete(upstream); };
    client.on("error", end); upstream.on("error", end); client.on("close", end); upstream.on("close", end);
    client.pipe(upstream); upstream.pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    route(next) { target = new URL(next); },
    close: () => new Promise<void>((resolve) => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()); }),
  };
}

describe.skipIf(!url)("two overlapping coordinators on one isolated PostgreSQL schema", () => {
  const schema = "overlap_" + randomBytes(6).toString("hex");
  const legacySchema = "overlap_" + randomBytes(6).toString("hex");
  const role = schema + "_runtime";
  const legacyRole = legacySchema + "_runtime";
  const sql = postgres(url!, { max: 2, onnotice: () => undefined });
  const cleanup: Array<() => Promise<void> | void> = [];
  let runtimeUrl = "";
  let legacyUrl = "";

  beforeAll(async () => {
    await createCoordinatorPostgresFixture(sql, schema);
    // The migration owner's additive SQL; the coordinator role below cannot run DDL.
    await sql.unsafe(`SET search_path TO ${schema}; ${coordinatorInstancesSchemaSql}`);
    runtimeUrl = await createCoordinatorRuntimeRole(sql, url!, schema, role, randomBytes(12).toString("hex"),
      coordinatorInstancesAccessSql(role));
    await createCoordinatorPostgresFixture(sql, legacySchema);
    legacyUrl = await createCoordinatorRuntimeRole(sql, url!, legacySchema, legacyRole, randomBytes(12).toString("hex"));
  }, 60_000);

  afterEach(async () => {
    for (const operation of cleanup.splice(0).reverse()) await operation();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE; DROP SCHEMA IF EXISTS ${legacySchema} CASCADE;
      DROP ROLE IF EXISTS ${role}; DROP ROLE IF EXISTS ${legacyRole}`);
    await sql.end();
  });

  const start = async (instanceId: string, database = runtimeUrl, databaseSchema = schema) => {
    const runtime = await createCoordinator({
      host: "127.0.0.1",
      port: 0,
      databasePath: ":memory:",
      storageBackend: "postgres",
      databaseUrl: database,
      databaseSchema,
      requestTimeoutMs: 10_000,
      allowDevelopmentAdapters: true,
      coordinatorInstanceId: instanceId,
      coordinatorInstanceStaleMs: 5_000,
      coordinatorDrainTimeoutMs: 15_000,
    });
    const address = await runtime.app.listen({ host: "127.0.0.1", port: 0 });
    let closed = false;
    const close = async () => { if (!closed) { closed = true; await runtime.close(); } };
    cleanup.push(close);
    return { runtime, address, close };
  };

  const jobStatus = async (id: string) => (await sql.unsafe(`SELECT status, failure_code, owner_boot_id FROM ${schema}.jobs WHERE id = $1`, [id]))[0];

  it("never fails the old instance's jobs and recovers them only after it stops", async () => {
    const old = await start("coordinator-old");
    expect(old.runtime.handoff.instances.fenced).toBe(true);
    expect(old.runtime.handoff.leadership.isLeader).toBe(true);
    await old.runtime.store.createJob({ id: "job-of-old", sessionId: "s-old", model: "m", workloadClass: "interactive", deadlineAt: Date.now() + 600_000 });
    // A boot that stopped heartbeating long ago, and a job admitted before the migration.
    await sql.unsafe(`INSERT INTO ${schema}.coordinator_instances(boot_id, instance_id, started_at, heartbeat_at)
      VALUES ('boot_dead', 'gone', 1, 1)`);
    await sql.unsafe(`INSERT INTO ${schema}.jobs(id, session_id, model, workload_class, status, deadline_at, created_at, updated_at, owner_boot_id)
      VALUES ('job-of-dead', 's-dead', 'm', 'interactive', 'streaming', $1, 1, 1, 'boot_dead'),
             ('job-unowned', 's-unowned', 'm', 'interactive', 'queued', $1, 1, 1, NULL)`, [Date.now() + 600_000]);

    const candidate = await start("coordinator-new");
    expect(candidate.runtime.handoff.leadership.isLeader).toBe(false);
    expect((await fetch(new URL("/ready", candidate.address))).status).toBe(200);
    // Even an explicit fenced pass on the candidate leaves the live instance's job alone.
    expect(await candidate.runtime.handoff.instances.recoverOrphanedJobs(false)).toEqual(["job-of-dead"]);
    expect(await jobStatus("job-of-old")).toMatchObject({ status: "queued", owner_boot_id: old.runtime.handoff.instances.identity.bootId });
    expect(await jobStatus("job-of-dead")).toMatchObject({ status: "failed", failure_code: "coordinator_restarted" });
    // An unowned job is only an orphan past its deadline while another instance may own it.
    expect(await jobStatus("job-unowned")).toMatchObject({ status: "queued" });

    const health = await (await fetch(new URL("/health", old.address))).json() as { revision: unknown; coordinator: unknown };
    expect(health).toHaveProperty("revision");
    expect(health.coordinator).toMatchObject({ leader: true, draining: false, overlapSafe: true });

    await old.close();
    await waitUntil(() => candidate.runtime.handoff.leadership.isLeader, 10_000, "leadership takeover");
    await waitUntil(async () => (await jobStatus("job-of-old"))?.status === "failed", 15_000, "fenced recovery after the old instance stopped");
    expect(await jobStatus("job-of-old")).toMatchObject({ failure_code: "coordinator_restarted" });
  }, 60_000);

  it("runs replica placement and other singleton work only on the leader", async () => {
    const placementConfig = { replicas: [], tickMs: 5_000, idleMs: 600_000, minResidencyMs: 180_000, releaseGapMs: 30_000,
      reservationTtlMs: 180_000, workerFreshnessMs: 90_000, nodeGraceMs: 300_000 } as unknown as NativeReplicaPlacementConfig;
    const logger = { info() {}, warn() {} };
    const first = await start("coordinator-first");
    const second = await start("coordinator-second");
    expect([first.runtime.handoff.leadership.isLeader, second.runtime.handoff.leadership.isLeader]).toEqual([true, false]);
    const ticks = new Map<string, number>();
    for (const [name, node] of [["first", first], ["second", second]] as const) {
      const broker = new NativeReplicaPlacementBroker(node.runtime.store, placementConfig, logger);
      const tick = broker.tick.bind(broker);
      vi.spyOn(broker, "tick").mockImplementation(async (now?: number) => {
        ticks.set(name, (ticks.get(name) ?? 0) + 1);
        return tick(now);
      });
      whileLeader(node.runtime.handoff.leadership, () => broker.start(), () => broker.stop());
      cleanup.push(() => broker.stop());
    }
    await waitUntil(() => (ticks.get("first") ?? 0) > 0, 5_000, "leader placement tick");
    expect(ticks.get("second") ?? 0).toBe(0);
    // The follower's request reconciliation must not rewrite the leader's model state.
    const before = await sql.unsafe(`SELECT * FROM ${schema}.deployment_states ORDER BY model_id`);
    await second.runtime.handoff.leadership.settled();
    expect(await sql.unsafe(`SELECT * FROM ${schema}.deployment_states ORDER BY model_id`)).toEqual(before);

    await first.close();
    await waitUntil(() => second.runtime.handoff.leadership.isLeader, 10_000, "leadership takeover");
    await waitUntil(() => (ticks.get("second") ?? 0) > 0, 5_000, "new leader placement tick");
  }, 60_000);

  it("drains the old instance and hands the worker over to the new one", async () => {
    const old = await start("coordinator-draining");
    const ingress = await startIngress(old.address);
    cleanup.push(() => ingress.close());
    const agent = new WorkerAgent(workerConfigSchema.parse({
      region: "es-mad",
      offeredVramMb: 4_096,
      limits: { maxConcurrency: 2, pauseWhenForeground: true },
      adapter: { kind: "mock", developmentOnly: true, model: "distributed-small", tokensPerSecond: 10, ttftMs: 1, failureRate: 0 },
      deployment: { modelDigest: "sha256:distributed-small-test", peakVramMb: 3_000, contextLimit: 8_192, tokensPerSecond: 10, ttftMs: 1 },
    }), {
      coordinatorUrl: ingress.address,
      heartbeatIntervalMs: 100,
      hardwareProbe: async () => ({ hostname: "overlap-worker", platform: process.platform, ramMb: 16_384,
        gpus: [{ id: "gpu-0", vendor: "test", model: "Deterministic test accelerator", physicalVramMb: 8_192 }] }),
      logger: { info() {}, warn() {}, error() {} },
      identity: { kind: "cell" as const, id: "signed-overlap-worker" },
      admissionSigner: workerAdmissionSigner(generateWorkerAdmissionCredential()),
    });
    const run = agent.start();
    cleanup.push(async () => { await agent.stop(); await run; });
    await waitUntil(() => old.runtime.hub.connectedWorkerIds().size === 1, 10_000, "worker on the old instance");

    const chat = (address: string, content: string) => call(address, "/v1/chat/completions",
      { model: "distributed-small", messages: [{ role: "user", content }], max_tokens: 80 });
    // In flight on the old instance when the drain starts (about three seconds at 10 tokens/s).
    const inflight = chat(old.address, "in flight during the handoff");
    await waitUntil(() => old.runtime.service.activeWork().jobs === 1, 5_000, "in-flight job");

    const candidate = await start("coordinator-candidate");
    expect((await call(candidate.address, "/ready")).status).toBe(200);
    ingress.route(candidate.address);
    const drained = old.runtime.handoff.drain.start();
    expect(old.runtime.handoff.drain.status().work.jobs).toBe(1);

    const notReady = await call(old.address, "/ready");
    expect(notReady).toMatchObject({ status: 503, json: { status: "draining" } });
    const refused = await chat(old.address, "new request on the old instance");
    expect(refused).toMatchObject({ status: 503, json: { error: { code: "coordinator_draining" } } });
    await expect(old.runtime.service.submit({ model: "distributed-small", messages: [{ role: "user", content: "x" }] }))
      .rejects.toMatchObject({ code: "coordinator_draining" });
    expect((await call(old.address, "/health")).status).toBe(200);

    const completed = await inflight;
    expect(completed.json).toHaveProperty("choices");
    expect(completed.status).toBe(200);
    const status = await drained;
    expect(status).toMatchObject({ state: "drained", forced: false });

    await waitUntil(() => candidate.runtime.hub.connectedWorkerIds().size === 1, 15_000, "worker reconnection to the new instance");
    expect(old.runtime.hub.connectedWorkerIds().size).toBe(0);
    const served = await chat(ingress.address, "served by the new instance");
    expect(served.json).toHaveProperty("choices");
  }, 90_000);

  it("keeps single-instance recovery until the owner SQL exists", async () => {
    const legacy = (await sql.unsafe(`SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = 'coordinator_instances'`, [legacySchema]));
    expect(legacy).toHaveLength(0);
    await sql.unsafe(`INSERT INTO ${legacySchema}.jobs(id, session_id, model, workload_class, status, deadline_at, created_at, updated_at)
      VALUES ('job-before-restart', 's', 'm', 'interactive', 'streaming', $1, 1, 1)`, [Date.now() + 600_000]);
    const node = await start("coordinator-legacy", legacyUrl, legacySchema);
    expect(node.runtime.handoff.instances.fenced).toBe(false);
    expect(node.runtime.handoff.leadership.isLeader).toBe(true);
    expect(await (await fetch(new URL("/ready", node.address))).json()).toMatchObject({ status: "ready", overlapSafe: false });
    expect((await sql.unsafe(`SELECT status, failure_code FROM ${legacySchema}.jobs WHERE id = 'job-before-restart'`))[0])
      .toEqual({ status: "failed", failure_code: "coordinator_restarted" });
  }, 60_000);
});
