import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { saladSyncEnvelope, type SaladOperatorView } from "../src/contracts/salad-group.js";
import { NodeEnrollmentStore } from "../src/coordinator/node-enrollment-store.js";
import { NodeOwnerPolicy } from "../src/coordinator/node-owner-policy.js";
import { NodeOwnershipTransferStore } from "../src/coordinator/node-ownership-transfer-store.js";
import { SaladGroupStore } from "../src/coordinator/salad-group-store.js";
import { createCoordinator } from "../src/coordinator/server.js";
import { SupabaseAuthService } from "../src/coordinator/supabase-auth.js";
import { WorkerAdmissionAuthority } from "../src/coordinator/worker-admission.js";
import { MeshDatabase } from "../src/storage/database.js";
import { groupRequest, personalDevice, replica } from "./fixtures/salad-group.js";

const account = "owner";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0)) await close(); });

async function setup(limit = 4) {
  const db = await MeshDatabase.open(":memory:");
  cleanups.push(() => db.close());
  const originalKey = replica().device;
  const anchor = await personalDevice(db, account, originalKey);
  const store = new SaladGroupStore(db, new NodeOwnerPolicy(db, { limit }));
  const req = groupRequest(account, anchor);
  const approve = async () => {
    await store.approve(account, req.code, req.confirmation);
    return (await store.status(req.status())).revision;
  };
  return { db, anchor, originalKey, store, req, approve };
}

describe("revocable, offline Salad membership", () => {
  it("requires explicit consent by the enrolled owner and a fresh signed invitation", async () => {
    const { store, anchor, req, approve } = await setup();
    expect(await store.review(account, req.code)).toMatchObject({ name: "three", maxNodes: 3 });
    expect(await store.get(account)).toBeNull();
    await expect(store.status(req.status())).rejects.toMatchObject({ status: 404 });
    await expect(store.review("wrong", req.code)).rejects.toMatchObject({ status: 403 });
    await expect(store.review("wrong", groupRequest("wrong", anchor).code)).rejects.toMatchObject({ status: 403 });
    await expect(store.review(account, groupRequest(account, anchor, Date.now() - 130_000).code))
      .rejects.toMatchObject({ status: 410 });
    await expect(store.review(account, req.encode({ ...req.grant, expiresAt: Date.now() + 90_000_000 })))
      .rejects.toMatchObject({ status: 410 });
    const tampered = JSON.parse(Buffer.from(req.code, "base64url").toString());
    tampered.body.name = "other";
    await expect(store.review(account, Buffer.from(JSON.stringify(tampered)).toString("base64url")))
      .rejects.toMatchObject({ status: 403 });
    await expect(store.approve(account, req.code, "wrong")).rejects.toMatchObject({ status: 403 });
    const head = await approve();
    expect(await approve()).toBe(head);
    const second = groupRequest(account, anchor);
    await expect(store.approve(account, second.code, second.confirmation)).rejects.toMatchObject({ status: 409 });
    await expect(store.revoke("wrong", req.grant.grantId)).rejects.toMatchObject({ status: 404 });
    expect(await store.get("wrong")).toBeNull();
  });

  it("checks every fresh proof, retains temporary outages, retires missing placements and never reuses keys", async () => {
    const { req, store, db, anchor, approve } = await setup();
    const [a, b, c] = [replica(), replica(), replica()] as const;
    const first = req.sync(await approve(), [a, b, c]);
    const old = await store.sync(first);
    expect(old.members).toHaveLength(3);
    await expect(store.sync(first)).rejects.toMatchObject({ status: 409 });
    const same = await store.sync(req.sync(old.revision, [c, a, b]));
    expect(same.revision).toBe(old.revision);
    const priorId = old.members.find(m => m.instance === a.instance)!.nodeId;
    const replaced = replica();
    const current = await store.sync(req.sync(old.revision, [replaced, { ...b, ready: false }, c]));
    expect(current.members).toHaveLength(3);
    expect(current.members.find(m => m.instance === b.instance)).toMatchObject({ ready: false });
    expect(current.members.find(m => m.instance === replaced.instance)?.fingerprint).toBe(replaced.device.fingerprint);
    expect(await db.getNodeOwnership("device", priorId)).toMatchObject({ status: "revoked", generation: 2 });
    expect((await db.nodeIdentityEvents("device", priorId)).map(e => e.eventType))
      .toEqual(["salad.device.enrolled", "salad.device.retired"]);
    await expect(store.sync(req.sync(current.revision, [a]))).rejects.toMatchObject({ code: "salad_group_key_in_use" });
    await expect(store.sync(req.sync(current.revision, [{ ...b, ready: false }, { ...replica(), gpu: b.gpu }])))
      .rejects.toMatchObject({ code: "salad_group_duplicate_device" });
    expect((await store.status(req.status())).revision).toBe(current.revision);
    for (const m of current.members) {
      expect(await db.getNodeOwnership("device", m.nodeId)).toMatchObject({ status: "active", accountId: account });
      expect(await db.getWorkerAdmissionCredential("device", m.nodeId)).toBeNull();
    }
    const pending = req.sync(current.revision, [replica()]);
    const result = await store.revoke(account, req.grant.grantId);
    expect(result).toMatchObject({ status: "revoked", members: [] });
    expect((await store.revoke(account, req.grant.grantId)).status).toBe("revoked");
    await expect(store.sync(pending)).rejects.toMatchObject({ status: 403 });
    await expect(approve()).rejects.toMatchObject({ status: 409 });
    await expect(store.approve(account, req.encode({ ...req.grant, grantId: randomUUID() }), req.confirmation))
      .rejects.toMatchObject({ status: 409 });
    expect(await db.getNodeOwnership("device", anchor.nodeId)).toMatchObject({ status: "active" });
    for (const m of current.members) expect((await db.getNodeOwnership("device", m.nodeId))?.status).toBe("revoked");
    const fresh = groupRequest(account, anchor);
    expect((await store.approve(account, fresh.code, fresh.confirmation)).members).toEqual([]);
  });

  it("requires a new key after a physical replacement even on the same placement", async () => {
    const { req, store, db, approve } = await setup();
    const original = replica();
    const first = await store.sync(req.sync(await approve(), [original]));
    const replacement = { ...original, gpu: replica().gpu };
    await expect(store.sync(req.sync(first.revision, [replacement]))).rejects.toMatchObject({ status: 409 });
    const next = await store.sync(req.sync(first.revision, [{ ...replacement, device: replica().device }]));
    expect(next.members[0]!.nodeId).not.toBe(first.members[0]!.nodeId);
    expect((await db.getNodeOwnership("device", first.members[0]!.nodeId))?.status).toBe("revoked");
  });

  it("denies ambiguous, stale, altered and over-capacity batches without partial writes", async () => {
    const { req, store, approve, db } = await setup(2);
    const head = await approve();
    const a = replica(), b = replica();
    const first = req.sync(head, [a]);
    const altered = req.sync(head, [a]);
    altered.body.inventory[0]!.proof = first.body.inventory[0]!.proof;
    await expect(store.sync(req.envelope(altered.body))).rejects.toMatchObject({ code: "salad_group_device_binding" });
    const badKey = req.sync(head, [a]);
    badKey.body.inventory[0]!.proof!.signature = first.signature;
    await expect(store.sync(req.envelope(badKey.body))).rejects.toMatchObject({ status: 403 });
    await expect(store.sync({ ...first, signature: altered.signature })).rejects.toMatchObject({ status: 403 });
    await expect(store.sync(req.envelope({ ...first.body, version: 6 }))).rejects.toMatchObject({ status: 403 });
    await expect(store.sync(req.sync(head, [a], Date.now() - 301_000))).rejects.toMatchObject({ status: 410 });
    await expect(store.sync(req.sync(head, [a], Date.now() + 60_000))).rejects.toMatchObject({ status: 410 });
    await expect(store.sync(req.sync(head, [a, { ...b, device: a.device }]))).rejects.toMatchObject({ status: 409 });
    await expect(store.sync(req.sync(head, [a, { ...b, machine: a.machine }]))).rejects.toMatchObject({ status: 400 });
    expect(saladSyncEnvelope.safeParse(req.sync(head, [a, b, replica(), replica()])).success).toBe(false);
    await expect(store.sync(req.sync(head, [a, b]))).rejects.toMatchObject({ code: "node_owner_limit_denied" });
    expect(await db.getNodeOwnershipByCredentialFingerprint(a.device.fingerprint)).toBeNull();
    expect(await db.getNodeOwnershipByCredentialFingerprint(b.device.fingerprint)).toBeNull();
    expect((await store.sync(req.sync(head, [{ ...b, ready: false }]))).members).toEqual([]);
    const accepted = await store.sync(first);
    expect((await store.sync(req.sync(accepted.revision, []))).members).toEqual([]);
  });

  it("withdraws the entire grant even after one member was independently retired", async () => {
    const { req, store, db, approve } = await setup();
    const { members } = await store.sync(req.sync(await approve(), [replica(), replica()]));
    await db.raw.prepare("UPDATE node_ownership SET status = 'revoked', generation = 2 WHERE identity_id = ?")
      .run(members[0]!.nodeId);
    expect((await store.revoke(account, req.grant.grantId)).status).toBe("revoked");
    expect((await db.getNodeOwnership("device", members[0]!.nodeId))?.generation).toBe(2);
    expect((await db.getNodeOwnership("device", members[1]!.nodeId))?.status).toBe("revoked");
    await expect(store.status(req.status())).rejects.toMatchObject({ status: 403 });
  });

  it("applies an expulsion immediately while still letting the owner revoke", async () => {
    const { req, store, db, anchor, originalKey, approve } = await setup();
    const active = await store.sync(req.sync(await approve(), [replica()]));
    await db.admitWorkerCredential({ identityKind: "device", identityId: anchor.nodeId, algorithm: "ed25519",
      publicKey: originalKey.key, fingerprint: anchor.fingerprint, protocolVersion: 1 });
    await db.revokeWorkerAdmissionCredential({ identityKind: "device", identityId: anchor.nodeId,
      expectedFingerprint: anchor.fingerprint, reason: "node_privacy_violation" });
    await expect(store.sync(req.sync(active.revision, [replica()]))).rejects.toMatchObject({ status: 403 });
    expect((await store.revoke(account, req.grant.grantId)).status).toBe("revoked");
  });

  it("rejects a corrupted ledger and will not update from a broken prior event", async () => {
    const { store, db, req, approve } = await setup();
    const head = await approve();
    const active = await store.sync(req.sync(head, [replica()]));
    const stream = "salad-group/" + req.grant.owner;
    await db.raw.prepare("UPDATE node_identity_events SET details_json = '{}' WHERE identity_id = ? AND generation = 1")
      .run(stream);
    await expect(store.sync(req.sync(active.revision, []))).rejects.toThrow("node_identity_event_digest_mismatch");
    await db.raw.prepare("UPDATE node_identity_events SET details_json = '{}' WHERE identity_id = ? AND generation = 2")
      .run(stream);
    await expect(store.status(req.status())).rejects.toThrow("node_identity_event_digest_mismatch");
    expect((await db.getNodeOwnership("device", active.members[0]!.nodeId))?.status).toBe("active");
  });

  it("keeps both managed ids and their fingerprints out of every individual worker path", async () => {
    const { db, req, store, approve } = await setup();
    const one = replica();
    const { members } = await store.sync(req.sync(await approve(), [one]));
    const id = members[0]!.nodeId;
    const transfers = new NodeOwnershipTransferStore(db);
    await expect(transfers.create({ nodeId: id, sourceAccountId: account, targetAccountId: "other",
      expectedGeneration: 1, expiresInSeconds: 120 })).rejects.toThrow("node_group_managed");
    const identity = { kind: "device" as const, id };
    const publicKey = { algorithm: "ed25519" as const, spki: one.device.key };
    const authority = new WorkerAdmissionAuthority(db);
    expect(() => authority.issue({ identity, publicKey, protocol: { min: 1, max: 1 },
      registrationDigest: one.device.fingerprint })).toThrow("Group membership");
    const pair = { identityKind: "device" as const, identityId: id, nonce: "", enrollmentToken: "",
      publicKeyFingerprint: one.device.fingerprint };
    expect(await new NodeEnrollmentStore(db).consume(pair)).toMatchObject({ state: "ownership-conflict" });
    const key = { identityKind: "device" as const, identityId: id, publicKey: one.device.key,
      fingerprint: one.device.fingerprint, algorithm: "ed25519" as const, protocolVersion: 1 };
    expect(await db.admitWorkerCredential({ ...key, fingerprint: replica().device.fingerprint }))
      .toEqual({ state: "group_managed" });
    const alias = { ...key, identityId: "other" };
    expect(await db.rotateWorkerAdmissionCredential({ ...alias, expectedFingerprint: "unrelated" }))
      .toEqual({ state: "fingerprint_in_use" });
    expect(await db.recoverWorkerAdmissionCredential({ ...alias, accountId: account }))
      .toEqual({ state: "fingerprint_in_use" });
    await store.revoke(account, req.grant.grantId);
    expect(await db.admitWorkerCredential({ ...alias, identityKind: "cell" })).toEqual({ state: "group_managed" });
  });

  it("keeps the account browser and signed operator HTTP boundaries separate", async () => {
    const auth = new SupabaseAuthService("https://auth.example.test", "service", (async input =>
      String(input).includes("/auth/v1/user") ? Response.json({ id: account, email: "owner@example.test" })
        : Response.json([{ role: "viewer" }])) as typeof fetch);
    const runtime = await createCoordinator({ host: "127.0.0.1", port: 0, databasePath: ":memory:",
      requestTimeoutMs: 2_000, apiAccessEnabled: false, networkToken: "network-secret" },
    { logger: false, supabaseAuthService: auth });
    cleanups.push(() => runtime.close());
    const req = groupRequest(account, await personalDevice(runtime.database, account));
    const path = "/v1/nodes/salad-group";
    const client = "/internal" + path;
    const headers = { authorization: "Bearer owner-session" };
    const post = (url: string, payload: object, authHeaders = headers) =>
      runtime.app.inject({ method: "POST", url, headers: authHeaders, payload });
    const read = () => runtime.app.inject({ method: "GET", url: path, headers });
    expect((await runtime.app.inject({ url: path })).statusCode).toBe(401);
    expect((await post(path + "/approve", { code: req.code, confirmation: req.confirmation },
      { authorization: "Bearer network-secret" })).statusCode).toBe(403);
    expect((await post(path + "/review", { code: req.code })).statusCode).toBe(200);
    expect((await read()).json()).toBeNull();
    expect((await post(path + "/approve", { code: req.code })).statusCode).toBe(400);
    const approved = await post(path + "/approve", { code: req.code, confirmation: req.confirmation });
    expect(approved.json()).toMatchObject({ status: "approved", members: [] });
    expect(approved.headers["cache-control"]).toBe("no-store");
    expect(approved.body).not.toContain(req.grant.owner);
    const signedPost = (url: string, payload: object) => runtime.app.inject({ method: "POST", url, payload });
    expect((await signedPost(client + "/status", {})).statusCode).toBe(400);
    const status = (await signedPost(client + "/status", req.status())).json<SaladOperatorView>();
    const sync = await signedPost(client + "/sync", req.sync(status.revision, [replica(), replica(), replica()]));
    expect(sync.json().members).toHaveLength(3);
    const registration = await signedPost("/internal/v1/workers/register", {
      identity: { kind: "device", id: sync.json().members[0].nodeId },
      capabilities: {
        region: "test", agentVersion: "test", deployments: [],
        limits: { maxConcurrency: 1, pauseWhenForeground: false },
        network: { coordinatorRttMs: 1, uplinkMbps: 10, downlinkMbps: 10 },
        gpus: [{ id: "gpu-0", vendor: "test", model: "Test",
          physicalVramMb: 4096, offeredVramMb: 4096, freeOfferedVramMb: 4096 }],
      },
    });
    expect(registration.statusCode).toBe(403);
    expect(registration.json().error.code).toBe("node_group_managed");
    const devices = () => runtime.app.inject({ method: "GET", url: "/v1/nodes", headers });
    expect((await devices()).json().data).toHaveLength(4);
    expect((await post("/v1/nodes/" + sync.json().members[0].nodeId + "/commands", {})).statusCode).toBe(409);
    expect((await post(path + "/revoke", { grantId: req.grant.grantId })).statusCode).toBe(400);
    expect((await post(path + "/revoke", { grantId: req.grant.grantId, confirmation: "REVOKE" })).json().status)
      .toBe("revoked");
    expect((await devices()).json().data).toHaveLength(1);
    expect((await signedPost(client + "/status", req.status())).statusCode).toBe(403);
  });
});
