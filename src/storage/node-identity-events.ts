import { createHash } from "node:crypto";
import type { SqlDriver, SqlRow } from "./sql-driver.js";

export function nodeIdentityEventDigest(input: {
  identityKind: string; identityId: string; generation: number; actorKind: string; actorId: string;
  eventType: string; detailsJson: string; previousEventDigest: string | null; occurredAt: number;
}): string {
  return `sha256:${createHash("sha256").update(JSON.stringify({
    schema: "mycellios-node-identity-event/1", identityKind: input.identityKind, identityId: input.identityId,
    generation: input.generation, actorKind: input.actorKind, actorId: input.actorId, eventType: input.eventType,
    detailsJson: input.detailsJson, previousEventDigest: input.previousEventDigest, occurredAt: input.occurredAt,
  })).digest("hex")}`;
}

function readEvent(row: SqlRow, previous: string | null) {
  const previousEventDigest = row.previous_event_digest === null ? null : String(row.previous_event_digest);
  if (previousEventDigest !== previous) throw new Error("node_identity_event_chain_broken");
  const expected = nodeIdentityEventDigest({
    identityKind: String(row.identity_kind), identityId: String(row.identity_id), generation: Number(row.generation),
    actorKind: String(row.actor_kind), actorId: String(row.actor_id), eventType: String(row.event_type),
    detailsJson: String(row.details_json), previousEventDigest, occurredAt: Number(row.occurred_at),
  });
  if (expected !== String(row.event_digest)) throw new Error("node_identity_event_digest_mismatch");
  return {
    sequence: Number(row.sequence), generation: Number(row.generation), actorKind: String(row.actor_kind),
    actorId: String(row.actor_id), eventType: String(row.event_type),
    details: JSON.parse(String(row.details_json)) as Record<string, unknown>, previousEventDigest,
    eventDigest: expected, occurredAt: new Date(Number(row.occurred_at)).toISOString(),
  };
}

const query = `SELECT sequence, identity_kind, identity_id, generation, actor_kind, actor_id,
  event_type, details_json, previous_event_digest, event_digest, occurred_at
  FROM node_identity_events WHERE identity_kind = ? AND identity_id = ? ORDER BY sequence`;

export async function readIdentityEvents(driver: SqlDriver, kind: string, id: string) {
  const rows = await driver.prepare(query).all(kind, id);
  let previous: string | null = null;
  return rows.map(row => {
    const event = readEvent(row, previous);
    previous = event.eventDigest;
    return event;
  });
}

// Bounded polling of the latest event, including its link to its predecessor.
// Mutations and full audits still verify the complete history.
export async function readIdentityHead(driver: SqlDriver, kind: string, id: string) {
  const [head, previous] = await driver.prepare(query + " DESC LIMIT 2").all(kind, id);
  return head ? readEvent(head, previous ? String(previous.event_digest) : null) : null;
}
