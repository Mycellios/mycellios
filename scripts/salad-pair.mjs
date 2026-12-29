// Pair physical Salad devices offline. This tool never registers workers, loads
// models, enables contribution, or submits the owner's bundle to a GPU.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, open, link, unlink } from "node:fs/promises";
import { dirname, join, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { assess, observe, saladSnapshot } from "./salad-node-preflight.mjs";
import { canonical, digest, nonce, proof, receiverPackage } from "./salad-pair-transport.mjs";

const run = promisify(execFile);
const origin = "https://www.mycellios.com";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const ensure = (ok, reason) => { if (!ok) throw Error("salad_" + reason); };

export function placementId(row, gpu) {
  return digest(canonical({group: row.group, instance: row.instance, machine: row.machine,
    gpu, version: row.version, fingerprint: row.fingerprint}));
}

export async function checkDir(path, create) {
  if (create) await mkdir(path, {mode: 0o700, recursive: true});
  const stat = await lstat(path);
  ensure(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077), "unsafe_state");
}

export async function privateRead(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = await handle.stat();
    ensure(s.isFile() && s.nlink === 1 && s.size > 0 && s.size <= 16384 &&
      s.uid === process.getuid() && !(s.mode & 0o077), "unsafe_record");
    return await handle.readFile("utf8");
  } finally { await handle.close(); }
}

export async function saveOnce(path, value) {
  const temporary = path + "." + nonce();
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(value);
    await handle.sync();
    await link(temporary, path);
  } finally {
    await handle.close();
    await unlink(temporary);
  }
  // A pending marker must survive a power loss after the coordinator commits.
  const parent = await open(dirname(path), constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await parent.sync(); } finally { await parent.close(); }
}

export async function systemdCreds(operation, name, input) {
  const pending = run("systemd-creds", ["--user", operation, "--name=" + name, "-", "-"], {
    timeout: 10000, maxBuffer: 16384,
    env: {PATH: "/usr/bin:/bin", XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, HOME: process.env.HOME},
  });
  pending.child.stdin.on("error", () => {});
  pending.child.stdin.end(input);
  return (await pending).stdout;
}

async function scopedKey(directory, id, create, creds) {
  const path = join(directory, id + ".cred");
  let ciphertext;
  try { ciphertext = await privateRead(path); }
  catch (e) {
    if (e.code !== "ENOENT" || !create) throw e;
    ciphertext = await creds("encrypt", "salad-" + id, nonce());
    await saveOnce(path, ciphertext);
  }
  const secret = await creds("decrypt", "salad-" + id, ciphertext);
  ensure(/^[A-Za-z0-9_-]{43}$/.test(secret), "invalid_wrapping_key");
  return secret;
}

export async function inspect(snapshot, identity, inspectOne = observe) {
  const before = await snapshot();
  const observations = await Promise.all(before.map(row => inspectOne(row, identity)));
  const report = assess(before, observations, await snapshot());
  return before.map((row, i) => {
    const gpu = observations[i].gpu;
    return { row, placement: { ...report[i].salad, gpu }, id: placementId(row, gpu),
      computeBlockers: report[i].blockers };
  });
}

// One wrapping key and one pinned public key per placement.
export async function pinDevice(id, directory, create, request, creds = systemdCreds) {
  const key = await scopedKey(directory, id, create, creds);
  const path = join(directory, id + ".public");
  try { return { key, pinned: await privateRead(path) }; }
  catch (e) {
    if (e.code !== "ENOENT" || !create) throw e;
  }
  // A lost response can leave a sealed key on the same GPU without a local
  // pin. Read it back with this placement's existing secret, never replace it.
  const prepared = await request("prepare", key).catch(error => {
    if (error.message !== "salad_remote_probe_failed") throw error;
    return request("prove", key);
  });
  await saveOnce(path, prepared.publicKey);
  return { key, pinned: prepared.publicKey };
}

async function deviceProof(device, identity, packet, directory, mode) {
  const { row, placement, id } = device;
  const request = (operation, key) => proof(row, identity, packet, placement, operation, key);
  if (mode === "probe") return request("probe");
  const { key, pinned } = await pinDevice(id, directory, mode === "prepare", request);
  const checked = await request("prove", key);
  ensure(checked.publicKey === pinned, "device_key_changed");
  return checked;
}

export function parseBundles(raw, count, now = Date.now()) {
  ensure(raw.length <= 16384, "bundle_size");
  const rows = JSON.parse(raw);
  ensure(Array.isArray(rows) && rows.length === count, "bundle_count");
  for (const b of rows) {
    ensure(b?.schema === "mycellios-node-enrollment-bundle/1" && Object.keys(b).length === 6 &&
      [origin, origin + "/"].includes(b.coordinatorUrl) &&
      typeof b.enrollmentId === "string" && uuid.test(b.enrollmentId) &&
      typeof b.enrollmentToken === "string" && /^[A-Za-z0-9_-]{43}$/.test(b.enrollmentToken) &&
      typeof b.nonce === "string" && /^[A-Za-z0-9_-]{32}$/.test(b.nonce) &&
      typeof b.expiresAt === "string" && Date.parse(b.expiresAt) > now + 15000 &&
      Date.parse(b.expiresAt) <= now + 1800000, "bundle_invalid");
  }
  for (const field of ["enrollmentId", "enrollmentToken", "nonce"]) {
    ensure(new Set(rows.map(b => b[field])).size === count, "bundle_duplicate");
  }
  return rows;
}

export async function redeem(device, bundle, request = fetch) {
  const { publicKey, fingerprint, id } = device;
  const identity = {kind: "device", id: "node-" + bundle.enrollmentId.replaceAll("-", "")};
  const protocol = {min: 1, max: 1};
  // A domain-separated digest of an ownership request, never worker admission.
  const registrationDigest = "sha256:" + digest(canonical({
    schema: "mycellios-salad-pairing/1", placement: id, nodeId: identity.id, fingerprint,
  }));
  const response = await request(origin + "/internal/v1/nodes/enrollments/redeem", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({schema: "mycellios-node-enrollment-redeem/1", identity,
      enrollmentToken: bundle.enrollmentToken, nonce: bundle.nonce, protocol, registrationDigest,
      publicKey: {algorithm: "ed25519", spki: publicKey}}),
  });
  ensure(response.status === 200, "redemption_http_" + response.status);
  const text = await response.text();
  ensure(Buffer.byteLength(text) <= 16384, "redemption_size");
  const result = JSON.parse(text);
  ensure(result.enrollmentId === bundle.enrollmentId && result.identity?.kind === "device" &&
    result.identity.id === identity.id && result.credentialFingerprint === fingerprint &&
    typeof result.accountId === "string" && result.accountId.length > 0, "redemption_mismatch");
  return { id, fingerprint, nodeId: identity.id, owner: digest(result.accountId) };
}

// Check the entire batch before consuming any new grants. Keep only receipts
// and identifiers on disk. A timeout never implies that a grant is reusable.
export async function pairVerified(checked, directory, raw, stable, request = fetch) {
  const receipts = [];
  const unpaired = [];
  for (const device of checked) {
    const path = join(directory, device.id + ".receipt");
    let receipt;
    try { receipt = JSON.parse(await privateRead(path)); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      try { await lstat(path + ".pending"); throw Error("salad_pending_receipt"); }
      catch (pending) { if (pending.code !== "ENOENT") throw pending; }
      unpaired.push({device, path});
      continue;
    }
    ensure(receipt.id === device.id && receipt.fingerprint === device.fingerprint &&
      /^node-[a-f0-9]{32}$/.test(receipt.nodeId) && /^[a-f0-9]{64}$/.test(receipt.owner),
      "receipt_mismatch");
    receipts.push(receipt);
    ensure(receipt.owner === receipts[0].owner, "owner_mismatch");
  }
  const bundles = parseBundles(raw, unpaired.length);
  const ids = [...receipts.map(r => r.nodeId), ...bundles.map(b => "node-" + b.enrollmentId.replaceAll("-", ""))];
  ensure(new Set(ids).size === checked.length, "duplicate_enrollment");
  for (const [i, {device, path}] of unpaired.entries()) {
    const bundle = bundles[i];
    await stable();
    ensure(Date.parse(bundle.expiresAt) > Date.now() + 10000, "bundle_expired");
    const nodeId = "node-" + bundle.enrollmentId.replaceAll("-", "");
    await saveOnce(path + ".pending", JSON.stringify({nodeId, fingerprint:device.fingerprint}));
    const receipt = await redeem(device, bundle, request);
    await saveOnce(path, JSON.stringify(receipt));
    receipts.push(receipt);
    ensure(receipt.owner === receipts[0].owner, "owner_mismatch");
  }
  await stable();
  return receipts;
}

async function execute() {
  const [mode, org, project, group, identity, directory, ...extra] = process.argv.slice(2);
  ensure(["probe","prepare","prove","pair"].includes(mode) && isAbsolute(identity ?? "") &&
    (mode === "probe" ? !directory : isAbsolute(directory ?? "")) && !extra.length, "arguments");
  if (mode !== "probe") await checkDir(directory, mode === "prepare");
  const snapshot = saladSnapshot(org, project, group, identity);
  const devices = await inspect(snapshot, identity);
  const packet = await receiverPackage();
  const checked = await Promise.all(devices.map(async device => ({
    ...device, ...await deviceProof(device, identity, packet, directory, mode),
  })));
  ensure(new Set(checked.map(d => d.fingerprint)).size === checked.length, "duplicate_key");
  const stable = async () => ensure(JSON.stringify(await snapshot()) ===
    JSON.stringify(devices.map(d => d.row)), "replica_changed");
  await stable();
  if (mode !== "pair") {
    console.log(JSON.stringify(checked.map(d => ({
      placement: d.id, mode, fingerprint: d.fingerprint, computeBlockers: d.computeBlockers,
    }))));
    return;
  }
  ensure(!process.stdin.isTTY, "private_input_required");
  let raw = "";
  for await (const chunk of process.stdin) {
    raw += chunk;
    ensure(raw.length <= 16384, "bundle_size");
  }
  const receipts = await pairVerified(checked, directory, raw, stable);
  console.log(JSON.stringify(receipts.map(({nodeId, fingerprint}) => ({nodeId, fingerprint}))));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  execute().catch(error => {
    console.error(/^salad_[a-z0-9_]+$/.test(error.message) ? error.message : "salad_pair_failed");
    process.exitCode = 1;
  });
}
