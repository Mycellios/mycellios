import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { assess, inventory } from "./salad-node-preflight.mjs";

const group = { id: randomUUID(), replicas: 3, version: 5 };
const rows = [1, 2, 3].map(i => ({
  id: randomUUID(), machine_id: randomUUID(), version: 5, ready: true, state: "running",
  ssh_ip: "192.0.2." + i, ssh_port: 22,
  ssh_host_key_fingerprint: "SHA256:" + String(i).repeat(43) + " (ED25519)",
}));
const before = inventory(group, rows, 3);
const seen = before.map(row => ({
  ...row, gpu: "GPU-" + randomUUID(), membership: "/default/" + group.id,
  cpu: "60000 100000", memory: "8589934592", tasks: "256", node: true, creds: true, pilot: false,
}));

test("identifies three placements independently of API order", () => {
  const result = assess(before, seen, inventory(group, [...rows].reverse(), 3));
  assert.deepEqual(result.map(x => x.blockers), [[], [], []]);
  assert.equal(result[0].salad.instance, before[0].instance);
});

test("rejects a reused machine, duplicate GPU, missing replica and mid-check replacement", () => {
  assert.throws(() => inventory(group, [rows[0], rows[1], rows[0]], 3), /duplicate/);
  assert.throws(() => inventory(group, rows.slice(1), 3), /not_stable/);
  assert.throws(() => assess(before, [seen[0], seen[0], seen[2]], before), /duplicate_gpu/);
  assert.throws(() => assess(before, seen, [{ ...before[0], machine: randomUUID() }, ...before.slice(1)]), /changed/);
  assert.throws(() => assess(before, [...seen].reverse(), before), /identity_mismatch/);
});

test("provider allocation alone never clears admission", () => {
  const current = { ...seen[0], cpu: null, memory: null, tasks: null, node: false, creds: false, pilot: true };
  assert.deepEqual(assess(before, [current, ...seen.slice(1)], before)[0].blockers,
    ["cpu", "memory", "pids", "node_runtime", "identity_store", "pilot_active"]);
});
