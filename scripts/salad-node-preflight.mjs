// Run on the operator machine. Never forward the Salad API key to a replica.
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const probe = `import json, os, pathlib, shutil, subprocess
def read(path):
    try: return pathlib.Path(path).read_text().strip()
    except OSError: return None
group = next((s[3:] for s in (read("/proc/self/cgroup") or "").splitlines() if s.startswith("0::")), "")
root = "/sys/fs/cgroup" + group
gpu = subprocess.check_output(["nvidia-smi","--query-gpu=uuid","--format=csv,noheader"],timeout=6,text=True).strip()
print(json.dumps(dict(instance=os.getenv("SALAD_INSTANCE_ID"),machine=os.getenv("SALAD_MACHINE_ID"),
    group=os.getenv("SALAD_CONTAINER_GROUP_ID"),membership=group,gpu=gpu,
    cpu=read(root+"/cpu.max"),memory=read(root+"/memory.max"),tasks=read(root+"/pids.max"),
    node=bool(shutil.which("node")),creds=bool(shutil.which("systemd-creds")),
    pilot=read("/proc/1/comm")=="llama-server")))`;

function unique(rows, field) {
  return new Set(rows.map(row => row[field])).size === rows.length;
}

export function inventory(group, instances, expected) {
  if (!uuid.test(group.id) || group.replicas !== expected || instances.length !== expected ||
      group.pending_change || !Number.isSafeInteger(group.version)) throw Error("salad_group_not_stable");
  for (const row of instances) {
    if (!uuid.test(row.id) || !uuid.test(row.machine_id) || row.state !== "running" || !row.ready ||
        row.version !== group.version || !isIP(row.ssh_ip) || !Number.isInteger(row.ssh_port) ||
        row.ssh_port < 1 || row.ssh_port > 65535 ||
        !/^SHA256:[A-Za-z0-9+/]{43} \(ED25519\)$/.test(row.ssh_host_key_fingerprint)) {
      throw Error("salad_instance_not_ready");
    }
  }
  if (!["id","machine_id","ssh_host_key_fingerprint"].every(field => unique(instances, field))) {
    throw Error("salad_duplicate_instance");
  }
  return instances.slice().sort((a,b) => a.id.localeCompare(b.id)).map(row => ({
    group: group.id, version: group.version, instance: row.id, machine: row.machine_id,
    host: row.ssh_ip, port: row.ssh_port, fingerprint: row.ssh_host_key_fingerprint.split(" ")[0],
  }));
}

export function assess(before, observations, after) {
  if (JSON.stringify(before) !== JSON.stringify(after)) throw Error("salad_replica_changed");
  if (observations.length !== before.length || !unique(observations, "gpu")) throw Error("salad_duplicate_gpu");
  return before.map((row, index) => {
    const obs = observations[index];
    if (obs.instance !== row.instance || obs.machine !== row.machine || obs.group !== row.group ||
        obs.membership !== "/default/" + row.group || !/^GPU-[a-f0-9-]+$/i.test(obs.gpu) ||
        !uuid.test(obs.gpu.slice(4))) throw Error("salad_replica_identity_mismatch");
    const blockers = [];
    const bounded = value => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
    const [quota, period, extra] = String(obs.cpu).split(/\s+/);
    if (!bounded(quota) || !bounded(period) || extra !== undefined || Number(quota) / Number(period) > 0.6)
      blockers.push("cpu");
    if (!bounded(obs.memory) || Number(obs.memory) > 8192 * 1024 * 1024) blockers.push("memory");
    if (!bounded(obs.tasks)) blockers.push("pids");
    if (!obs.node) blockers.push("node_runtime");
    if (!obs.creds) blockers.push("identity_store");
    if (obs.pilot !== false) blockers.push("pilot_active");
    return { salad: { group: row.group, instance: row.instance, machine: row.machine }, blockers };
  });
}

// Only fixed, operator-supplied commands. Secret inputs are passed via stdin, never argv.
export async function saladSsh(row, identity, command, input, timeout = 20000) {
  const dir = await mkdtemp(join(tmpdir(), "salad-node-"));
  try {
    const confirm = join(dir, "confirm");
    await writeFile(confirm, '#!/bin/sh\ncase "$1" in *"$EXPECTED"*) echo yes;; *) echo no;; esac\n', { mode: 0o700 });
    const pending = run("ssh", ["-F", "/dev/null", "-T", "-o", "IdentitiesOnly=yes",
      "-o", "PreferredAuthentications=publickey", "-o", "HostKeyAlgorithms=ssh-ed25519",
      "-o", "StrictHostKeyChecking=ask", "-o", "GlobalKnownHostsFile=/dev/null",
      "-o", "UserKnownHostsFile=" + join(dir, "hosts"), "-o", "ConnectTimeout=8",
      "-i", identity, "-p", String(row.port), "root@" + row.host, command],
    {timeout, maxBuffer: 32 * 1024, env: {PATH:process.env.PATH, SSH_ASKPASS:confirm, SSH_ASKPASS_REQUIRE:"force",
      EXPECTED:row.fingerprint}});
    pending.child.stdin.on("error", () => {});
    pending.child.stdin.end(input);
    const {stdout} = await pending.catch(error => {
        if (error.code === 1 && !error.killed && error.stdout?.trim().endsWith("}")) return error;
        if (error.code === 255 && /Permission denied|Host key verification failed|IDENTIFICATION HAS CHANGED/i.test(error.stderr ?? "")) {
          throw Error("salad_ssh_denied");
        }
        throw Error(error.code === 255 ? "salad_ssh_failed" : "salad_remote_probe_failed");
      });
    try { return JSON.parse(stdout.trim().split("\n").at(-1)); }
    catch { throw Error("salad_invalid_probe_output"); }
  } finally {
    await rm(dir, {recursive:true, force:true});
  }
}

export function observe(row, identity, ssh = saladSsh) {
  return ssh(row, identity, "python3 -I -B -c '" + probe + "'");
}

// Read-only access to one container group. The provider key never leaves this host.
export function saladReader(org, project, group, key = process.env.SALAD_API_KEY, request = fetch) {
  if (![org,project,group].every(x => x && /^[a-z0-9-]+$/.test(x)) || !key) throw Error("salad_preflight_arguments");
  const url = "https://api.salad.com/api/public/organizations/" + org + "/projects/" + project + "/containers/" + group;
  return async suffix => {
    const response = await request(url + suffix, { headers: {"Salad-Api-Key": key},
      signal: AbortSignal.timeout(15000), redirect: "error" });
    if (!response.ok) throw Error("salad_api_" + response.status);
    return response.json();
  };
}

export function saladSnapshot(org, project, group, identity) {
  if (!identity) throw Error("salad_preflight_arguments");
  const get = saladReader(org, project, group);
  return async () => inventory(await get(""), (await get("/instances")).instances, 3);
}

async function main() {
  const [org, project, group, identity] = process.argv.slice(2);
  const snapshot = saladSnapshot(org, project, group, identity);
  const before = await snapshot();
  const seen = await Promise.all(before.map(row => observe(row, identity)));
  const result = assess(before, seen, await snapshot());
  console.log(JSON.stringify(result));
  if (result.some(x => x.blockers.length)) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(/^salad_\w+$/.test(error.message) ? error.message : "salad_probe_failed_" + error.name);
    process.exitCode = 1;
  });
}
