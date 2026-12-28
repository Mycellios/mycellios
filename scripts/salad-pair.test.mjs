import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import test from "node:test";
import { inspect, parseBundles, placementId, redeem } from "./salad-pair.mjs";
import { canonical, digest, nonce, verifyProof } from "./salad-pair-transport.mjs";

const pair = generateKeyPairSync("ed25519");
const der = pair.publicKey.export({format: "der", type: "spki"});
const publicKey = der.toString("base64url");
const fingerprint = "sha256:" + digest(der);
const row = {group: randomUUID(), instance: randomUUID(), machine: randomUUID(),
  fingerprint: nonce(), version: 5};
const gpu = "GPU-" + randomUUID();
const id = placementId(row, gpu);

test("only accepts a fresh, placement-bound Ed25519 proof from the receiver", () => {
  const {group, instance, machine} = row;
  const body = {mode: "prove", group, instance, machine, gpu, nonce: nonce(), publicKey};
  const result = {...body, signature: sign(null, Buffer.from(canonical(body)), pair.privateKey).toString("base64url")};
  const input = {group, instance, machine, gpu, nonce: body.nonce, mode: "prove", wrapKey: nonce()};
  assert.deepEqual(verifyProof(input, result), {publicKey, fingerprint});
  for (const field of ["mode", "nonce", "gpu", "group", "machine", "instance"]) {
    assert.throws(() => verifyProof({...input, [field]: nonce()}, result), /proof_mismatch/);
  }
  assert.throws(() => verifyProof(input, {...result, signature: result.signature + "="}), /encoding/);
  assert.throws(() => verifyProof(input, {...result, signature: Buffer.alloc(64).toString("base64url")}), /signature/);
  assert.throws(() => verifyProof(input, {...result, extra:true}), /proof_mismatch/);
});

test("a replacement cannot inherit an operator wrapping key", () => {
  for (const field of Object.keys(row)) assert.notEqual(id, placementId({...row, [field]: nonce()}, gpu));
  assert.notEqual(id, placementId(row, "GPU-" + randomUUID()));
});

test("the identity-only inventory preserves every native blocker", async () => {
  const observed = {...row, gpu, membership: "/default/" + row.group, pilot:true};
  const devices = await inspect(async () => [row], "test", async () => observed);
  assert.deepEqual(devices[0].computeBlockers, ["cpu","memory","pids","node_runtime","identity_store","pilot_active"]);
  let calls = 0;
  await assert.rejects(inspect(async () => [calls++ ? {...row, machine: randomUUID()} : row],
    "test", async () => observed), /changed/);
});

const bundle = () => ({
  schema:"mycellios-node-enrollment-bundle/1", coordinatorUrl:"https://www.mycellios.com",
  enrollmentId:randomUUID(), enrollmentToken:nonce(), nonce:nonce().slice(0,32),
  expiresAt:new Date(Date.now() + 900000).toISOString(),
});

test("only accepts a complete fresh set of unrelated grants for production", () => {
  const all = [bundle(),bundle(),bundle()];
  const parse = rows => parseBundles(JSON.stringify(rows), 3);
  assert.deepEqual(parse(all), all);
  assert.throws(() => parse(all.slice(1)), /count/);
  for (const patch of [{coordinatorUrl:"https://other.example.org"}, {expiresAt:"not-a-date"},
    {expiresAt:new Date(0).toISOString()}, {nonce:all[1].nonce}, {enrollmentId:all[1].enrollmentId},
    {enrollmentToken:all[1].enrollmentToken}]) {
    assert.throws(() => parse([{...all[0],...patch},...all.slice(1)]), /bundle/);
  }
});

test("redeems only to the coordinator, checks the receipt and never retries ambiguous writes", async () => {
  const b = bundle();
  const device = {publicKey, fingerprint, id, secret:"never"};
  const identity = {kind:"device",id:"node-" + b.enrollmentId.replaceAll("-","")};
  let calls = 0;
  const request = async (url, options) => {
    calls++;
    assert.equal(url,"https://www.mycellios.com/internal/v1/nodes/enrollments/redeem");
    assert.equal(options.redirect,"error");
    const body = JSON.parse(options.body);
    assert.deepEqual(body.identity, identity);
    assert.equal(body.publicKey.spki, publicKey);
    assert.equal(body.enrollmentToken, b.enrollmentToken);
    assert.equal(body.nonce, b.nonce);
    assert.match(body.registrationDigest, /^sha256:[a-f0-9]{64}$/);
    assert(!options.body.includes("never"));
    return Response.json({accountId:"owner", credentialFingerprint:fingerprint, identity, enrollmentId:b.enrollmentId});
  };
  assert.deepEqual(await redeem(device,b,request), {nodeId:identity.id,id,fingerprint,owner:digest("owner")});
  assert.equal(calls,1);
  await assert.rejects(redeem(device,b,async () => Response.json({credentialFingerprint:"different"})), /mismatch/);
  await assert.rejects(redeem(device,b,async () => { calls++; return new Response(null,{status:409}); }), /http_409/);
  assert.equal(calls,2);
});
