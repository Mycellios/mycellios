import { nodeCommandSchema } from "../contracts/node-control.js";
import { mapAsync } from "../core/async-collections.js";
import type { MeshDatabase } from "../storage/database.js";
import type { MeshStore } from "../storage/store.js";
import type { NodeReconciliationStore } from "./node-reconciliation-store.js";
import type { WorkerHub } from "./worker-hub.js";

// Keep the individual history. Rotation of a rented group must not grow the dashboard indefinitely.
export async function accountNodes(accountId: string, database: MeshDatabase, store: MeshStore,
  hub: WorkerHub, nodeReconciliation: NodeReconciliationStore) {
  const ownershipRows = (await database.raw.prepare(
    `SELECT identity_id, status, generation, credential_fingerprint FROM node_ownership AS o
     WHERE identity_kind = 'device' AND account_id = ?
       AND (status = 'active' OR NOT EXISTS (
         SELECT 1 FROM node_identity_events AS e WHERE e.identity_kind = o.identity_kind
         AND e.identity_id = o.identity_id AND e.event_type = 'salad.device.retired'
       )) ORDER BY updated_at DESC`,
  ).all(accountId)) as Array<{ identity_id: string; status: string; generation: number; credential_fingerprint: string }>;
  const workers = (await store.listWorkers());
  return { object: "list", data: (await mapAsync(ownershipRows, async (ownership) => {
    const nodeId = ownership.identity_id;
    const worker = workers.find((candidate) => candidate.identityKind === "device" && candidate.identityId === nodeId);
    return {
      nodeId, status: ownership.status, generation: Number(ownership.generation),
      credentialFingerprint: ownership.credential_fingerprint,
      connected: worker ? hub.isConnected(worker.id) : false,
      workerId: worker?.id ?? null,
      observed: (await nodeReconciliation.latestSnapshot(nodeId)),
      desired: (await nodeReconciliation.desiredState(nodeId)),
      commands: ((await database.raw.prepare(
        `SELECT id, command_json, state, created_at, completed_at FROM node_commands
         WHERE node_id = ? ORDER BY created_at DESC, id DESC LIMIT 20`,
      ).all(nodeId)) as Array<{ id: string; command_json: string; state: string; created_at: number; completed_at: number | null }>)
        .map((row) => ({ id: row.id, type: nodeCommandSchema.parse(JSON.parse(row.command_json)).type,
          state: row.state, createdAt: new Date(row.created_at).toISOString(),
          completedAt: row.completed_at === null ? null : new Date(row.completed_at).toISOString() })),
    };
  })) };
}
