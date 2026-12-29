import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import type { SaladInvitation, SaladStatus, SaladSync } from "../../src/contracts/salad-group.js";
import { canonicalEvidenceJson } from "../../src/core/json.js";
import { NodeEnrollmentStore } from "../../src/coordinator/node-enrollment-store.js";
import type { MeshDatabase } from "../../src/storage/database.js";

const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const random = () => randomBytes(32).toString("base64url");

function signer() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" });
  return {
    key: der.toString("base64url"), fingerprint: ("sha256:" + sha(der)) as `sha256:${string}`,
    signature: (body: unknown) => sign(null, Buffer.from(canonicalEvidenceJson(body)), privateKey).toString("base64url"),
  };
}

export function replica() {
  return { instance: randomUUID(), machine: randomUUID(), gpu: "GPU-" + randomUUID(), device: signer(), ready: true };
}

export async function personalDevice(db: MeshDatabase, accountId: string, device = signer()) {
  const store = new NodeEnrollmentStore(db);
  const { enrollmentId, enrollmentToken, nonce } = await store.issue({ accountId,
    actor: { kind: "account", id: accountId, scopes: ["node:identity"] }, expiresInSeconds: 120 });
  await store.confirm({ enrollmentId, accountId, actorId: accountId });
  const nodeId = "node-" + enrollmentId.replaceAll("-", "");
  const { fingerprint } = device;
  const result = await store.consume({ enrollmentToken, nonce, identityKind: "device", identityId: nodeId,
    publicKeyFingerprint: fingerprint });
  if (result.state !== "consumed") throw new Error("test anchor enrollment failed");
  return { nodeId, fingerprint };
}

export function groupRequest(accountId: string, anchor: SaladInvitation["body"]["anchor"], now = Date.now()) {
  const operator = signer();
  const scope = { grantId: randomUUID(), owner: sha(accountId), groupId: randomUUID() };
  const grant: SaladInvitation["body"] = {
    schema: "mycellios-salad-invite/1", ...scope, organization: "fixture", project: "test", name: "three",
    version: 5, imageDigest: "sha256:" + sha("container"), maxNodes: 3, operatorKey: operator.key,
    issuedAt: now, expiresAt: now + 120_000, anchor,
  };
  function encode(body = grant) {
    return Buffer.from(canonicalEvidenceJson({ body, signature: operator.signature(body) })).toString("base64url");
  }
  function envelope<T>(body: T) {
    return { body, signature: operator.signature(body) };
  }
  function status(): SaladStatus {
    return envelope({ schema: "mycellios-salad-status/1", ...scope, observedAt: now, nonce: random() });
  }
  function sync(revision: string, entries: ReturnType<typeof replica>[], observedAt = now): SaladSync {
    const nonce = random();
    const inventory = entries.map(({ instance, machine, gpu, ready, device }) => {
      const challenge = createHash("sha256").update(canonicalEvidenceJson({
        schema: "mycellios-salad-device-proof/1", grantId: grant.grantId, groupId: grant.groupId,
        revision, observedAt, nonce, instance, machine,
      })).digest("base64url");
      const signed = { mode: "prove" as const, group: grant.groupId, instance, machine, gpu,
        nonce: challenge, publicKey: device.key };
      return { instance, machine, proof: ready ? { ...signed, signature: device.signature(signed) } : null };
    }).sort((a, b) => a.instance < b.instance ? -1 : a.instance > b.instance ? 1 : 0);
    return envelope({ schema: "mycellios-salad-sync/1", ...scope, revision, observedAt, nonce,
      version: grant.version, imageDigest: grant.imageDigest, inventory });
  }
  return { grant, encode, code: encode(), confirmation: operator.fingerprint.slice(-8), envelope, sync, status };
}
