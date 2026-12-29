import { randomUUID } from "node:crypto";
import {
  type SaladGroupView, type SaladMember, type SaladOperatorView, type SaladStatus, type SaladSync,
} from "../contracts/salad-group.js";
import { canonicalEvidenceJson } from "../core/json.js";
import type { MeshDatabase } from "../storage/database.js";
import { readIdentityHead } from "../storage/node-identity-events.js";
import type { NodeOwnerPolicy } from "./node-owner-policy.js";
import {
  type GroupGrant, type VerifiedPlacement, invitation, preview, requireSalad,
  SaladGroupError, verifyInventory, verifySaladSignature, saladDigest,
} from "./salad-group-signatures.js";

// One consent stream per account. Slash is outside the worker identity grammar.
// The stream is an audit subject only: no worker, owner or billing row is created for it.
const stream = (owner: string) => "salad-group/" + owner;
const approved = "salad.group.approved";
const revoked = "salad.group.revoked";
const reconciled = "salad.group.reconciled";

interface State {
  accountId: string;
  grant: GroupGrant;
  status: SaladGroupView["status"];
  members: SaladMember[];
  revision: string;
  generation: number;
  updatedAt: number;
}

function view(state: State): SaladGroupView {
  const { expiresAt: _expiresAt, ...group } = preview(state.grant);
  return { ...group, status: state.status, updatedAt: state.updatedAt, members: state.members };
}

function result(state: State): SaladOperatorView {
  return { ...view(state), revision: state.revision };
}

// When only the physical GPU changes, a fresh proof and a different key are still required.
function samePlacement(member: SaladMember, observed: VerifiedPlacement): boolean {
  return member.instance === observed.instance && member.machine === observed.machine
    && (!observed.verified || member.gpu.toLowerCase() === observed.verified.gpu.toLowerCase());
}

export class SaladGroupStore {
  constructor(
    private readonly db: MeshDatabase,
    private readonly policy: NodeOwnerPolicy,
    private readonly now: () => number = Date.now,
  ) {}

  private async history(owner: string, headOnly = false) {
    const events = headOnly ? [] : await this.db.nodeIdentityEvents("device", stream(owner));
    const last = headOnly ? await readIdentityHead(this.db.raw, "device", stream(owner)) : events.at(-1);
    if (!last) return { state: null, events };
    const { accountId, grant, members } = last.details as Pick<State, "accountId" | "grant" | "members">;
    requireSalad([approved, revoked, reconciled].includes(last.eventType) && (headOnly || last.generation === events.length)
      && grant.owner === owner && saladDigest(accountId) === owner && members.length <= 3, "ledger_invalid", 409);
    const state: State = {
      accountId, grant, members, status: last.eventType === revoked ? "revoked" : "approved",
      revision: last.eventDigest, generation: last.generation, updatedAt: Date.parse(last.occurredAt),
    };
    return { state, events };
  }

  private async record(accountId: string, grant: GroupGrant, generation: number, members: SaladMember[],
    eventType: typeof approved | typeof revoked | typeof reconciled): Promise<State> {
    const operator = eventType === reconciled;
    const revision = await this.db.appendNodeIdentityEvent({
      identityKind: "device", identityId: stream(grant.owner), generation,
      actorKind: operator ? "operator" : "account",
      actorId: operator ? preview(grant).operatorFingerprint : accountId,
      eventType, details: { accountId, grant, members },
    });
    return { accountId, grant, generation, members, revision, status: eventType === revoked ? "revoked" : "approved",
      updatedAt: this.now() };
  }

  async get(accountId: string): Promise<SaladGroupView | null> {
    const { state } = await this.history(saladDigest(accountId), true);
    return state ? view(state) : null;
  }

  private async validateAnchor(accountId: string, grant: GroupGrant) {
    const anchor = await this.db.getNodeOwnership("device", grant.anchor.nodeId);
    requireSalad(anchor?.status === "active" && anchor.accountId === accountId
      && anchor.credentialFingerprint === grant.anchor.fingerprint, "anchor_mismatch", 403);
    requireSalad(!await this.policy.isExpelled(accountId), "owner_denied", 403);
  }

  async review(accountId: string, code: string) {
    const grant = invitation(code, accountId, this.now());
    await this.validateAnchor(accountId, grant);
    return preview(grant);
  }

  async approve(accountId: string, code: string, confirmation: string) {
    return this.db.transaction(async () => {
      const grant = invitation(code, accountId, this.now());
      requireSalad(preview(grant).operatorFingerprint.endsWith(confirmation) && /^[a-f0-9]{8}$/.test(confirmation),
        "confirmation", 403);
      await this.validateAnchor(accountId, grant);
      const { state, events } = await this.history(grant.owner);
      if (state?.status === "approved") {
        requireSalad(canonicalEvidenceJson(grant) === canonicalEvidenceJson(state.grant), "already_approved", 409);
        return view(state);
      }
      for (const e of events) {
        if (e.eventType !== approved) continue;
        const prior = e.details.grant as GroupGrant;
        requireSalad(prior.grantId !== grant.grantId && prior.operatorKey !== grant.operatorKey, "retired_grant", 409);
      }
      return view(await this.record(accountId, grant, events.length + 1, [], approved));
    });
  }

  async revoke(accountId: string, grantId: string) {
    return this.db.transaction(async () => {
      const { state } = await this.history(saladDigest(accountId));
      requireSalad(state && state.accountId === accountId && state.grant.grantId === grantId, "not_found", 404);
      if (state.status === "revoked") return view(state);
      for (const member of state.members) await this.retire(state, member, true);
      return view(await this.record(accountId, state.grant, state.generation + 1, [], revoked));
    });
  }

  private async authorize({ body, signature }: SaladStatus | SaladSync) {
    const { state } = await this.history(body.owner, true);
    requireSalad(state && state.grant.grantId === body.grantId && state.grant.groupId === body.groupId,
      "not_found", 404);
    verifySaladSignature(state.grant.operatorKey, body, signature);
    requireSalad(state.status === "approved", "revoked", 403);
    const age = this.now() - body.observedAt;
    requireSalad(age >= -30_000 && age <= 300_000, "observation_expired", 410);
    requireSalad(!await this.policy.isExpelled(state.accountId), "owner_denied", 403);
    return state;
  }

  async status(input: SaladStatus) { return result(await this.authorize(input)); }

  async sync(input: SaladSync) {
    // Verify signatures outside the global write lock. Recheck approval and the
    // exact chain head under that lock before touching a single ownership row.
    const before = await this.authorize(input);
    requireSalad(before.revision === input.body.revision, "stale_revision", 409);
    const observed = verifyInventory(input.body, before.grant);
    return this.db.transaction(async () => {
      const { state } = await this.history(input.body.owner);
      requireSalad(state?.status === "approved" && state.revision === before.revision, "stale_revision", 409);
      requireSalad(this.now() - input.body.observedAt <= 300_000, "observation_expired", 410);
      requireSalad(!await this.policy.isExpelled(state.accountId), "owner_denied", 403);
      for (const member of state.members) {
        const row = await this.db.getNodeOwnership("device", member.nodeId);
        requireSalad(row?.accountId === state.accountId && row.credentialFingerprint === member.fingerprint
          && row.status === "active" && row.generation === 1, "ownership_changed", 409);
        if (!observed.some(p => samePlacement(member, p))) {
          await this.retire(state, member, false);
        }
      }
      const members: SaladMember[] = [];
      for (const placement of observed) {
        const current = state.members.find(m => samePlacement(m, placement));
        if (current) {
          const proof = placement.verified;
          requireSalad(!proof || current.fingerprint === proof.fingerprint,
            "device_changed", 409);
          members.push({ ...current, ready: proof !== null });
        } else if (placement.verified) {
          members.push(await this.enroll(state, placement, placement.verified));
        }
      }
      requireSalad(members.length <= 3 && new Set(members.map(m => m.gpu.toLowerCase())).size === members.length,
        "duplicate_device", 409);
      if (canonicalEvidenceJson(members) === canonicalEvidenceJson(state.members)) return result(state);
      return result(await this.record(state.accountId, state.grant, state.generation + 1, members, reconciled));
    });
  }

  private async enroll(state: State, placement: VerifiedPlacement,
    { fingerprint, gpu }: NonNullable<VerifiedPlacement["verified"]>): Promise<SaladMember> {
    try { await this.policy.assertCanAddNode(state.accountId); }
    catch (e) {
      if (e instanceof Error && ["node_owner_limit_denied", "node_owner_expelled_denied"].includes(e.message)) {
        throw new SaladGroupError(e.message, 403);
      }
      throw e;
    }
    const inUse = await this.db.getNodeOwnershipByCredentialFingerprint(fingerprint)
      || await this.db.raw.prepare("SELECT identity_id FROM worker_admission_credentials WHERE fingerprint = ?").get(fingerprint);
    requireSalad(!inUse, "key_in_use", 409);
    const nodeId = "salad-v1-" + randomUUID().replaceAll("-", "");
    const now = this.now();
    await this.db.raw.prepare(
      `INSERT INTO node_ownership(identity_kind, identity_id, account_id, credential_fingerprint,
          status, generation, created_at, updated_at) VALUES ('device', ?, ?, ?, 'active', 1, ?, ?)`,
    ).run(nodeId, state.accountId, fingerprint, now, now);
    await this.db.appendNodeIdentityEvent({
      identityKind: "device", identityId: nodeId, generation: 1, actorKind: "operator",
      actorId: preview(state.grant).operatorFingerprint, eventType: "salad.device.enrolled",
      details: { grantId: state.grant.grantId, credentialFingerprint: fingerprint },
    });
    return { nodeId, instance: placement.instance, machine: placement.machine, gpu, fingerprint, ready: true };
  }

  private async retire(state: State, member: SaladMember, byOwner: boolean) {
    const changed = await this.db.raw.prepare(
      `UPDATE node_ownership SET status = 'revoked', generation = generation + 1, updated_at = ?
       WHERE identity_kind = 'device' AND identity_id = ? AND account_id = ? AND generation = 1
         AND credential_fingerprint = ? AND status = 'active'`,
    ).run(this.now(), member.nodeId, state.accountId, member.fingerprint);
    // An independently retired row must never prevent withdrawing the operator's authority.
    // Do not change an already retired, absent or transferred device, or claim a second retirement.
    if (byOwner && changed.changes === 0) {
      const row = await this.db.getNodeOwnership("device", member.nodeId);
      if (!row || row.status === "revoked" || row.accountId !== state.accountId) return;
    }
    requireSalad(changed.changes === 1, "ownership_changed", 409);
    await this.db.appendNodeIdentityEvent({
      identityKind: "device", identityId: member.nodeId, generation: 2,
      actorKind: byOwner ? "account" : "operator",
      actorId: byOwner ? state.accountId : preview(state.grant).operatorFingerprint,
      eventType: "salad.device.retired", details: { grantId: state.grant.grantId, reason: byOwner ? "revoked" : "replaced" },
    });
  }
}
