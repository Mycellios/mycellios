import assert from "node:assert/strict";
import { createHash, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { saladGroupInvite, saladReviewInput, saladStatusEnvelope, saladSyncEnvelope } from "../src/contracts/salad-group.ts";
import { canonicalEvidenceJson } from "../src/core/json.ts";
import { createInvitation, cycle, loadGrant, newMemory, watch } from "./salad-pair-group.mjs";
import { canonical, digest, nonce } from "./salad-pair-transport.mjs";

const PROVIDER_KEY = "synthetic-provider-key";
const IMAGE = "sha256:" + "a".repeat(64);
const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function instance(n) {
  return { id: randomUUID(), machine_id: randomUUID(), version: 5, ready: true, state: "running",
    ssh_ip: "192.0.2." + n, ssh_port: 22, gpu: "GPU-" + randomUUID(),
    ssh_host_key_fingerprint: "SHA256:" + String(n).repeat(43) + " (ED25519)" };
}

const spki = key => key.export({ format: "der", type: "spki" });

function checkSignature(operatorKey, envelope) {
  const key = createPublicKey({ key: Buffer.from(operatorKey, "base64url"), format: "der", type: "spki" });
  assert(verify(null, Buffer.from(canonicalEvidenceJson(envelope.body)), key,
    Buffer.from(envelope.signature, "base64url")), "operator signature");
}

// A synthetic account, provider, coordinator and three replicas. No network or SSH.
async function world(t) {
  const directory = await mkdtemp(join(tmpdir(), "salad-group-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const anchorKey = generateKeyPairSync("ed25519").publicKey;
  const receipt = { id: digest("placement"), fingerprint: "sha256:" + digest(spki(anchorKey)),
    nodeId: "node-" + "b".repeat(32), owner: digest("synthetic-account") };
  await writeFile(join(directory, receipt.id + ".receipt"), JSON.stringify(receipt), { mode: 0o600 });

  const w = {
    directory, receipt, clock: 1_800_000_000_000, log: [], members: [], revision: 1,
    group: { id: randomUUID(), name: "contributors", replicas: 3, version: 5, pending_change: false,
      container: { image: "registry.example.test/node@" + IMAGE } },
    instances: [instance(1), instance(2), instance(3)],
    replicaKeys: new Map(), sealed: [], fail: new Set(), statusCode: 200, syncFault: undefined,
    invitation: undefined, onProve: undefined,
  };

  const view = () => {
    const { grantId, groupId, organization, project, name, version, imageDigest, operatorKey } = w.invitation;
    return { grantId, groupId, organization, project, name, version, imageDigest, maxNodes: 3,
      operatorFingerprint: "sha256:" + digest(Buffer.from(operatorKey, "base64url")),
      status: "approved", updatedAt: w.clock, members: w.members,
      revision: "sha256:" + digest("revision-" + w.revision) };
  };

  async function request(url, options) {
    if (url.startsWith("https://api.salad.com/")) {
      assert.equal(options.headers["Salad-Api-Key"], PROVIDER_KEY);
      w.log.push("provider");
      return Response.json(url.endsWith("/instances")
        ? { instances: w.instances.map(({ gpu, ...row }) => row) } : w.group);
    }
    const kind = url.split("/salad-group/")[1];
    assert.equal(url, "https://www.mycellios.com/internal/v1/nodes/salad-group/" + kind);
    assert.equal(options.redirect, "error");
    assert(!JSON.stringify(options).includes(PROVIDER_KEY) && !options.headers.authorization &&
      !options.headers.cookie, "coordinator requests carry no credential");
    const envelope = JSON.parse(options.body);
    assert.equal(options.body, canonicalEvidenceJson(envelope));
    (kind === "sync" ? saladSyncEnvelope : saladStatusEnvelope).parse(envelope);
    checkSignature(w.invitation.operatorKey, envelope);
    w.log.push(kind);
    if (kind === "status") {
      return w.statusCode === 200 ? Response.json(view()) : new Response(null, { status: w.statusCode });
    }
    w.lastSync = envelope.body;
    if (w.syncFault === "conflict") return new Response(null, { status: 409 });
    assert.equal(envelope.body.revision, view().revision);
    const members = envelope.body.inventory.flatMap(({ instance, machine, proof }) => {
      const current = w.members.find(m => m.instance === instance && m.machine === machine);
      if (current && (!proof || proof.gpu === current.gpu)) return [{ ...current, ready: proof !== null }];
      if (!proof) return [];
      return [{ nodeId: "salad-v1-" + randomUUID().replaceAll("-", ""), instance, machine, gpu: proof.gpu,
        fingerprint: "sha256:" + digest(Buffer.from(proof.publicKey, "base64url")), ready: true }];
    });
    if (JSON.stringify(members) !== JSON.stringify(w.members)) { w.members = members; w.revision++; }
    if (w.syncFault === "lost") throw Error("socket closed after commit");
    return Response.json(view());
  }

  // Stands in for the pinned SSH channel, the inventory probe and the receiver.
  async function ssh(row, _identity, _command, input) {
    const replica = w.instances.find(r => r.id === row.instance);
    if (w.fail.has(row.instance)) throw Error("salad_ssh_failed");
    if (input === undefined) {
      w.log.push("observe");
      return { instance: replica.id, machine: replica.machine_id, group: w.group.id,
        membership: "/default/" + w.group.id, gpu: replica.gpu };
    }
    const { mode, wrapKey, grant, ...signed } = JSON.parse(input.split("\n").at(-1));
    assert(!input.includes(PROVIDER_KEY));
    assert.equal(grant, w.invitation.grantId);
    const slot = [grant, signed.instance, signed.machine, signed.gpu].join();
    w.log.push(mode);
    if (mode === "prepare" && !w.replicaKeys.has(slot)) {
      w.replicaKeys.set(slot, { wrapKey, ...generateKeyPairSync("ed25519") });
    } else if (mode === "prepare") throw Error("salad_remote_probe_failed");
    const stored = w.replicaKeys.get(slot);
    if (!stored || stored.wrapKey !== wrapKey) throw Error("salad_remote_probe_failed");
    const body = { ...signed, mode, publicKey: spki(stored.publicKey).toString("base64url") };
    const response = { ...body,
      signature: sign(null, Buffer.from(canonical(body)), stored.privateKey).toString("base64url") };
    if (mode === "prove") w.onProve?.();
    return response;
  }

  w.deps = { request, ssh, providerKey: PROVIDER_KEY, now: () => w.clock,
    packet: async () => { w.log.push("packet"); return "{}"; },
    creds: async (operation, name, input) => {
      if (operation === "encrypt") { w.sealed.push(name); return "sealed:" + name + ":" + input; }
      assert(input.startsWith("sealed:" + name + ":"));
      return input.slice(("sealed:" + name + ":").length);
    } };
  w.invite = () => createInvitation({ directory, organization: "org", project: "project",
    group: "contributors", anchor: receipt.nodeId }, w.deps);
  return w;
}

const decode = url => JSON.parse(Buffer.from(url.split("#salad=")[1], "base64url").toString("utf8"));

async function approved(t) {
  const w = await world(t);
  const created = await w.invite();
  w.invitation = decode(created.reviewUrl).body;
  const grant = await loadGrant(w.directory, created.grantId, w.deps);
  const context = { directory: w.directory, identity: "/synthetic/key", memory: newMemory() };
  w.log.length = 0;
  w.run = () => cycle(grant, context, w.deps);
  w.grant = grant;
  w.context = context;
  return w;
}

const count = (w, name) => w.log.filter(x => x === name).length;

test("the invitation is a signed, owner-scoped public review link with its own sealed key", async t => {
  const w = await world(t);
  const first = await w.invite();
  const prefix = "https://www.mycellios.com/network?view=contribute#salad=";
  assert(first.reviewUrl.startsWith(prefix));
  saladReviewInput.parse({ code: first.reviewUrl.slice(prefix.length) });
  const envelope = saladGroupInvite.parse(decode(first.reviewUrl));
  checkSignature(envelope.body.operatorKey, envelope);
  assert.equal(envelope.body.owner, w.receipt.owner);
  assert.deepEqual(envelope.body.anchor, { nodeId: w.receipt.nodeId, fingerprint: w.receipt.fingerprint });
  assert.deepEqual([envelope.body.groupId, envelope.body.version, envelope.body.imageDigest],
    [w.group.id, 5, IMAGE]);
  assert(envelope.body.expiresAt - envelope.body.issuedAt <= 86_400_000);
  assert.equal(first.confirmation, first.operatorFingerprint.slice(-8));
  const second = decode((await w.invite()).reviewUrl).body;
  assert.notEqual(second.operatorKey, envelope.body.operatorKey);
  assert.notEqual(second.grantId, envelope.body.grantId);
  for (const file of await readdir(w.directory)) {
    const path = join(w.directory, file);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert(!(await readFile(path, "utf8")).includes(PROVIDER_KEY));
  }
  await assert.rejects(createInvitation({ directory: w.directory, organization: "org", project: "project",
    group: "contributors", anchor: "node-" + "c".repeat(32) }, w.deps), /salad_anchor_receipt/);
  w.group.container.image = "registry.example.test/node:latest";
  await assert.rejects(w.invite(), /salad_image_unpinned/);
});

test("status precedes any mutation and each proof is bound to the sync it travels in", async t => {
  const w = await approved(t);
  w.instances[2].ready = false;
  const result = await w.run();
  assert.equal(w.log[0], "status");
  assert(w.log.indexOf("sync") > w.log.lastIndexOf("prove"));
  assert.equal(result.view.members.length, 2);
  const body = w.lastSync;
  assert.deepEqual(body.inventory.map(x => x.instance), w.instances.map(x => x.id).sort(order));
  for (const { instance, machine, proof } of body.inventory) {
    if (instance === w.instances[2].id) { assert.equal(proof, null); continue; }
    const { grantId, groupId, revision, observedAt, nonce: outer } = body;
    assert.equal(proof.nonce, createHash("sha256").update(canonicalEvidenceJson({
      schema: "mycellios-salad-device-proof/1", grantId, groupId, revision, observedAt, nonce: outer,
      instance, machine })).digest("base64url"));
  }
  assert(result.view.members.every(m => m.fingerprint !== w.receipt.fingerprint));
});

test("watching an unchanged group repeats no SSH and a substitution is requalified", async t => {
  const w = await approved(t);
  await w.run();
  w.log.length = 0;
  assert.equal((await w.run()).synced, false);
  assert.deepEqual(w.log, ["status", "provider", "provider"]);

  const gone = w.instances[0].id;
  w.instances[0] = instance(4);
  w.log.length = 0;
  const result = await w.run();
  assert.equal(result.synced, true);
  assert(!result.view.members.some(m => m.instance === gone));
  assert.equal(result.view.members.length, 3);
  assert.deepEqual([count(w, "observe"), count(w, "prepare"), count(w, "prove"), count(w, "packet")], [1, 1, 3, 0]);
});

test("a physical swap under the same machine and instance is checked with a new key", async t => {
  const w = await approved(t);
  const first = await w.run();
  const row = w.instances[0];
  const previous = first.view.members.find(m => m.instance === row.id);
  w.clock += 3_600_001;
  row.gpu = "GPU-" + randomUUID();
  const next = await w.run();
  const changed = next.view.members.find(m => m.instance === row.id);
  assert.equal(changed.gpu, row.gpu);
  assert.notEqual(changed.fingerprint, previous.fingerprint);
  assert.notEqual(changed.nodeId, previous.nodeId);
});

test("partial readiness still detaches stale members and a failed probe loses none", async t => {
  const w = await approved(t);
  await w.run();
  const [kept, failing, removed] = w.instances;
  kept.ready = false;
  w.fail.add(failing.id);
  w.instances = [kept, failing];
  const result = await w.run();
  assert.deepEqual(result.view.members.map(m => m.instance).sort(order), [kept.id, failing.id].sort(order));
  assert(result.view.members.every(m => !m.ready));
  assert(!result.view.members.some(m => m.instance === removed.id));
  assert.equal(result.unverified, 1);

  // The failed probe is retried later, not on every cycle.
  w.log.length = 0;
  w.fail.clear();
  assert.equal((await w.run()).synced, false);
  w.clock += 600_001;
  const recovered = await w.run();
  assert.equal(recovered.view.members.find(m => m.instance === failing.id).ready, true);
});

test("an unreadable or denied head stops before the provider and the replicas", async t => {
  const w = await approved(t);
  for (const [status, error] of [[403, /salad_denied/], [404, /salad_denied/], [503, /salad_status_unavailable/]]) {
    w.statusCode = status;
    w.log.length = 0;
    await assert.rejects(w.run(), error);
    assert.deepEqual(w.log, ["status"]);
  }
});

test("an ambiguous sync is sent once and only a fresh head allows another", async t => {
  const w = await approved(t);
  w.syncFault = "lost";
  await assert.rejects(w.run(), /salad_sync_uncertain/);
  assert.equal(count(w, "sync"), 1);
  const sent = w.lastSync;
  w.syncFault = undefined;
  w.log.length = 0;
  await w.run();
  assert.equal(w.log[0], "status");
  assert.notEqual(w.lastSync.nonce, sent.nonce);
  assert.notEqual(w.lastSync.revision, sent.revision);
  assert.equal(w.members.length, 3);
});

test("a conflict that leaves the head unchanged is not repeated", async t => {
  const w = await approved(t);
  w.syncFault = "conflict";
  await assert.rejects(w.run(), /salad_head_conflict/);
  await assert.rejects(w.run(), /salad_conflict_unresolved/);
  assert.equal(count(w, "sync"), 1);
});

test("a changed group, a replacement mid-check or a cloned key never syncs", async t => {
  for (const [change, error] of [
    [w => { w.group.version = 6; }, /salad_group_changed/],
    [w => { w.group.container.image = "node@sha256:" + "c".repeat(64); }, /salad_group_changed/],
    [w => { w.group.pending_change = true; }, /salad_group_not_stable/],
    [w => { w.instances[1] = { ...w.instances[1], id: w.instances[0].id }; }, /salad_duplicate_instance/],
    [w => { w.onProve = () => { w.instances[0].ssh_port = 2022; }; }, /salad_replica_changed/],
    [w => {
      const shared = generateKeyPairSync("ed25519");
      const set = w.replicaKeys.set.bind(w.replicaKeys);
      w.replicaKeys.set = (slot, value) => set(slot, { ...value, ...shared });
    }, /salad_duplicate_key/],
  ]) {
    const w = await approved(t);
    change(w);
    await assert.rejects(w.run(), error);
    assert.equal(count(w, "sync"), 0);
  }
});

test("the foreground client waits on transient failures and stops on denial", async t => {
  const w = await approved(t);
  const reports = [];
  let sleeps = 0;
  w.statusCode = 503;
  await assert.rejects(watch(w.grant, w.context, x => reports.push(x), new AbortController().signal, {
    ...w.deps, sleep: async () => { w.statusCode = ++sleeps === 1 ? 200 : 403; },
  }), /salad_denied/);
  assert.deepEqual(reports.map(x => x.waiting ?? x.synced), ["salad_status_unavailable", true]);
  assert.equal(count(w, "sync"), 1);
});
