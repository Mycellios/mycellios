import { createHash, createPublicKey, verify } from "node:crypto";
import {
  saladGroupInvite, type SaladGroupPreview, type SaladInvitation, type SaladSync,
} from "../contracts/salad-group.js";
import { canonicalEvidenceJson } from "../core/json.js";

export class SaladGroupError extends Error {
  constructor(readonly code: string, readonly status = 400) { super(code); }
}

export function requireSalad(condition: unknown, code: string, status = 400): asserts condition {
  if (!condition) throw new SaladGroupError("salad_group_" + code, status);
}

export function saladDigest(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function bytes(input: string, length?: number): Buffer {
  const raw = Buffer.from(input, "base64url");
  requireSalad((length === undefined || raw.length === length) && raw.toString("base64url") === input, "encoding");
  return raw;
}

export function verifySaladSignature(key: string, body: unknown, signature: string): string {
  const raw = bytes(key, 44);
  const sig = bytes(signature, 64);
  try {
    const publicKey = createPublicKey({ key: raw, format: "der", type: "spki" });
    if (publicKey.asymmetricKeyType === "ed25519"
      && publicKey.export({ format: "der", type: "spki" }).equals(raw)
      && verify(null, Buffer.from(canonicalEvidenceJson(body)), publicKey, sig)) {
      return "sha256:" + saladDigest(raw);
    }
  } catch { /* Reply with a fixed error for malformed or unsupported keys. */ }
  throw new SaladGroupError("salad_group_signature", 403);
}

export type GroupGrant = SaladInvitation["body"];

export function invitation(code: string, accountId: string, now: number): GroupGrant {
  let decoded: unknown;
  try { decoded = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes(code))); }
  catch { throw new SaladGroupError("salad_group_invalid_invitation"); }
  const parsed = saladGroupInvite.safeParse(decoded);
  requireSalad(parsed.success, "invalid_invitation");
  const { body, signature } = parsed.data;
  requireSalad(body.owner === saladDigest(accountId), "wrong_account", 403);
  requireSalad(body.issuedAt <= now + 30_000 && body.issuedAt < body.expiresAt && body.expiresAt > now
    && body.expiresAt - body.issuedAt <= 86_400_000, "expired", 410);
  const fp = verifySaladSignature(body.operatorKey, body, signature);
  requireSalad(fp !== body.anchor.fingerprint, "operator_key_reused");
  return body;
}

export function preview(grant: GroupGrant): SaladGroupPreview {
  const { grantId, groupId, organization, project, name, version, imageDigest, maxNodes, expiresAt } = grant;
  return { grantId, groupId, organization, project, name, version, imageDigest, maxNodes, expiresAt,
    operatorFingerprint: "sha256:" + saladDigest(bytes(grant.operatorKey, 44)) };
}

export type VerifiedPlacement = {
  instance: string;
  machine: string;
  verified: { gpu: string; fingerprint: string } | null;
};

export function verifyInventory(body: SaladSync["body"], grant: GroupGrant): VerifiedPlacement[] {
  requireSalad(body.version === grant.version && body.imageDigest === grant.imageDigest, "scope_mismatch", 403);
  const machines = new Set<string>();
  const gpus = new Set<string>();
  const fingerprints = new Set([preview(grant).operatorFingerprint, grant.anchor.fingerprint]);
  let previous = "";
  return body.inventory.map(({ instance, machine, proof }) => {
    requireSalad(instance > previous && !machines.has(machine), "inventory");
    previous = instance;
    machines.add(machine);
    if (proof === null) return { instance, machine, verified: null };
    const { signature, ...signed } = proof;
    const { grantId, groupId, revision, observedAt, nonce } = body;
    const challenge = createHash("sha256").update(canonicalEvidenceJson({
      schema: "mycellios-salad-device-proof/1", grantId, groupId, revision, observedAt, nonce, instance, machine,
    })).digest("base64url");
    requireSalad(signed.group === groupId && signed.instance === instance && signed.machine === machine
      && signed.nonce === challenge, "device_binding", 403);
    const fingerprint = verifySaladSignature(signed.publicKey, signed, signature);
    const gpu = signed.gpu.toLowerCase();
    requireSalad(!gpus.has(gpu) && !fingerprints.has(fingerprint), "duplicate_device", 409);
    gpus.add(gpu);
    fingerprints.add(fingerprint);
    return { instance, machine, verified: { gpu: signed.gpu, fingerprint } };
  });
}
