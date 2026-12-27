import { generateKeyPairSync } from "node:crypto";
import postgres from "postgres";
import { createContributionSchema } from "./fixtures/contribution-postgres.js";
import { createInferenceSettlement } from "../src/coordinator/settle-completed-inference.js";
import { ApiAccessManager } from "../src/coordinator/api-access.js";
import { EconomicLedger } from "../src/economy/economic-ledger.js";
import { PhysicalContributionEvidenceAuthority } from "../src/economy/physical-contribution-evidence.js";
import { ContributionCreditWallet } from "../src/economy/contribution-credit-wallet.js";
import { MeshDatabase } from "../src/storage/database.js";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { DEPLOYMENT_CANARY_CHALLENGE_PROMPT } from "../src/contracts/evidence-challenge.js";
import { verifiedMagnitude, type MagnitudeProfile } from "../src/contracts/magnitude.js";
import { workerConfigSchema, deploymentSchema } from "../src/contracts/schemas.js";
import { workerAdmissionPublicKeyFingerprint } from "../src/coordinator/worker-admission.js";
import { createCoordinator } from "../src/coordinator/server.js";
import { mergeCurrentSessionEvidence, stripWorkerDeclaredEvidence } from "../src/coordinator/evidence-authority.js";
import { sha256Text } from "../src/core/json.js";
import { MUSE_MODEL, museDeployment, museProfile } from "../src/contracts/muse.js";
import type { InferenceAdapter } from "../src/adapters/base.js";
import type { NativeReplicaSlot } from "../src/worker/native-replica-slot.js";
import { MagnitudeReplica } from "../src/node/magnitude-replica.js";
import { combineReplicaSlots } from "../src/worker/native-replica-slot.js";
import { WorkerAgent } from "../src/worker/agent.js";
import { generateWorkerAdmissionCredential, workerAdmissionSigner } from "../src/worker/admission-credential.js";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});
const model = "mycellios-magnitude-350m";
const profile: MagnitudeProfile = {
  model, version: "0.3.41", modelDigest: sha256Text("GGUF-sample"), precision: "q8_0", layers: 16,
  backend: "cpu", deviceName: "fixture", memoryMiB: 512, contextLimit: 2048,
};
const buildSourceId = `sha256:${"b".repeat(64)}` as const;
const reference = "Reference answer.";
const request = { model, messages: [{ role: "user" as const, content: "Say hello" }], max_tokens: 16, temperature: 0 };
const localId = "local:sample:123";

const gpuProfile: MagnitudeProfile = { ...profile, backend: "cuda", deviceName: "Fixture GPU" };
const credits = { hostFingerprintSha256: sha256Text("host"), gpuFingerprintSha256: sha256Text("gpu") };

async function fixture(nodeId: string, wait = 5, response = reference, selected = profile) {
  const dir = await mkdtemp(join(tmpdir(), "magnitude-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const ggufPath = join(dir, "sample.gguf");
  await writeFile(ggufPath, "GGUF-sample");
  const state = { id: "instance1", enabled: true, usage: true, calls: [] as Record<string, unknown>[] };
  const server = createServer(async (req, res) => {
    if (req.url === "/health") return res.end(JSON.stringify({ service: "magnitude-acn", id: state.id, version: profile.version,
      state: { _tag: "Ready", hardware: { backend: selected.backend, cpuModel: profile.deviceName, gpuCount: Number(selected.backend === "cuda") } } }));
    if (req.url === "/inference/v1/models") return res.end(JSON.stringify({
      data: [{ id: localId, owned_by: "folder", context_length: 8192, description: "Found in " + dir }],
    }));
    let body = "";
    for await (const part of req) body += part;
    const input = JSON.parse(body);
    state.calls.push(input);
    const text = input.messages[0].content === DEPLOYMENT_CANARY_CHALLENGE_PROMPT ? response : nodeId;
    await delay(wait);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const frame = (data: unknown) => "data: " + JSON.stringify({ model: localId, ...data as object }) + "\n\n";
    res.end(frame({ choices: [{ index: 0, delta: { content: text } }] })
      + frame({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      + (state.usage ? frame({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 4 } }) : "") + "data: [DONE]\n\n");
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  cleanup.push(async () => { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); });
  const port = (server.address() as { port: number }).port;
  const replica = new MagnitudeReplica({ profile: selected, ggufPath, port, localId }, { nodeId, buildSourceId, enabled: () => state.enabled });
  await replica.refresh();
  return { nodeId, replica, state, ggufPath, gpu: selected.backend === "cuda" };
}

const approve = (nodeId: string) => ({ nodeId, profile, buildSourceId, answerDigest: sha256Text(reference), outputTokens: 4 });
function approvals(entries: unknown[]) { vi.stubEnv("MYCELLIOS_MAGNITUDE_APPROVALS", JSON.stringify(entries)); }
async function network(nodes: Array<{ nodeId: string; replica: NativeReplicaSlot & { start(): void; stop(): void };
  gpu?: boolean; physical?: typeof credits }>, catalogModel = model) {
  const networkToken = "magnitude-local-test-only";
  const headers = { authorization: "Bearer " + networkToken };
  const runtime = await createCoordinator({
    networkToken, mobileJoinToken: networkToken,
    host: "127.0.0.1", port: 0, databasePath: ":memory:", requestTimeoutMs: 120_000, allowDevelopmentAdapters: false,
    mobileAssetsPath: resolve("tests/fixtures/mobile-assets"), landingAssetsPath: resolve("tests/fixtures/landing-assets"),
  });
  cleanup.push(() => runtime.close());
  const address = await runtime.app.listen({ host: "127.0.0.1", port: 0 });
  for (const { nodeId, replica, gpu, physical = credits } of nodes) {
    replica.start();
    const signer = workerAdmissionSigner(generateWorkerAdmissionCredential());
    await runtime.database.raw.prepare(`INSERT INTO node_ownership
      (identity_kind,identity_id,account_id,credential_fingerprint,status,generation,created_at,updated_at)
      VALUES ('device',?,'fixture',?,'active',1,?,?)`).run(nodeId, workerAdmissionPublicKeyFingerprint(signer.publicKey), Date.now(), Date.now());
    const agent = new WorkerAgent(workerConfigSchema.parse({
      region: "test", offeredVramMb: 4096, limits: { maxConcurrency: 2, pauseWhenForeground: false },
      adapter: { kind: "mycellios-native", model: "mycellios-native-control" },
    }), {
      coordinatorUrl: address, heartbeatIntervalMs: 100, reconnect: false, advertiseDeployment: false,
      nativeReplica: replica, exclusiveReplica: catalogModel === MUSE_MODEL, agentVersion: "test", identity: { kind: "device", id: nodeId },
      admissionSigner: signer,
      buildIdentity: { schema: "mycellios-native-build-provenance/1", version: "test", sourceId: buildSourceId },
      hardwareProbe: async () => ({ hostname: nodeId, platform: process.platform, ramMb: 8192, gpus: gpu
        ? [{ id: "gpu-0", vendor: "nvidia", model: gpuProfile.deviceName, physicalVramMb: 4096 }] : [] }),
      offeredHostMemoryBytes: () => 4 * 1024 ** 3,
      distributedExecutor: {
        nodeId, stageHost: nodeId + ".relay", stagePort: 9800, computeMode: gpu ? "gpu-only" : "cpu-only", cpuEligible: !gpu,
        ...(gpu ? {
          physicalIdentity: { schema: "gdlp-worker-physical-identity/1" as const, provider: "generic" as const,
            providerMachineFingerprintSha256: sha256Text("machine"), hostFingerprintSha256: physical.hostFingerprintSha256,
            gpuFingerprintsSha256: [physical.gpuFingerprintSha256], attestedAt: new Date().toISOString() },
          acceleration: { schema: "mycellios-accelerator-diagnostics/1" as const, appVersion: "test",
            state: "gpu-ready" as const, backend: "cuda" as const, deviceName: gpuProfile.deviceName,
            gpuVendor: "nvidia", gpuModel: gpuProfile.deviceName, phase: "ready" as const, progressPct: 100,
            issueCode: null, issueSummary: null, retryable: false, retryAttempt: 0, nextRetryAt: null,
            updatedAt: new Date().toISOString(), recentEvents: [] },
        } : {}),
        launchAgent: { id: nodeId, async start() { throw new Error("unexpected launch"); } }, directTransport: { enabled: false },
      },
      logger: { info() {}, warn() {}, error() {} },
    });
    const run = agent.start().catch(error => error);
    cleanup.push(async () => { replica.stop(); await agent.stop(); const error = await run; if (error) throw error; });
  }
  async function advertised() {
    const catalog = await (await fetch(address + "/v1/models", { headers })).json() as { data: Array<{ id: string; x_replicas: number }> };
    return catalog.data.find(d => d.id === catalogModel)?.x_replicas ?? 0;
  }
  async function chat() {
    const res = await fetch(address + "/v1/chat/completions", { method: "POST",
      headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(request) });
    const data = await res.json() as { choices: Array<{ message: { content: string } }>; usage: { completion_tokens: number } };
    expect(res.status, JSON.stringify(data)).toBe(200);
    return data;
  }
  await vi.waitFor(() => expect(runtime.hub.connectedWorkerIds().size).toBe(nodes.length), { timeout: 5000 });
  return { runtime, advertised, chat };
}

it("measures authenticated replicas, prefers the faster node, respects pause and blocks CPU payments", async () => {
  const fast = await fixture("fast");
  const slow = await fixture("slow", 140);
  approvals([approve("fast"), approve("slow")]);
  const { runtime, advertised, chat } = await network([slow, fast]);
  await vi.waitFor(async () => expect(await advertised()).toBe(2), { timeout: 6000 });
  expect(fast.state.calls).toHaveLength(4);
  expect(slow.state.calls).toHaveLength(4);
  const workers = await runtime.store.listWorkers();
  const worker = workers.find(w => w.identityId === "fast")!;
  const current = worker.capabilities;
  const deployment = current.deployments[0]!;
  const session = runtime.hub.currentWorkerSessionId(worker.id)!;
  expect(verifiedMagnitude(worker, deployment, session, Date.now())).toBe(true);
  expect(verifiedMagnitude(worker, deployment, session, Date.now(), true)).toBe(false);
  expect(verifiedMagnitude(worker, deployment, "other", Date.now())).toBe(false);
  expect(verifiedMagnitude(worker, { ...deployment, activationId: "new" }, session, Date.now())).toBe(false);
  expect(verifiedMagnitude(worker, { ...deployment, tokensPerSecond: 99999 }, session, Date.now())).toBe(false);
  const drift = structuredClone(current);
  drift.distributedExecutor!.nodeId = "other";
  expect(mergeCurrentSessionEvidence(worker.id, session, drift, current).deployments[0]?.canaryEvidence).toBeUndefined();
  expect(verifiedMagnitude(worker, deployment, session, Date.now() + 8 * 86400000)).toBe(false);
  expect(stripWorkerDeclaredEvidence(current).deployments[0]).toMatchObject({ verificationState: "pending", tokensPerSecond: 1 });
  const changed = structuredClone(current);
  changed.buildIdentity!.sourceId = `sha256:${"a".repeat(64)}`;
  expect(mergeCurrentSessionEvidence(worker.id, session, changed, current).deployments[0]?.canaryEvidence).toBeUndefined();
  await expect(runtime.service.submit(request, undefined, undefined, undefined, { requireSettlementEvidence: true }))
    .rejects.toMatchObject({ code: "settlement_evidence_unavailable" });
  const data = await chat();
  expect(data.choices[0]?.message.content).toBe("fast");
  expect(data.usage).toMatchObject({ prompt_tokens: 7, completion_tokens: 4 });
  expect(fast.state.calls.at(-1)).toEqual({ model: localId, messages: request.messages, temperature: 0, max_tokens: 16,
    top_p: 1, stream: true, stream_options: { include_usage: true } });
  fast.state.enabled = false;
  await vi.waitFor(async () => {
    expect((await runtime.store.getWorker(worker.id))?.capabilities.deployments).toHaveLength(0);
    expect(await advertised()).toBe(1);
  }, { timeout: 3000 });
  expect((await chat()).choices[0]?.message.content).toBe("slow");
  for (const invalid of [[], [approve("slow"), approve("slow")], [approve("slow"), {
    ...approve("fast"), profile: { ...profile, modelDigest: sha256Text("different") },
  }]]) {
    approvals(invalid);
    expect(await advertised()).toBe(0);
  }
}, 20000);

it("does not qualify an unknown device or a mismatching reference", async () => {
  const wrong = await fixture("wrong", 4, "different");
  const unknown = await fixture("unknown");
  approvals([approve("wrong")]);
  const { advertised } = await network([wrong, unknown]);
  await vi.waitFor(() => expect(wrong.state.calls.length).toBe(4), { timeout: 3000 });
  await delay(200);
  expect(unknown.state.calls).toHaveLength(0);
  expect(await advertised()).toBe(0);
}, 10000);

it("admits only one lease and withdraws the slot when a distributed stage takes priority", async () => {
  const { replica, state } = await fixture("slot", 500);
  const other = { deployments: () => [], adapterFor: () => null, cancel: vi.fn(async () => {}) };
  const slots = combineReplicaSlots(other, replica)!;
  expect(slots.adapterFor(model, sha256Text("wrong"))).toBeNull();
  const adapter = slots.adapterFor(model, profile.modelDigest)!;
  const lease = { id: "l", deadline: Date.now() + 5000 };
  const signal = new AbortController().signal;
  const run = adapter.generate({ jobId: "j", request, lease }, signal)[Symbol.asyncIterator]().next();
  const rejected = expect(run).rejects.toThrow("magnitude_replica_unavailable");
  await vi.waitFor(() => expect(state.calls).toHaveLength(1));
  expect(slots.deployments()[0]?.freeSlots).toBe(0);
  expect(slots.adapterFor(model, profile.modelDigest)).toBeNull();
  replica.withdraw();
  await rejected;
  expect(slots.deployments()).toHaveLength(0);
  await slots.cancel("j");
  expect(other.cancel).toHaveBeenCalledWith("j");
});

it("withdraws changed GGUFs and service instances and rejects leases without usage or a live deadline", async () => {
  const { state, replica, ggufPath } = await fixture("single");
  const deployment = replica.deployments()[0]!;
  expect(deploymentSchema.safeParse({ ...deployment, adapter: "mock" }).success).toBe(false);
  expect(deploymentSchema.safeParse({ ...deployment, model: "native" }).success).toBe(false);
  const generate = async (deadline: number) => {
    for await (const _ of replica.generate({ jobId: "job", request, lease: { id: "lease", deadline } }, new AbortController().signal)) { /* consume */ }
  };
  await expect(generate(Date.now() - 1)).rejects.toThrow();
  state.id = "changed";
  await expect(generate(Date.now() + 5000)).rejects.toThrow();
  expect(state.calls).toHaveLength(0);
  await replica.refresh();
  expect(replica.deployments()[0]?.activationId).not.toBe(deployment.activationId);
  state.usage = false;
  await expect(generate(Date.now() + 5000)).rejects.toThrow();
  expect(replica.deployments()).toHaveLength(0);
  await writeFile(ggufPath, "different");
  await replica.refresh();
  expect(replica.deployments()).toHaveLength(0);
});

it.skipIf(!process.env.MYCELLIOS_MAGNITUDE_TEST_PORT || !process.env.MYCELLIOS_MAGNITUDE_TEST_PATH || !process.env.MYCELLIOS_MAGNITUDE_TEST_MODEL)(
  "qualifies a real local Magnitude 0.3.41 LFM2.5-350M Q8 CPU instance and completes a network lease", async () => {
    const actual = { ...profile, memoryMiB: 2048, deviceName: process.env.MYCELLIOS_MAGNITUDE_TEST_CPU ?? "AMD EPYC-Rome Processor",
      modelDigest: "sha256:be036a757295e550098b85e13f6af2735d0fa73b41e1156a40c7d8e8e32a5766" };
    const nodeId = "real-test";
    approvals([{ ...approve(nodeId), profile: actual, answerDigest: "sha256:5e6e015761dac53d704dd6e59e81a9c9fc45b395f2a55d97f688e19e7780f083", outputTokens: 54 }]);
    const replica = new MagnitudeReplica({ profile: actual, port: Number(process.env.MYCELLIOS_MAGNITUDE_TEST_PORT), ggufPath: process.env.MYCELLIOS_MAGNITUDE_TEST_PATH,
      localId: process.env.MYCELLIOS_MAGNITUDE_TEST_MODEL }, { nodeId, buildSourceId, enabled: () => true });
    await replica.refresh();
    expect(replica.deployments()).toHaveLength(1);
    const { advertised, chat } = await network([{ nodeId, replica }]);
    await vi.waitFor(async () => expect(await advertised()).toBe(1), { timeout: 300000, interval: 500 });
    const result = await chat();
    expect(result.usage.completion_tokens).toBeGreaterThan(0);
    expect(result.choices[0]?.message.content.trim()).toBeTruthy();
  }, 400000);

const postgresUrl = process.env.MYCELLIOS_REFERRAL_TEST_POSTGRES_URL;
it.skipIf(!postgresUrl)("settles a simulated approved GPU lease only once against an isolated PostgreSQL reservation", async () => {
  const sql = postgres(postgresUrl!, { max: 1, onnotice: () => {} });
  const schema = "magnitude_test_" + Math.random().toString(36).slice(2);
  cleanup.push(async () => { await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await sql.end(); });
  await createContributionSchema(sql, schema);
  const db = await MeshDatabase.openPostgres(postgresUrl!, schema);
  cleanup.push(() => db.close());
  const ledger = new EconomicLedger(db, { receiptSigning: { keyId: "test", privateKey: generateKeyPairSync("ed25519").privateKey } });
  const wallet = new ContributionCreditWallet(db, ledger, true);
  await wallet.initialize();
  const api = new ApiAccessManager(db, { starterTokens: 0, requestsPerMinute: 100, maxConcurrent: 10, maxActiveKeys: 2 }, {}, true);
  await api.getOrCreateAccount("payer");
  await api.getOrCreateAccount("owner");
  const nodeId = "simulated-gpu";
  await db.raw.prepare(`INSERT INTO node_ownership
    (identity_kind,identity_id,account_id,credential_fingerprint,status,generation,created_at,updated_at)
    VALUES ('device',?,'owner','fixture','active',1,?,?)`).run(nodeId, Date.now(), Date.now());
  await db.raw.prepare(`INSERT INTO economic_promotional_grants
    (id,account_id,issued_by,reason,amount_microunits,created_at,expires_at) VALUES ('test','payer','test','test',2000,?,?)`)
    .run(Date.now(), Date.now() + 600000);
  const usage = await api.beginUsage("payer", null, request, true);
  await ledger.registerPricingPolicy({ modelId: model, routeClass: "distributed-pipeline", version: 1, inputMicrounitsPerToken: 1,
    outputMicrounitsPerToken: 1, platformFeeBps: 2000, effectiveAt: 1, retiredAt: null });
  await expect(wallet.reserve(usage.id, "payer", request)).rejects.toThrow("contribution_pricing_unavailable");
  await ledger.registerPricingPolicy({ modelId: model, routeClass: "remote-replica", version: 1, inputMicrounitsPerToken: 2,
    outputMicrounitsPerToken: 4, platformFeeBps: 2000, effectiveAt: 1, retiredAt: null });
  await wallet.reserve(usage.id, "payer", request);
  const device = await fixture(nodeId, 5, reference, gpuProfile);
  const entry = { ...approve(nodeId), profile: gpuProfile };
  approvals([entry]);
  const { runtime, advertised } = await network([device]);
  await vi.waitFor(async () => expect(await advertised()).toBe(1), { timeout: 4000 });
  const submit = () => runtime.service.submit(request, undefined, undefined, undefined, { requireSettlementEvidence: true });
  await expect(submit()).rejects.toMatchObject({ code: "settlement_evidence_unavailable" });
  approvals([{ ...entry, credits }]);
  const handle = await submit();
  const errors = vi.fn();
  const settle = createInferenceSettlement({ store: runtime.store, hub: runtime.hub, economicLedger: ledger,
    creditWallet: wallet, physicalContributionEvidence: new PhysicalContributionEvidenceAuthority(db),
    logger: { error: errors, warn: errors } });
  for await (const event of handle.events) {
    if (event.type === "failed") throw new Error(event.code);
    if (event.type !== "completed") continue;
    const { jobId, metrics, networkTrace, recovery } = event.result;
    expect(networkTrace?.stages[0]).toMatchObject({ deviceType: "gpu", nodeId });
    const input = { userId: "payer", jobId, modelId: model, routeClass: "replica" as const,
      inputTokens: metrics.inputTokens, outputTokens: metrics.outputTokens, networkTrace: networkTrace!,
      recovery: recovery!, executionReceiptId: sha256Text("test-execution") };
    await settle(input);
    expect(await db.raw.prepare("SELECT COUNT(*) AS total FROM economic_contribution_evidence").get()).toMatchObject({ total: 0 });
    expect((await wallet.summary("account", "payer")).balanceMicrounits).toBe(2000);
    await wallet.attach(usage.id, jobId);
    approvals([{ ...entry, credits: { ...credits, gpuFingerprintSha256: sha256Text("changed") } }]);
    await settle({ ...input, funded: true });
    expect(errors).toHaveBeenCalledTimes(1);
    expect((await wallet.summary("account", "owner")).balanceMicrounits).toBe(0);
    approvals([{ ...entry, credits }]);
    await settle({ ...input, funded: true });
    expect(errors).toHaveBeenCalledTimes(1);
    await settle({ ...input, funded: true });
  }
  await wallet.assertSettled(usage.id);
  expect((await wallet.summary("account", "payer")).balanceMicrounits).toBe(1970);
  expect((await wallet.summary("account", "owner")).balanceMicrounits).toBe(24);
  expect(await wallet.reserved("payer")).toBe(0);
  expect(await db.raw.prepare("SELECT COUNT(*) AS total FROM economic_settlement_receipts").get()).toMatchObject({ total: 1 });
}, 20000);

it.skipIf(!postgresUrl)("routes paid Muse to four individually approved simulated devices and settles each receipt once", async () => {
  const profile = museProfile.parse({ ...gpuProfile, model: MUSE_MODEL, binarySha256: "b".repeat(64) });
  const entries = ["salad-1", "salad-2", "salad-3", "vast-1"].map(nodeId => ({
    ...approve(nodeId), profile, credits: {
      hostFingerprintSha256: sha256Text("host-" + nodeId), gpuFingerprintSha256: sha256Text("gpu-" + nodeId),
    },
  }));
  const configure = (value: typeof entries) => vi.stubEnv("MYCELLIOS_MUSE_APPROVALS", JSON.stringify(value));
  configure(entries);
  const nodes = entries.map(({ nodeId, credits: physical }) => {
    const deployment = museDeployment(profile, nodeId, buildSourceId, sha256Text(nodeId));
    const adapter: InferenceAdapter = {
      kind: "muse", async cancel() {}, async warm() {},
      async probe() { return { kind: "muse", models: [MUSE_MODEL], streaming: true, embeddings: false, reranking: false }; },
      async metrics() { return { ready: true, activeJobs: 0, loadedModels: [MUSE_MODEL] }; },
      async *generate(job) {
        await delay(10);
        yield { index: 0, text: job.lease ? nodeId : reference, finishReason: "stop" as const,
          metrics: { inputTokens: 7, outputTokens: 4 } };
      },
    };
    const replica = { start() {}, stop() {}, async cancel() {}, deployments: () => [deployment],
      adapterFor: (id: string, digest: string) => id === MUSE_MODEL && digest === profile.modelDigest ? adapter : null };
    return { nodeId, gpu: true, replica, physical };
  });
  const { runtime, advertised } = await network(nodes, MUSE_MODEL);
  await vi.waitFor(async () => expect(await advertised()).toBe(4), { timeout: 7000 });
  expect((await runtime.store.listWorkers()).every(w => w.capabilities.distributedExecutor?.exclusiveReplica)).toBe(true);
  const chat = { ...request, model: MUSE_MODEL };
  await expect(runtime.service.submit(chat)).rejects.toMatchObject({ code: "contribution_funding_required" });
  const submit = () => runtime.service.submit(chat, undefined, undefined, undefined,
    { requireSettlementEvidence: true, ownerAccountId: "payer" });
  configure(entries.map(e => ({ ...e, credits })));
  await expect(submit()).rejects.toThrow();
  configure(entries);
  const sql = postgres(postgresUrl!, { max: 1, onnotice: () => {} });
  const schema = "muse_test_" + Math.random().toString(36).slice(2);
  cleanup.push(async () => { await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await sql.end(); });
  await createContributionSchema(sql, schema);
  const db = await MeshDatabase.openPostgres(postgresUrl!, schema);
  cleanup.push(() => db.close());
  const ledger = new EconomicLedger(db, { receiptSigning: { keyId: "test", privateKey: generateKeyPairSync("ed25519").privateKey } });
  await ledger.registerDefaultInternalPricing();
  const wallet = new ContributionCreditWallet(db, ledger, true);
  await wallet.initialize();
  const api = new ApiAccessManager(db, { starterTokens: 0, requestsPerMinute: 100, maxConcurrent: 10, maxActiveKeys: 2 }, {}, true);
  await api.getOrCreateAccount("payer");
  await api.getOrCreateAccount("fixture");
  await db.raw.prepare(`INSERT INTO economic_promotional_grants
    (id,account_id,issued_by,reason,amount_microunits,created_at,expires_at) VALUES ('test','payer','test','test',2000,?,?)`)
    .run(Date.now(), Date.now() + 600000);
  const errors = vi.fn();
  const settle = createInferenceSettlement({ store: runtime.store, hub: runtime.hub, economicLedger: ledger,
    creditWallet: wallet, physicalContributionEvidence: new PhysicalContributionEvidenceAuthority(db),
    logger: { error: errors, warn: errors } });
  for (const entry of entries) {
    const { nodeId } = entry;
    const owner = await runtime.database.getNodeOwnership("device", nodeId);
    await db.raw.prepare(`INSERT INTO node_ownership
      (identity_kind,identity_id,account_id,credential_fingerprint,status,generation,created_at,updated_at)
      VALUES ('device',?,'fixture',?,'active',1,?,?)`).run(nodeId, owner!.credentialFingerprint, Date.now(), Date.now());
    configure([entry]);
    const usage = await api.beginUsage("payer", null, chat, true);
    await wallet.reserve(usage.id, "payer", chat);
    const handle = await submit();
    for await (const event of handle.events) {
      if (event.type === "failed") throw new Error(event.code);
      if (event.type !== "completed") continue;
      const { jobId, metrics, networkTrace, recovery } = event.result;
      expect(networkTrace?.stages[0]).toMatchObject({ deviceType: "gpu", nodeId });
      await wallet.attach(usage.id, jobId);
      const input = { userId: "payer", funded: true, jobId, modelId: MUSE_MODEL, routeClass: "replica" as const,
        inputTokens: metrics.inputTokens, outputTokens: metrics.outputTokens, networkTrace: networkTrace!,
        recovery: recovery!, executionReceiptId: sha256Text(jobId) };
      await settle(input);
      await settle(input);
    }
    expect(errors.mock.calls).toEqual([]);
    await wallet.assertSettled(usage.id);
  }
  expect((await wallet.summary("account", "payer")).balanceMicrounits).toBe(1992);
  expect((await wallet.summary("account", "fixture")).balanceMicrounits).toBe(4);
  expect(await wallet.reserved("payer")).toBe(0);
  expect(await db.raw.prepare("SELECT COUNT(DISTINCT node_id) AS total FROM economic_credit_transfers").get()).toMatchObject({ total: 4 });
}, 30000);
