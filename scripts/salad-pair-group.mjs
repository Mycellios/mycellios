// Revocable personal authorization for one Salad container group of up to three
// devices (specs/salad-group-pairing/spec.md). Operator machine only. It never
// registers workers, loads models or holds a web account credential, and no
// enrollment or provider secret is sent to a GPU.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { constants } from "node:fs";
import { access, readdir } from "node:fs/promises";
import { isIP } from "node:net";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { isSaladGroupNode, saladGroupInvite, saladReviewInput, saladStatusEnvelope,
  saladSyncEnvelope } from "../src/contracts/salad-group.ts";
// The strict ordinal form the coordinator verifies.
import { canonicalEvidenceJson as canonical } from "../src/core/json.ts";
import { observe, saladReader, saladSsh } from "./salad-node-preflight.mjs";
import { checkDir, pinDevice, privateRead, saveOnce, systemdCreds } from "./salad-pair.mjs";
import { digest, nonce, receiverPackage, signedProof } from "./salad-pair-transport.mjs";

export const origin = "https://www.mycellios.com";
const route = "/internal/v1/nodes/salad-group/";
const inviteLifetime = 23 * 3_600_000; // The protocol allows at most 24 hours.
export const watchInterval = 60_000;
export const requalifyAfter = 600_000; // Unchanged placements with a failed probe.
const refreshProofAfter = 3_600_000; // Detect a GPU swap even if the provider kept its instance id.

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,99}$/;
const gpuName = /^GPU-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const nodeName = /^node-[a-f0-9]{32}$/;
const sha = /^sha256:[a-f0-9]{64}$/;
const ensure = (ok, reason) => { if (!ok) throw Error("salad_" + reason); };

// The coordinator's head, as SaladOperatorView.
const operatorView = z.strictObject({
  grantId: z.string().regex(uuid), groupId: z.string().regex(uuid),
  organization: z.string(), project: z.string(), name: z.string(),
  version: z.number().int().positive(), imageDigest: z.string().regex(sha),
  operatorFingerprint: z.string().regex(sha), maxNodes: z.literal(3),
  status: z.enum(["approved", "revoked"]), updatedAt: z.number(), revision: z.string().regex(sha),
  members: z.array(z.strictObject({
    nodeId: z.string().refine(isSaladGroupNode), instance: z.string().regex(uuid),
    machine: z.string().regex(uuid), gpu: z.string().regex(gpuName),
    fingerprint: z.string().regex(sha), ready: z.boolean(),
  })).max(3),
});

const defaults = () => ({ request: fetch, ssh: saladSsh, packet: receiverPackage,
  creds: systemdCreds, providerKey: process.env.SALAD_API_KEY, now: Date.now });

const signBody = (body, key) => ({ body,
  signature: sign(null, Buffer.from(canonical(body)), key).toString("base64url") });

function imageDigest(group) {
  // Only a reference pinned by digest says which image the replicas run.
  const match = /@(sha256:[a-f0-9]{64})$/.exec(group?.container?.image ?? "");
  ensure(match, "image_unpinned");
  return match[1];
}

function provider(organization, project, name, deps) {
  const read = saladReader(organization, project, name, deps.providerKey, deps.request);
  return suffix => read(suffix).catch(error => {
    if (/^salad_api_\d+$/.test(error.message)) throw error;
    throw Error("salad_api_unavailable");
  });
}

function stableGroup(group) {
  ensure(uuid.test(group?.id) && Number.isSafeInteger(group.version) && group.version > 0 &&
    !group.pending_change, "group_not_stable");
  ensure(Number.isInteger(group.replicas) && group.replicas >= 0 && group.replicas <= 3, "group_too_large");
  return { id: group.id, name: group.name, version: group.version, imageDigest: imageDigest(group) };
}

// Every listed instance, ready or not. Missing from a successful answer means gone.
export function groupInventory(group, listed, grant) {
  const pinned = stableGroup(group);
  ensure(pinned.id === grant.groupId && pinned.name === grant.name && pinned.version === grant.version &&
    pinned.imageDigest === grant.imageDigest, "group_changed");
  ensure(Array.isArray(listed) && listed.length <= 3, "group_not_stable");
  const instances = listed.map(row => {
    ensure(uuid.test(row?.id), "instance_unstable");
    const machine = uuid.test(row.machine_id) ? row.machine_id : null;
    const fingerprint = /^(SHA256:[A-Za-z0-9+/]{43}) \(ED25519\)$/.exec(row.ssh_host_key_fingerprint ?? "")?.[1];
    const ready = Boolean(machine && fingerprint && row.ready === true && row.state === "running" &&
      row.version === pinned.version && isIP(row.ssh_ip) && Number.isInteger(row.ssh_port) &&
      row.ssh_port > 0 && row.ssh_port <= 65535);
    return { group: pinned.id, version: pinned.version, instance: row.id, machine, ready,
      ...(ready ? { host: row.ssh_ip, port: row.ssh_port, fingerprint } : {}) };
  }).sort((a, b) => a.instance < b.instance ? -1 : a.instance > b.instance ? 1 : 0);
  for (const field of ["instance", "machine", "fingerprint"]) {
    const values = instances.map(row => row[field]).filter(Boolean);
    ensure(new Set(values).size === values.length, "duplicate_instance");
  }
  return instances;
}

// The invitation is restricted to the account that redeemed one earlier enrollment.
export async function readAnchor(directory, nodeId) {
  ensure(nodeName.test(nodeId ?? ""), "anchor");
  const found = [];
  for (const file of await readdir(directory)) {
    if (!/^[a-f0-9]{64}\.receipt$/.test(file)) continue;
    const receipt = JSON.parse(await privateRead(join(directory, file)));
    if (receipt.nodeId !== nodeId) continue;
    ensure(receipt.id + ".receipt" === file && sha.test(receipt.fingerprint) &&
      /^[a-f0-9]{64}$/.test(receipt.owner), "receipt_mismatch");
    found.push(receipt);
  }
  ensure(found.length === 1, "anchor_receipt");
  return found[0];
}

export async function createInvitation({ directory, organization, project, group, anchor }, overrides) {
  const deps = { ...defaults(), ...overrides };
  ensure([organization, project, group].every(x => slug.test(x ?? "")), "arguments");
  await checkDir(directory, false);
  const receipt = await readAnchor(directory, anchor);
  const observed = stableGroup(await provider(organization, project, group, deps)(""));
  ensure(observed.name === group, "group_changed");

  const grantId = randomUUID();
  const pair = generateKeyPairSync("ed25519");
  const der = pair.publicKey.export({ format: "der", type: "spki" });
  const issuedAt = deps.now();
  const invitation = saladGroupInvite.parse(signBody({
    schema: "mycellios-salad-invite/1", grantId, owner: receipt.owner, groupId: observed.id,
    organization, project, name: group, version: observed.version, imageDigest: observed.imageDigest,
    maxNodes: 3, operatorKey: der.toString("base64url"), issuedAt, expiresAt: issuedAt + inviteLifetime,
    anchor: { nodeId: receipt.nodeId, fingerprint: receipt.fingerprint },
  }, pair.privateKey));
  const code = Buffer.from(canonical(invitation)).toString("base64url");
  saladReviewInput.parse({ code });

  const secret = pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url");
  await saveOnce(join(directory, grantId + ".operator.cred"),
    await deps.creds("encrypt", "salad-operator-" + grantId, secret));
  await saveOnce(join(directory, grantId + ".grant"), canonical(invitation));

  const operatorFingerprint = "sha256:" + digest(der);
  return { grantId, reviewUrl: origin + "/network?view=contribute#salad=" + code,
    confirmation: operatorFingerprint.slice(-8), operatorFingerprint,
    expiresAt: new Date(invitation.body.expiresAt).toISOString() };
}

export async function loadGrant(directory, grantId, overrides) {
  const deps = { ...defaults(), ...overrides };
  ensure(uuid.test(grantId ?? ""), "arguments");
  await checkDir(directory, false);
  const invitation = saladGroupInvite.parse(JSON.parse(await privateRead(join(directory, grantId + ".grant"))));
  const { body } = invitation;
  const der = Buffer.from(body.operatorKey, "base64url");
  ensure(body.grantId === grantId && verify(null, Buffer.from(canonical(body)),
    createPublicKey({ key: der, format: "der", type: "spki" }),
    Buffer.from(invitation.signature, "base64url")), "grant_mismatch");
  const secret = await deps.creds("decrypt", "salad-operator-" + grantId,
    await privateRead(join(directory, grantId + ".operator.cred")));
  const key = createPrivateKey({ key: Buffer.from(secret, "base64url"), format: "der", type: "pkcs8" });
  ensure(createPublicKey(key).export({ format: "der", type: "spki" }).equals(der), "grant_mismatch");
  return { ...body, operatorFingerprint: "sha256:" + digest(der), sign: value => signBody(value, key) };
}

// One attempt. Anything that is not an authoritative answer is never retried here.
async function post(kind, envelope, grant, deps) {
  const uncertain = kind === "sync" ? "sync_uncertain" : "status_unavailable";
  let status, text;
  try {
    const response = await deps.request(origin + route + kind, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { "content-type": "application/json", accept: "application/json" },
      body: canonical(envelope),
    });
    status = response.status;
    if (status === 200) text = await response.text();
  } catch { ensure(false, uncertain); }
  ensure(![401, 403, 404].includes(status), "denied");
  ensure(status !== 410, "observation_expired");
  ensure(status !== 409, "head_conflict");
  ensure(![400, 413, 422].includes(status), "rejected");
  ensure(status === 200 && Buffer.byteLength(text) <= 32768, uncertain);
  let raw;
  try { raw = JSON.parse(text); } catch { ensure(false, uncertain); }
  const parsed = operatorView.safeParse(raw);
  ensure(parsed.success, "view_mismatch");
  const view = parsed.data;
  for (const field of ["grantId", "groupId", "organization", "project", "name", "version",
    "imageDigest", "operatorFingerprint"]) ensure(view[field] === grant[field], "view_mismatch");
  ensure(view.status === "approved", "revoked");
  return view;
}

const head = (grant, deps) => ({ grantId: grant.grantId, owner: grant.owner, groupId: grant.groupId,
  observedAt: deps.now(), nonce: nonce() });

export async function readStatus(grant, overrides) {
  const deps = { ...defaults(), ...overrides };
  const body = { schema: "mycellios-salad-status/1", ...head(grant, deps) };
  return post("status", saladStatusEnvelope.parse(grant.sign(body)), grant, deps);
}

export function deviceChallenge(body, instance, machine) {
  const { grantId, groupId, revision, observedAt, nonce: outer } = body;
  return createHash("sha256").update(canonical({ schema: "mycellios-salad-device-proof/1",
    grantId, groupId, revision, observedAt, nonce: outer, instance, machine })).digest("base64url");
}

const probeFailed = error => {
  if (/^salad_(ssh_failed|remote_probe_failed|invalid_probe_output)$/.test(error.message)) return null;
  throw error;
};

async function observeGpu(row, identity, deps) {
  const seen = await observe(row, identity, deps.ssh);
  ensure(seen.instance === row.instance && seen.machine === row.machine && seen.group === row.group &&
    seen.membership === "/default/" + row.group && gpuName.test(seen.gpu), "replica_identity_mismatch");
  return seen.gpu;
}

// One key per authorization and placement, matching the receiver's storage. An
// individually paired or retired key is never presented to the group again.
export function deviceKeyId(grantId, { group, instance, machine }, gpu) {
  return digest(canonical({ grant: grantId, group, instance, machine, gpu }));
}

// Pin the placement's key. A failed probe leaves this instance unverified.
async function qualify(grant, row, context, deps) {
  const { directory, identity, memory } = context;
  const cached = JSON.stringify(row);
  try {
    const gpu = memory.gpus.get(cached) ?? await observeGpu(row, identity, deps);
    memory.gpus.set(cached, gpu);
    const placement = { group: row.group, instance: row.instance, machine: row.machine, gpu,
      grant: grant.grantId };
    const { packet } = memory;
    const request = (mode, wrapKey, challenge) =>
      signedProof(row, identity, packet, placement, mode, wrapKey, { challenge, ssh: deps.ssh });
    const id = deviceKeyId(grant.grantId, row, gpu);
    return { row, gpu, cached, request, ...await pinDevice(id, directory, true, request, deps.creds) };
  } catch (error) { return probeFailed(error); }
}

export const newMemory = () => ({ gpus: new Map(), packet: undefined, last: undefined, conflict: undefined });

// Status first, then the provider, the devices, the provider again and one sync.
// Ordinary unchanged polls need no SSH. Refresh proof hourly even if the inventory is stable.
export async function cycle(grant, context, overrides) {
  const deps = { ...defaults(), ...overrides };
  const { memory } = context;
  const view = await readStatus(grant, deps);
  // A conflict that did not move the head was not staleness; do not send it again.
  ensure(memory.conflict !== view.revision, "conflict_unresolved");
  memory.conflict = undefined;
  const read = provider(grant.organization, grant.project, grant.name, deps);
  const snapshot = async () => groupInventory(await read(""), (await read("/instances"))?.instances, grant);
  const before = await snapshot();
  const seen = JSON.stringify(before);
  const last = memory.last;
  if (last && last.seen === seen && last.revision === view.revision && deps.now() < last.retryAt) {
    return { view, synced: false, unverified: last.unverified };
  }
  const present = new Set(before.map(row => JSON.stringify(row)));
  for (const cached of memory.gpus.keys()) {
    if (!present.has(cached) || (last && deps.now() >= last.retryAt)) memory.gpus.delete(cached);
  }

  // An instance without a machine has no placement yet. Never drop a current member that way.
  const rows = before.filter(row => {
    if (row.machine) return true;
    ensure(!view.members.some(member => member.instance === row.instance), "instance_unstable");
    return false;
  });
  const ready = rows.filter(row => row.ready);
  // The pinned wheels are fetched once per process.
  if (ready.length && !memory.packet) {
    try { memory.packet = await deps.packet(); }
    catch (error) {
      if (/^salad_[a-z0-9_]+$/.test(error.message)) throw error;
      ensure(false, "wheel_unavailable");
    }
  }
  const devices = (await Promise.all(ready.map(row => qualify(grant, row, context, deps)))).filter(Boolean);

  const body = { schema: "mycellios-salad-sync/1", ...head(grant, deps), revision: view.revision,
    version: grant.version, imageDigest: grant.imageDigest };
  const proofs = new Map();
  await Promise.all(devices.map(async device => {
    const { instance, machine } = device.row;
    let signed;
    try { signed = await device.request("prove", device.key, deviceChallenge(body, instance, machine)); }
    catch (error) {
      memory.gpus.delete(device.cached);
      return probeFailed(error);
    }
    ensure(signed.publicKey === device.pinned, "device_key_changed");
    proofs.set(instance, { ...signed, gpu: device.gpu });
  }));
  ensure(JSON.stringify(await snapshot()) === seen, "replica_changed");

  const verified = [...proofs];
  ensure(new Set([grant.anchor.fingerprint, ...verified.map(([, p]) => p.fingerprint)]).size ===
    verified.length + 1 && verified.every(([instance, p]) => view.members.every(member =>
      member.fingerprint !== p.fingerprint || member.instance === instance)), "duplicate_key");
  ensure(new Set(verified.map(([, p]) => p.gpu.toLowerCase())).size === verified.length, "duplicate_gpu");

  const envelope = saladSyncEnvelope.parse(grant.sign({ ...body,
    inventory: rows.map(({ instance, machine }) =>
      ({ instance, machine, proof: proofs.get(instance)?.response ?? null })) }));
  memory.last = undefined;
  let next;
  try { next = await post("sync", envelope, grant, deps); }
  catch (error) {
    if (error.message === "salad_head_conflict") memory.conflict = view.revision;
    throw error;
  }
  const unverified = ready.length - verified.length;
  memory.last = { seen, revision: next.revision, unverified,
    retryAt: deps.now() + (unverified ? requalifyAfter : refreshProofAfter) };
  return { view: next, synced: true, unverified };
}

// Failures that leave nothing authorized to change and may clear by themselves.
// The next cycle starts by reading the head again. Everything else stops.
const transient = /^salad_(status_unavailable|sync_uncertain|head_conflict|observation_expired|group_not_stable|instance_unstable|duplicate_instance|replica_changed|replica_identity_mismatch|wheel_unavailable|api_unavailable|api_429|api_5\d\d)$/;

export async function watch(grant, context, report, signal, overrides) {
  const deps = { sleep: delay, ...overrides };
  while (!signal.aborted) {
    try { report(await cycle(grant, context, deps)); }
    catch (error) {
      if (!transient.test(error.message)) throw error;
      report({ waiting: error.message });
    }
    try { await deps.sleep(watchInterval, undefined, { signal }); }
    catch (error) { if (!signal.aborted) throw error; }
  }
}

const summary = view => ({ grantId: view.grantId, status: view.status, revision: view.revision,
  members: view.members.map(({ nodeId, instance, fingerprint, ready }) =>
    ({ nodeId, instance, fingerprint, ready })) });

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  const print = value => console.log(JSON.stringify(value));
  if (mode === "invite") {
    const [organization, project, group, directory, anchor, ...extra] = args;
    ensure(isAbsolute(directory ?? "") && !extra.length, "arguments");
    return print(await createInvitation({ directory, organization, project, group, anchor }));
  }
  const [directory, grantId, identity, ...extra] = args;
  ensure(["status", "sync", "watch"].includes(mode) && isAbsolute(directory ?? "") && !extra.length &&
    (mode === "status" ? !identity : isAbsolute(identity ?? "")), "arguments");
  const grant = await loadGrant(directory, grantId);
  if (mode === "status") return print(summary(await readStatus(grant)));
  await access(identity, constants.R_OK);
  const context = { directory, identity, memory: newMemory() };
  if (mode === "sync") {
    const result = await cycle(grant, context);
    if (result.unverified) process.exitCode = 2;
    return print({ ...summary(result.view), unverified: result.unverified });
  }
  const stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM"]) process.once(name, () => stop.abort());
  await watch(grant, context, result => {
    if (result.waiting) console.error(result.waiting);
    else if (result.synced) print({ ...summary(result.view), unverified: result.unverified });
  }, stop.signal);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(/^salad_[a-z0-9_]+$/.test(error.message) ? error.message : "salad_group_failed");
    process.exitCode = 1;
  });
}
