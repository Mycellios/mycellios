// The owner and provider tokens stay on the operator host. The only remote
// secret is a per-placement wrapping key, delivered on the pinned SSH channel.
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { saladSsh } from "./salad-node-preflight.mjs";

export const digest = value => createHash("sha256").update(value).digest("hex");
export const nonce = () => randomBytes(32).toString("base64url");
export const canonical = object => JSON.stringify(object, Object.keys(object).sort());
const read = name => readFile(new URL(name, import.meta.url), "utf8");

function decode(value, size) {
  if (typeof value !== "string") throw Error("salad_proof_encoding");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length !== size || bytes.toString("base64url") !== value) throw Error("salad_proof_encoding");
  return bytes;
}

export function verifyProof(input, response) {
  // Neither the wrapping key nor the storage scope is part of the signed response.
  const { wrapKey, grant, ...expected } = input;
  const { signature, publicKey, ...actual } = response;
  if (canonical(actual) !== canonical(expected)) throw Error("salad_proof_mismatch");
  const der = decode(publicKey, 44);
  const key = createPublicKey({ key: der, format: "der", type: "spki" });
  if (key.asymmetricKeyType !== "ed25519" || !key.export({ format: "der", type: "spki" }).equals(der) ||
      !verify(null, Buffer.from(canonical({ ...expected, publicKey })), key, decode(signature, 64))) {
    throw Error("salad_signature_invalid");
  }
  return { publicKey, fingerprint: "sha256:" + digest(der) };
}

export async function receiverPackage() {
  const rows = (await read("./salad-pair-requirements.txt")).split("\n").filter(x => x && !x.startsWith("#"));
  if (rows.length !== 3) throw Error("salad_wheel_lock");
  const wheels = await Promise.all(rows.map(async row => {
    const [url, hash, extra] = row.split(" --hash=sha256:");
    if (new URL(url).origin !== "https://files.pythonhosted.org" || !/^[a-f0-9]{64}$/.test(hash) || extra !== undefined)
      throw Error("salad_wheel_lock");
    const response = await fetch(url, {redirect:"error", signal:AbortSignal.timeout(30000)});
    if (!response.ok || Number(response.headers.get("content-length")) > 8_000_000) throw Error("salad_wheel_unavailable");
    const data = Buffer.from(await response.arrayBuffer());
    if (digest(data) !== hash) throw Error("salad_wheel_hash");
    return data.toString("base64");
  }));
  const source = await read("./salad-pair-receiver.py");
  return JSON.stringify({ wheels, source });
}

// The temporary, hash-pinned dependencies are visible to the unprivileged
// receiver, but only the root bootstrap can write them. No system installation.
const loader = `import base64,io,json,os,pathlib,resource,subprocess,sys,tempfile,zipfile
resource.setrlimit(resource.RLIMIT_CORE,(0,0))
if sys.version_info[:2] != (3,12) or os.geteuid()!=0: sys.exit(2)
packet=json.loads(sys.stdin.buffer.readline(9000000))
request=sys.stdin.buffer.read(2049)
if not 0<len(request)<=2048: sys.exit(2)
with tempfile.TemporaryDirectory(dir="/tmp",prefix="mycellios-pair-") as root:
    os.umask(0o022)
    for data in packet["wheels"]:
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(data,validate=True))) as z:
            z.extractall(root)
    script=pathlib.Path(root)/"receiver.py"
    script.write_text(packet["source"])
    os.chmod(root,0o755)
    env={k:os.environ[k] for k in ("SALAD_CONTAINER_GROUP_ID","SALAD_INSTANCE_ID","SALAD_MACHINE_ID")}
    child="import sys,runpy; sys.path.insert(0,"+repr(root)+"); runpy.run_path("+repr(str(script))+",run_name=\\"__main__\\")"
    result=subprocess.run([sys.executable,"-I","-B","-c",child],input=request,env=env,timeout=25)
    sys.exit(result.returncode)`;

// Also returns the verified flat response, so it can be relayed under a given challenge.
export async function signedProof(row, identity, packet, placement, mode, wrapKey,
  { challenge = nonce(), ssh = saladSsh } = {}) {
  const input = { ...placement, mode, nonce: challenge, ...(wrapKey ? {wrapKey} : {}) };
  const response = await ssh(row, identity, "python3 -I -B -c '" + loader + "'",
    packet + "\n" + JSON.stringify(input), 90000);
  return { ...verifyProof(input, response), response };
}

export async function proof(row, identity, packet, placement, mode, wrapKey) {
  const { publicKey, fingerprint } = await signedProof(row, identity, packet, placement, mode, wrapKey);
  return { publicKey, fingerprint };
}
