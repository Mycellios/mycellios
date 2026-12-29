import { z } from "zod";

// Public, bounded data. Never put an API key, login, bundle or wrapping key in an envelope.
const uuid = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const slug = z.string().min(1).max(100).regex(/^[a-z0-9][a-z0-9-]*$/);
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const key = z.string().regex(/^[A-Za-z0-9_-]{59}$/);
const signature = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
const nonce = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const time = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const gpu = z.string().regex(/^GPU-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);
const binding = { grantId: uuid, owner: hex, groupId: uuid };
const group = {
  groupId: uuid, organization: slug, project: slug, name: slug,
  version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  imageDigest: digest, maxNodes: z.literal(3),
};

export const saladGroupInvite = z.strictObject({
  body: z.strictObject({
    schema: z.literal("mycellios-salad-invite/1"), ...binding, ...group,
    operatorKey: key, issuedAt: time, expiresAt: time,
    anchor: z.strictObject({ nodeId: z.string().regex(/^node-[a-f0-9]{32}$/), fingerprint: digest }),
  }),
  signature,
});
export const saladReviewInput = z.strictObject({
  code: z.string().min(128).max(2400).regex(/^[A-Za-z0-9_-]+$/),
});
export const saladApproveInput = saladReviewInput.extend({
  confirmation: z.string().regex(/^[a-f0-9]{8}$/),
});
export const saladRevokeInput = z.strictObject({ grantId: uuid, confirmation: z.literal("REVOKE") });

export const saladDeviceProof = z.strictObject({
  mode: z.literal("prove"), nonce, group: uuid, instance: uuid, machine: uuid, gpu,
  publicKey: key, signature,
});
const observed = { ...binding, observedAt: time, nonce };
export const saladStatusEnvelope = z.strictObject({
  body: z.strictObject({ schema: z.literal("mycellios-salad-status/1"), ...observed }),
  signature,
});
export const saladSyncEnvelope = z.strictObject({
  body: z.strictObject({
    schema: z.literal("mycellios-salad-sync/1"), ...observed, revision: digest,
    version: group.version, imageDigest: digest,
    inventory: z.array(z.strictObject({
      instance: uuid, machine: uuid, proof: saladDeviceProof.nullable(),
    })).max(3),
  }),
  signature,
});

// The ID namespace is reserved for offline membership. It has no worker credentials.
export function isSaladGroupNode(id: string): boolean {
  return /^salad-v1-[a-f0-9]{32}$/.test(id);
}

export type SaladInvitation = z.infer<typeof saladGroupInvite>;
export type SaladSync = z.infer<typeof saladSyncEnvelope>;
export type SaladStatus = z.infer<typeof saladStatusEnvelope>;
export type SaladDeviceProof = z.infer<typeof saladDeviceProof>;
export interface SaladGroupPreview {
  grantId: string;
  groupId: string;
  organization: string;
  project: string;
  name: string;
  version: number;
  imageDigest: string;
  operatorFingerprint: string;
  maxNodes: 3;
  expiresAt: number;
}
export interface SaladMember {
  nodeId: string;
  instance: string;
  machine: string;
  gpu: string;
  fingerprint: string;
  ready: boolean;
}
export interface SaladGroupView extends Omit<SaladGroupPreview, "expiresAt"> {
  status: "approved" | "revoked";
  updatedAt: number;
  members: SaladMember[];
}
export interface SaladOperatorView extends SaladGroupView {
  revision: string;
}
