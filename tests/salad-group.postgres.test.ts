import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { expect, it } from "vitest";
import { NodeOwnerPolicy } from "../src/coordinator/node-owner-policy.js";
import { SaladGroupStore } from "../src/coordinator/salad-group-store.js";
import { MeshDatabase } from "../src/storage/database.js";
import { createCoordinatorPostgresFixture, createCoordinatorRuntimeRole } from "./fixtures/coordinator-postgres-schema.js";
import { groupRequest, personalDevice, replica } from "./fixtures/salad-group.js";

const url = process.env.MYCELLIOS_REFERRAL_TEST_POSTGRES_URL;

it.skipIf(!url)("serializes concurrent replacements, rollback and account revocation on isolated PostgreSQL", async () => {
  const schema = "overlap_" + randomBytes(6).toString("hex");
  const role = schema + "_runtime";
  const sql = postgres(url!, { max: 1, onnotice: () => undefined });
  const handles: MeshDatabase[] = [];
  try {
    await createCoordinatorPostgresFixture(sql, schema);
    const runtimeUrl = await createCoordinatorRuntimeRole(sql, url!, schema, role, randomBytes(16).toString("hex"));
    async function connect() {
      const db = await MeshDatabase.openPostgres(runtimeUrl, schema);
      handles.push(db);
      return { db, store: new SaladGroupStore(db, new NodeOwnerPolicy(db, { limit: 4 })) };
    }
    const a = await connect(), b = await connect();
    const account = "owner", anchor = await personalDevice(a.db, account);
    const op = groupRequest(account, anchor);
    await Promise.all([a, b].map(c => c.store.approve(account, op.code, op.confirmation)));
    const head = await b.store.status(op.status());
    const first = await a.store.sync(op.sync(head.revision, [replica(), replica(), replica()]));
    const updates = await Promise.allSettled([a, b].map(c =>
      c.store.sync(op.sync(first.revision, [replica(), replica(), replica()]))));
    expect(updates.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(updates.find(r => r.status === "rejected")).toMatchObject({
      reason: { code: "salad_group_stale_revision" },
    });
    const current = await b.store.status(op.status());
    expect(current.members).toHaveLength(3);
    const count = async () => Number((await a.db.raw.prepare(
      "SELECT COUNT(*) AS size FROM node_ownership WHERE status = 'active' AND account_id = ?",
    ).get(account))?.size);
    expect(await count()).toBe(4);
    const restricted = new SaladGroupStore(a.db, new NodeOwnerPolicy(a.db, { limit: 2 }));
    await expect(restricted.sync(op.sync(current.revision, [replica(), replica()])))
      .rejects.toMatchObject({ code: "node_owner_limit_denied" });
    expect((await b.store.status(op.status())).revision).toBe(current.revision);
    expect(await count()).toBe(4);
    const [revocation] = await Promise.allSettled([
      a.store.revoke(account, op.grant.grantId),
      b.store.sync(op.sync(current.revision, [replica(), replica(), replica()])),
    ]);
    expect(revocation.status).toBe("fulfilled");
    expect(await b.store.get(account)).toMatchObject({ status: "revoked", members: [] });
    expect(await count()).toBe(1);
    expect((await a.db.getNodeOwnership("device", anchor.nodeId))?.status).toBe("active");
    await expect(b.store.status(op.status())).rejects.toMatchObject({ status: 403 });
  } finally {
    await Promise.all(handles.map(db => db.close()));
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE; DROP ROLE IF EXISTS ${role}`);
    await sql.end();
  }
}, 60_000);
