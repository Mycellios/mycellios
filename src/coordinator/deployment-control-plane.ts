import { createHash } from "node:crypto";
import { newId } from "../core/ids.js";
import type { MeshStore, StoredRequestedModel } from "../storage/store.js";

export type DeploymentDesiredState = "active" | "inactive";
export type DeploymentObservedState =
  | "inactive"
  | "waiting_capacity"
  | "preparing"
  | "canary"
  | "active"
  | "degraded"
  | "failed"
  | "stopping";
export type DeploymentOperationKind = "activate" | "deactivate" | "repair" | "replan";
export type DeploymentOperationStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "interrupted";
export type RouteReservationStatus = "prepared" | "committed" | "released" | "expired" | "failed";

export interface DeploymentState {
  modelId: string;
  desiredState: DeploymentDesiredState;
  observedState: DeploymentObservedState;
  generation: number;
  observedGeneration: number;
  retryCount: number;
  nextRetryAt: number | null;
  lastError: string | null;
  activeOperationId: string | null;
  controllerOwner: string | null;
  controllerLeaseUntil: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface DeploymentOperation {
  id: string;
  modelId: string;
  generation: number;
  kind: DeploymentOperationKind;
  status: DeploymentOperationStatus;
  attempt: number;
  idempotencyKey: string;
  errorCode: string | null;
  errorMessage: string | null;
  metadata: Record<string, unknown>;
  startedAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

export interface RouteStageReservation {
  nodeId: string;
  stageIndex: number;
  layerStart: number;
  layerEnd: number;
  memoryMiB: number;
  capacityMiB: number;
  /** Planned content-addressed model bytes assigned to this node and range. */
  artifactBytes?: number;
}

export interface RouteReservation {
  id: string;
  modelId: string;
  operationId: string;
  generation: number;
  status: RouteReservationStatus;
  routeDigest: string;
  stages: RouteStageReservation[];
  canary: Record<string, unknown> | null;
  expiresAt: number;
  committedAt: number | null;
  releasedAt: number | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface DeploymentTimeline {
  state: DeploymentState;
  operations: DeploymentOperation[];
  reservations: RouteReservation[];
}

interface DeploymentStateRow {
  model_id: string;
  desired_state: DeploymentDesiredState;
  observed_state: DeploymentObservedState;
  generation: number;
  observed_generation: number;
  retry_count: number;
  next_retry_at: number | null;
  last_error: string | null;
  active_operation_id: string | null;
  controller_owner: string | null;
  controller_lease_until: number | null;
  created_at: number;
  updated_at: number;
}

interface DeploymentOperationRow {
  id: string;
  model_id: string;
  generation: number;
  kind: DeploymentOperationKind;
  status: DeploymentOperationStatus;
  attempt: number;
  idempotency_key: string;
  error_code: string | null;
  error_message: string | null;
  metadata_json: string;
  started_at: number;
  updated_at: number;
  finished_at: number | null;
}

interface RouteReservationRow {
  id: string;
  model_id: string;
  operation_id: string;
  generation: number;
  status: RouteReservationStatus;
  route_digest: string;
  stages_json: string;
  canary_json: string | null;
  expires_at: number;
  committed_at: number | null;
  released_at: number | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}

/**
 * Durable desired/observed controller for model deployments.
 *
 * The coordinator may crash at any instruction boundary. Every mutating
 * operation therefore has an idempotency key, a controller lease and an
 * append-only operation row. Route capacity is prepared transactionally and
 * only becomes visible after the real inference canary commits it.
 */
export class DeploymentControlPlane {
  constructor(
    private readonly store: MeshStore,
    readonly ownerId = `coordinator-${process.pid}-${newId("ctl")}`,
  ) {}

  async initialize(now = Date.now()): Promise<{
    models: number;
    interruptedOperations: number;
    expiredReservations: number;
  }> {
    return (await this.store.database.transaction(async () => {
      const models = (await this.store.listRequestedModels());
      for (const model of models) (await this.ensureModel(model, now));
      const interruptedOperations = Number((await this.store.database.raw.prepare(
        `UPDATE deployment_operations
         SET status = 'interrupted', error_code = 'coordinator_restarted',
             error_message = 'The coordinator restarted while the operation was running.',
             updated_at = ?, finished_at = ?
         WHERE status IN ('pending', 'running')`,
      ).run(now, now)).changes);
      if (interruptedOperations > 0) {
        (await this.store.database.raw.prepare(
          `UPDATE deployment_states
           SET observed_state = CASE
                 WHEN desired_state = 'active' THEN 'degraded'
                 ELSE 'inactive'
               END,
               next_retry_at = CASE WHEN desired_state = 'active' THEN CAST(? AS BIGINT) ELSE NULL END,
               last_error = CASE
                 WHEN desired_state = 'active' THEN 'coordinator_restarted'
                 ELSE NULL
               END,
               active_operation_id = NULL,
               controller_owner = NULL,
               controller_lease_until = NULL,
               updated_at = ?
           WHERE active_operation_id IS NOT NULL`,
        ).run(now, now));
      }
      const expiredReservations = (await this.expireReservations(now));
      (await this.queueAll());
      return { models: models.length, interruptedOperations, expiredReservations };
    }));
  }

  async ensureModel(
    model: Pick<StoredRequestedModel, "id" | "autoActivate">,
    now = Date.now(),
  ): Promise<DeploymentState> {
    const desiredState: DeploymentDesiredState = model.autoActivate ? "active" : "inactive";
    (await this.store.database.raw.prepare(
      `INSERT INTO deployment_states(
         model_id, desired_state, observed_state, generation, observed_generation,
         retry_count, created_at, updated_at
       ) VALUES (?, ?, 'inactive', 1, 0, 0, ?, ?)
       ON CONFLICT(model_id) DO NOTHING`,
    ).run(model.id, desiredState, now, now));
    (await this.queueState(model.id));
    return (await this.getState(model.id))!;
  }

  async setDesiredState(
    modelId: string,
    desiredState: DeploymentDesiredState,
    now = Date.now(),
  ): Promise<DeploymentState> {
    return (await this.store.database.transaction(async () => {
      const model = (await this.store.getRequestedModel(modelId));
      if (!model) throw new Error(`deployment_model_not_found:${modelId}`);
      (await this.ensureModel(model, now));
      (await this.store.database.raw.prepare(
        `UPDATE deployment_states
         SET desired_state = ?,
             generation = generation + CASE WHEN desired_state = ? THEN 0 ELSE 1 END,
             retry_count = CASE WHEN desired_state = ? THEN retry_count ELSE 0 END,
             next_retry_at = CASE WHEN desired_state = ? THEN next_retry_at ELSE NULL END,
             last_error = CASE WHEN desired_state = ? THEN last_error ELSE NULL END,
             updated_at = ?
         WHERE model_id = ?`,
      ).run(
        desiredState,
        desiredState,
        desiredState,
        desiredState,
        desiredState,
        now,
        modelId,
      ));
      (await this.queueState(modelId));
      return (await this.getState(modelId))!;
    }));
  }

  async rearmAfterRuntimeChange(
    modelId: string,
    reason: string,
    now = Date.now(),
  ): Promise<DeploymentState> {
    return (await this.store.database.transaction(async () => {
      const model = (await this.store.getRequestedModel(modelId));
      if (!model) throw new Error(`deployment_model_not_found:${modelId}`);
      const state = (await this.ensureModel(model, now));
      if (state.activeOperationId !== null) {
        throw new Error(`deployment_operation_is_active:${modelId}`);
      }
      (await this.store.database.raw.prepare(
        `UPDATE deployment_states
         SET generation = generation + 1,
             observed_state = 'failed',
             retry_count = 0,
             next_retry_at = NULL,
             last_error = ?,
             controller_owner = NULL,
             controller_lease_until = NULL,
             updated_at = ?
         WHERE model_id = ? AND active_operation_id IS NULL`,
      ).run(reason.slice(0, 2_000), now, modelId));
      (await this.queueState(modelId));
      return (await this.getState(modelId))!;
    }));
  }

  async getState(modelId: string): Promise<DeploymentState | null> {
    const row = (await this.store.database.raw.prepare(
      "SELECT * FROM deployment_states WHERE model_id = ?",
    ).get(modelId)) as DeploymentStateRow | undefined;
    return row ? mapDeploymentState(row) : null;
  }

  async listStates(): Promise<DeploymentState[]> {
    const rows = (await this.store.database.raw.prepare(
      "SELECT * FROM deployment_states ORDER BY created_at, model_id",
    ).all()) as unknown as DeploymentStateRow[];
    return rows.map(mapDeploymentState);
  }

  async listDueStates(now = Date.now()): Promise<DeploymentState[]> {
    const rows = (await this.store.database.raw.prepare(
      `SELECT * FROM deployment_states
       WHERE (
         desired_state = 'active'
         AND observed_state != 'active'
         AND (next_retry_at IS NULL OR next_retry_at <= ?)
       ) OR (
         desired_state = 'inactive'
         AND observed_state != 'inactive'
       )
       ORDER BY updated_at, model_id`,
    ).all(now)) as unknown as DeploymentStateRow[];
    return rows.map(mapDeploymentState);
  }

  async claimOperation(
    modelId: string,
    kind: DeploymentOperationKind,
    options: {
      leaseMs?: number;
      metadata?: Record<string, unknown>;
      now?: number;
    } = {},
  ): Promise<DeploymentOperation | null> {
    return (await this.store.database.transaction(async () => {
      const now = options.now ?? Date.now();
      const model = (await this.store.getRequestedModel(modelId));
      if (!model) throw new Error(`deployment_model_not_found:${modelId}`);
      let state = (await this.ensureModel(model, now));
      const active = state.activeOperationId
        ? (await this.getOperation(state.activeOperationId))
        : null;
      if (
        active?.status === "running"
        && state.controllerOwner === this.ownerId
        && (state.controllerLeaseUntil ?? 0) > now
      ) {
        return active;
      }
      if (
        state.controllerOwner
        && state.controllerOwner !== this.ownerId
        && (state.controllerLeaseUntil ?? 0) > now
      ) {
        return null;
      }
      if (active?.status === "running") {
        (await this.finishOperationRow(
          active.id,
          "interrupted",
          "controller_lease_expired",
          "The previous controller lease expired before the operation completed.",
          now,
        ));
      }
      state = (await this.getState(modelId))!;
      // retryCount tracks consecutive failures and resets after success. The
      // operation attempt must remain unique within a generation after an
      // active route loses capacity and needs another activation.
      const previous = (await this.store.database.raw.prepare(
        `SELECT MAX(attempt) AS attempt FROM deployment_operations
         WHERE model_id = ? AND generation = ? AND kind = ?`,
      ).get(modelId, state.generation, kind)) as { attempt: number | null };
      const attempt = Math.max(state.retryCount, previous.attempt ?? 0) + 1;
      const incarnation = (await this.store.getRequestedModel(modelId))?.createdAt;
      if (incarnation === undefined) throw new Error("deployment_model_missing");
      const idempotencyKey = `${modelId}:${incarnation}:${state.generation}:${kind}:${attempt}`;
      const existing = (await this.store.database.raw.prepare(
        "SELECT * FROM deployment_operations WHERE idempotency_key = ?",
      ).get(idempotencyKey)) as DeploymentOperationRow | undefined;
      if (existing?.status === "running") return mapDeploymentOperation(existing);
      const operationId = newId("dop");
      (await this.store.database.raw.prepare(
        `INSERT INTO deployment_operations(
           id, model_id, generation, kind, status, attempt, idempotency_key,
           metadata_json, started_at, updated_at
         ) VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?, ?)`,
      ).run(
        operationId,
        modelId,
        state.generation,
        kind,
        attempt,
        idempotencyKey,
        JSON.stringify(options.metadata ?? {}),
        now,
        now,
      ));
      const observedState: DeploymentObservedState =
        kind === "deactivate" ? "stopping" : "preparing";
      (await this.store.database.raw.prepare(
        `UPDATE deployment_states
         SET observed_state = ?, active_operation_id = ?, controller_owner = ?,
             controller_lease_until = ?, next_retry_at = NULL, updated_at = ?
         WHERE model_id = ?`,
      ).run(
        observedState,
        operationId,
        this.ownerId,
        now + Math.max(1_000, options.leaseMs ?? 60_000),
        now,
        modelId,
      ));
      (await this.queueOperation(operationId));
      (await this.queueState(modelId));
      return (await this.getOperation(operationId))!;
    }));
  }

  async renewOperation(operationId: string, leaseMs = 60_000, now = Date.now()): Promise<boolean> {
    return (await this.store.database.transaction(async () => {
      const operation = (await this.getOperation(operationId));
      if (!operation || operation.status !== "running") return false;
      const changed = Number((await this.store.database.raw.prepare(
        `UPDATE deployment_states
         SET controller_lease_until = ?, updated_at = ?
         WHERE model_id = ? AND active_operation_id = ? AND controller_owner = ?`,
      ).run(now + Math.max(1_000, leaseMs), now, operation.modelId, operationId, this.ownerId)).changes);
      if (changed === 1) (await this.queueState(operation.modelId));
      return changed === 1;
    }));
  }

  async markWaitingCapacity(modelId: string, message: string | null = null, now = Date.now()): Promise<void> {
    (await this.store.database.transaction(async () => {
      (await this.store.database.raw.prepare(
        `UPDATE deployment_states
         SET observed_state = 'waiting_capacity', last_error = ?,
             active_operation_id = NULL, controller_owner = NULL,
             controller_lease_until = NULL, updated_at = ?
         WHERE model_id = ? AND desired_state = 'active'`,
      ).run(message, now, modelId));
      (await this.queueState(modelId));
    }));
  }

  async adoptObservedState(
    modelId: string,
    observedState: "active" | "inactive" | "degraded",
    now = Date.now(),
  ): Promise<void> {
    (await this.store.database.transaction(async () => {
      const state = (await this.getState(modelId));
      if (!state) return;
      (await this.store.database.raw.prepare(
        `UPDATE deployment_states
         SET observed_state = ?,
             observed_generation = CASE
               WHEN ? IN ('active', 'inactive') THEN generation
               ELSE observed_generation
             END,
             next_retry_at = CASE WHEN ? = 'degraded' THEN CAST(? AS BIGINT) ELSE NULL END,
             last_error = CASE WHEN ? = 'degraded' THEN last_error ELSE NULL END,
             updated_at = ?
         WHERE model_id = ? AND active_operation_id IS NULL`,
      ).run(
        observedState,
        observedState,
        observedState,
        now,
        observedState,
        now,
        modelId,
      ));
      (await this.queueState(modelId));
    }));
  }

  async activeOperationForModel(modelId: string): Promise<DeploymentOperation | null> {
    const state = (await this.getState(modelId));
    return state?.activeOperationId ? (await this.getOperation(state.activeOperationId)) : null;
  }

  async markCanary(operationId: string, now = Date.now()): Promise<boolean> {
    return (await this.setOperationObservedState(operationId, "canary", now));
  }

  async completeOperation(
    operationId: string,
    observedState: "active" | "inactive",
    metadata: Record<string, unknown> = {},
    now = Date.now(),
  ): Promise<boolean> {
    return (await this.store.database.transaction(async () => {
      const operation = (await this.getOperation(operationId));
      if (!operation || operation.status !== "running") return false;
      // A cell may register between its canary and commitRoute. Only the
      // reservation's own commit may publish that operation and its digest.
      if (observedState === "active" && await this.store.database.raw.prepare(
        "SELECT id FROM route_reservations WHERE operation_id = ? AND status = 'prepared' LIMIT 1",
      ).get(operationId)) return false;
      (await this.store.database.raw.prepare(
        `UPDATE deployment_operations
         SET status = 'succeeded', metadata_json = ?, updated_at = ?, finished_at = ?
         WHERE id = ? AND status = 'running'`,
      ).run(JSON.stringify({ ...operation.metadata, ...metadata }), now, now, operationId));
      (await this.store.database.raw.prepare(
        `UPDATE deployment_states
         SET observed_state = ?, observed_generation = generation,
             retry_count = 0, next_retry_at = NULL, last_error = NULL,
             active_operation_id = NULL, controller_owner = NULL,
             controller_lease_until = NULL, updated_at = ?
         WHERE model_id = ? AND active_operation_id = ?`,
      ).run(observedState, now, operation.modelId, operationId));
      (await this.queueOperation(operationId));
      (await this.queueState(operation.modelId));
      return true;
    }));
  }

  async failOperation(
    operationId: string,
    errorCode: string,
    errorMessage: string,
    options: { retryAt?: number | null; now?: number } = {},
  ): Promise<boolean> {
    return (await this.store.database.transaction(async () => {
      const now = options.now ?? Date.now();
      const operation = (await this.getOperation(operationId));
      if (!operation || operation.status !== "running") return false;
      (await this.finishOperationRow(operationId, "failed", errorCode, errorMessage, now));
      (await this.store.database.raw.prepare(
        `UPDATE deployment_states
         SET observed_state = 'failed', retry_count = retry_count + 1,
             next_retry_at = ?, last_error = ?, active_operation_id = NULL,
             controller_owner = NULL, controller_lease_until = NULL, updated_at = ?
         WHERE model_id = ? AND active_operation_id = ?`,
      ).run(options.retryAt ?? null, errorMessage.slice(0, 2_000), now, operation.modelId, operationId));
      (await this.failPreparedReservations(operationId, errorMessage, now));
      (await this.queueOperation(operationId));
      (await this.queueState(operation.modelId));
      return true;
    }));
  }

  async getOperation(operationId: string): Promise<DeploymentOperation | null> {
    const row = (await this.store.database.raw.prepare(
      "SELECT * FROM deployment_operations WHERE id = ?",
    ).get(operationId)) as DeploymentOperationRow | undefined;
    return row ? mapDeploymentOperation(row) : null;
  }

  /** The supervisor outlives its startup operation. A failure after the
   * canary must retire its exact route, leaving the successful canary in
   * history. A late callback must never tear down a replacement. */
  async recordActivationFailure(
    operationId: string,
    code: string,
    message: string,
    retryAt: number | null,
    now = Date.now(),
  ): Promise<boolean> {
    return this.store.database.transaction(async () => {
      const operation = await this.getOperation(operationId);
      if (!operation || operation.kind === "deactivate") return false;
      const state = await this.getState(operation.modelId);
      if (!state || state.desiredState !== "active" || state.generation !== operation.generation) return false;
      if (operation.status === "running") {
        if (state.activeOperationId !== operationId || state.controllerOwner !== this.ownerId) return false;
        if (!await this.failOperation(operationId, code, message, { retryAt, now })) return false;
      } else {
        if (operation.status !== "succeeded" || state.activeOperationId !== null ||
          state.observedGeneration !== operation.generation || !["active", "degraded"].includes(state.observedState)) return false;
        const reservationId = operation.metadata.routeReservationId;
        if (typeof reservationId !== "string") return false;
        const route = await this.getReservation(reservationId);
        if (!route || route.operationId !== operationId || route.modelId !== operation.modelId ||
          route.generation !== operation.generation || route.routeDigest !== operation.metadata.routeDigest ||
          route.status !== "committed") return false;
        const changed = await this.store.database.raw.prepare(
          `UPDATE deployment_states
           SET observed_state = 'failed', retry_count = retry_count + 1, next_retry_at = ?,
               last_error = ?, updated_at = ?
           WHERE model_id = ? AND generation = ? AND desired_state = 'active'
             AND active_operation_id IS NULL AND observed_state IN ('active', 'degraded')
             AND NOT EXISTS (SELECT 1 FROM deployment_operations
               WHERE model_id = ? AND generation = ? AND id <> ? AND started_at >= ?)`,
        ).run(retryAt, message.slice(0, 2_000), now, operation.modelId, operation.generation,
          operation.modelId, operation.generation, operationId, operation.finishedAt ?? operation.startedAt);
        if (!Number(changed.changes)) return false;
        await this.store.database.raw.prepare(
          `UPDATE route_reservations SET status = 'failed', error = ?, released_at = ?, updated_at = ?
           WHERE id = ? AND operation_id = ? AND status = 'committed'`,
        ).run(message.slice(0, 2_000), now, now, reservationId, operationId);
        await this.store.database.raw.prepare(
          `UPDATE deployment_stage_leases SET status = 'released', updated_at = ?
           WHERE reservation_id = ? AND status = 'committed'`,
        ).run(now, reservationId);
        await this.queueReservation(reservationId);
        await this.queueState(operation.modelId);
      }
      if (retryAt === null) await this.store.setRequestedModelActivationError(operation.modelId, message);
      else await this.store.setRequestedModelActivation(operation.modelId, false);
      return true;
    });
  }

  async listOperations(modelId: string, limit = 100): Promise<DeploymentOperation[]> {
    const rows = (await this.store.database.raw.prepare(
      `SELECT * FROM deployment_operations
       WHERE model_id = ?
       ORDER BY started_at DESC, id DESC
       LIMIT ?`,
    ).all(modelId, limit)) as unknown as DeploymentOperationRow[];
    return rows.map(mapDeploymentOperation).toReversed();
  }

  async prepareRoute(
    operationId: string,
    stages: readonly RouteStageReservation[],
    ttlMs = 90_000,
    now = Date.now(),
  ): Promise<RouteReservation> {
    if (stages.length === 0) throw new Error("route_reservation_requires_stages");
    return (await this.store.database.transaction(async () => {
      (await this.expireReservations(now));
      const operation = (await this.getOperation(operationId));
      if (!operation || operation.status !== "running") {
        throw new Error(`deployment_operation_not_running:${operationId}`);
      }
      const normalized = [...stages]
        .map((stage) => ({
          ...stage,
          memoryMiB: Math.max(0, Math.ceil(stage.memoryMiB)),
          capacityMiB: Math.max(0, Math.floor(stage.capacityMiB)),
          artifactBytes: Math.max(0, Math.ceil(stage.artifactBytes ?? 0)),
        }))
        .sort((left, right) => left.stageIndex - right.stageIndex || left.nodeId.localeCompare(right.nodeId));
      const requestedByNode = new Map<string, { requested: number; capacity: number }>();
      for (const stage of normalized) {
        if (!stage.nodeId || stage.stageIndex < 0 || stage.layerEnd <= stage.layerStart) {
          throw new Error("invalid_route_stage_reservation");
        }
        const current = requestedByNode.get(stage.nodeId) ?? {
          requested: 0,
          capacity: stage.capacityMiB,
        };
        current.requested += stage.memoryMiB;
        current.capacity = Math.min(current.capacity, stage.capacityMiB);
        requestedByNode.set(stage.nodeId, current);
      }
      for (const [nodeId, request] of requestedByNode) {
        const row = (await this.store.database.raw.prepare(
          `SELECT COALESCE(SUM(memory_mib), 0) AS leased
           FROM deployment_stage_leases
           WHERE node_id = ? AND status IN ('prepared', 'committed') AND expires_at > ?`,
        ).get(nodeId, now)) as { leased: number };
        if (Number(row.leased) + request.requested > request.capacity) {
          throw new Error(
            `route_capacity_conflict:${nodeId}:requested=${request.requested}:`
            + `leased=${Number(row.leased)}:capacity=${request.capacity}`,
          );
        }
      }
      const reservationId = newId("rsv");
      const expiresAt = now + Math.max(1_000, ttlMs);
      const routeDigest = createHash("sha256")
        .update(JSON.stringify(normalized))
        .digest("hex");
      (await this.store.database.raw.prepare(
        `INSERT INTO route_reservations(
           id, model_id, operation_id, generation, status, route_digest,
           stages_json, expires_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 'prepared', ?, ?, ?, ?, ?)`,
      ).run(
        reservationId,
        operation.modelId,
        operationId,
        operation.generation,
        routeDigest,
        JSON.stringify(normalized),
        expiresAt,
        now,
        now,
      ));
      const insertLease = this.store.database.raw.prepare(
        `INSERT INTO deployment_stage_leases(
           id, reservation_id, model_id, node_id, stage_index, memory_mib,
           status, expires_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'prepared', ?, ?, ?)`,
      );
      for (const stage of normalized) {
        (await insertLease.run(
          newId("dls"),
          reservationId,
          operation.modelId,
          stage.nodeId,
          stage.stageIndex,
          stage.memoryMiB,
          expiresAt,
          now,
          now,
        ));
      }
      (await this.queueReservation(reservationId));
      return (await this.getReservation(reservationId))!;
    }));
  }

  async commitRoute(
    reservationId: string,
    canary: Record<string, unknown>,
    now = Date.now(),
  ): Promise<RouteReservation> {
    return (await this.store.database.transaction(async () => {
      const reservation = (await this.getReservation(reservationId));
      if (!reservation) throw new Error(`route_reservation_not_found:${reservationId}`);
      if (reservation.status === "committed") return reservation;
      if (reservation.status !== "prepared") {
        throw new Error(`route_reservation_not_prepared:${reservationId}:${reservation.status}`);
      }
      if (reservation.expiresAt <= now) {
        (await this.expireReservations(now));
        throw new Error(`route_reservation_expired:${reservationId}`);
      }
      const state = await this.getState(reservation.modelId);
      if (state?.activeOperationId !== reservation.operationId || state.generation !== reservation.generation ||
        state.desiredState !== "active" || state.controllerOwner !== this.ownerId) {
        throw new Error(`route_reservation_superseded:${reservationId}`);
      }
      (await this.store.database.raw.prepare(
        `UPDATE route_reservations
         SET status = 'committed', canary_json = ?, committed_at = ?, updated_at = ?
         WHERE id = ? AND status = 'prepared'`,
      ).run(JSON.stringify(canary), now, now, reservationId));
      (await this.store.database.raw.prepare(
        `UPDATE deployment_stage_leases
         SET status = 'committed', updated_at = ?
         WHERE reservation_id = ? AND status = 'prepared'`,
      ).run(now, reservationId));
      const published = await this.completeOperation(
        reservation.operationId,
        "active",
        { routeReservationId: reservationId, routeDigest: reservation.routeDigest, canary },
        now,
      );
      if (!published) throw new Error(`route_reservation_superseded:${reservationId}`);
      // The managed model owns one live route. Keep the previous one reserved
      // until its replacement has passed publication, then retire both its
      // reservation and its stage leases in this same transaction.
      const previous = await this.store.database.raw.prepare(
        `SELECT id FROM route_reservations
         WHERE model_id = ? AND id <> ? AND status = 'committed' AND generation <= ?`,
      ).all(reservation.modelId, reservationId, reservation.generation) as unknown as Array<{ id: string }>;
      for (const { id } of previous) {
        await this.store.database.raw.prepare(
          `UPDATE route_reservations SET status = 'released', released_at = ?, updated_at = ?
           WHERE id = ? AND status = 'committed'`,
        ).run(now, now, id);
        await this.store.database.raw.prepare(
          `UPDATE deployment_stage_leases SET status = 'released', updated_at = ?
           WHERE reservation_id = ? AND status = 'committed'`,
        ).run(now, id);
        await this.queueReservation(id);
      }
      (await this.queueReservation(reservationId));
      return (await this.getReservation(reservationId))!;
    }));
  }

  async renewRoute(reservationId: string, ttlMs = 90_000, now = Date.now()): Promise<boolean> {
    return (await this.store.database.transaction(async () => {
      const expiresAt = now + Math.max(1_000, ttlMs);
      const changed = Number((await this.store.database.raw.prepare(
        `UPDATE route_reservations
         SET expires_at = ?, updated_at = ?
         WHERE id = ? AND status IN ('prepared', 'committed') AND expires_at > ?`,
      ).run(expiresAt, now, reservationId, now)).changes);
      if (changed === 0) return false;
      (await this.store.database.raw.prepare(
        `UPDATE deployment_stage_leases
         SET expires_at = ?, updated_at = ?
         WHERE reservation_id = ? AND status IN ('prepared', 'committed')`,
      ).run(expiresAt, now, reservationId));
      (await this.queueReservation(reservationId));
      return true;
    }));
  }

  async renewCommittedRoutesForModel(
    modelId: string,
    ttlMs = 90_000,
    now = Date.now(),
  ): Promise<number> {
    const rows = (await this.store.database.raw.prepare(
      `SELECT id FROM route_reservations
       WHERE model_id = ? AND status = 'committed' AND expires_at > ?`,
    ).all(modelId, now)) as unknown as Array<{ id: string }>;
    let renewed = 0;
    for (const row of rows) {
      if ((await this.renewRoute(row.id, ttlMs, now))) renewed += 1;
    }
    return renewed;
  }

  async releaseRoutesForModel(modelId: string, now = Date.now()): Promise<number> {
    return (await this.store.database.transaction(async () => {
      const rows = (await this.store.database.raw.prepare(
        `SELECT id FROM route_reservations
         WHERE model_id = ? AND status IN ('prepared', 'committed')`,
      ).all(modelId)) as unknown as Array<{ id: string }>;
      (await this.store.database.raw.prepare(
        `UPDATE route_reservations
         SET status = 'released', released_at = ?, updated_at = ?
         WHERE model_id = ? AND status IN ('prepared', 'committed')`,
      ).run(now, now, modelId));
      (await this.store.database.raw.prepare(
        `UPDATE deployment_stage_leases
         SET status = 'released', updated_at = ?
         WHERE model_id = ? AND status IN ('prepared', 'committed')`,
      ).run(now, modelId));
      for (const row of rows) (await this.queueReservation(row.id));
      return rows.length;
    }));
  }

  async getReservation(reservationId: string): Promise<RouteReservation | null> {
    const row = (await this.store.database.raw.prepare(
      "SELECT * FROM route_reservations WHERE id = ?",
    ).get(reservationId)) as RouteReservationRow | undefined;
    return row ? mapRouteReservation(row) : null;
  }

  async reservedMemoryByNode(now = Date.now()): Promise<Record<string, number>> {
    const rows = await this.store.database.raw.prepare(
      `SELECT node_id, SUM(memory_mib) AS leased
       FROM deployment_stage_leases
       WHERE status IN ('prepared', 'committed') AND expires_at > ?
       GROUP BY node_id`,
    ).all(now) as Array<{ node_id: string; leased: number | string }>;
    return Object.fromEntries(rows.map(row => [row.node_id, Math.max(0, Number(row.leased))]));
  }

  async listReservations(modelId: string, limit = 100): Promise<RouteReservation[]> {
    const rows = (await this.store.database.raw.prepare(
      `SELECT * FROM route_reservations
       WHERE model_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ?`,
    ).all(modelId, limit)) as unknown as RouteReservationRow[];
    return rows.map(mapRouteReservation).toReversed();
  }

  async timeline(modelId: string): Promise<DeploymentTimeline | null> {
    const state = (await this.getState(modelId));
    if (!state) return null;
    return {
      state,
      operations: (await this.listOperations(modelId)),
      reservations: (await this.listReservations(modelId)),
    };
  }

  async removeModelState(modelId: string): Promise<void> {
    (await this.store.database.transaction(async () => {
      (await this.releaseRoutesForModel(modelId));
      (await this.store.database.raw.prepare(
        "DELETE FROM deployment_states WHERE model_id = ?",
      ).run(modelId));
      (await this.store.database.enqueueRemoteChange("deployment_states", modelId, "delete", null));
    }));
  }

  private async setOperationObservedState(
    operationId: string,
    observedState: DeploymentObservedState,
    now: number,
  ): Promise<boolean> {
    return (await this.store.database.transaction(async () => {
      const operation = (await this.getOperation(operationId));
      if (!operation || operation.status !== "running") return false;
      const changed = Number((await this.store.database.raw.prepare(
        `UPDATE deployment_states
         SET observed_state = ?, updated_at = ?
         WHERE model_id = ? AND active_operation_id = ? AND controller_owner = ?`,
      ).run(observedState, now, operation.modelId, operationId, this.ownerId)).changes);
      if (changed === 1) {
        (await this.store.database.raw.prepare(
          "UPDATE deployment_operations SET updated_at = ? WHERE id = ?",
        ).run(now, operationId));
        (await this.queueOperation(operationId));
        (await this.queueState(operation.modelId));
      }
      return changed === 1;
    }));
  }

  private async finishOperationRow(
    operationId: string,
    status: Extract<DeploymentOperationStatus, "failed" | "interrupted">,
    errorCode: string,
    errorMessage: string,
    now: number,
  ): Promise<void> {
    (await this.store.database.raw.prepare(
      `UPDATE deployment_operations
       SET status = ?, error_code = ?, error_message = ?, updated_at = ?, finished_at = ?
       WHERE id = ? AND status IN ('pending', 'running')`,
    ).run(status, errorCode, errorMessage.slice(0, 2_000), now, now, operationId));
  }

  private async failPreparedReservations(operationId: string, error: string, now: number): Promise<void> {
    const rows = (await this.store.database.raw.prepare(
      `SELECT id FROM route_reservations
       WHERE operation_id = ? AND status = 'prepared'`,
    ).all(operationId)) as unknown as Array<{ id: string }>;
    (await this.store.database.raw.prepare(
      `UPDATE route_reservations
       SET status = 'failed', error = ?, released_at = ?, updated_at = ?
       WHERE operation_id = ? AND status = 'prepared'`,
    ).run(error.slice(0, 2_000), now, now, operationId));
    (await this.store.database.raw.prepare(
      `UPDATE deployment_stage_leases
       SET status = 'released', updated_at = ?
       WHERE reservation_id IN (
         SELECT id FROM route_reservations WHERE operation_id = ?
       ) AND status = 'prepared'`,
    ).run(now, operationId));
    for (const row of rows) (await this.queueReservation(row.id));
  }

  private async expireReservations(now: number): Promise<number> {
    const rows = (await this.store.database.raw.prepare(
      `SELECT id FROM route_reservations
       WHERE status IN ('prepared', 'committed') AND expires_at <= ?`,
    ).all(now)) as unknown as Array<{ id: string }>;
    if (rows.length === 0) return 0;
    (await this.store.database.raw.prepare(
      `UPDATE route_reservations
       SET status = 'expired', released_at = ?, updated_at = ?
       WHERE status IN ('prepared', 'committed') AND expires_at <= ?`,
    ).run(now, now, now));
    (await this.store.database.raw.prepare(
      `UPDATE deployment_stage_leases
       SET status = 'expired', updated_at = ?
       WHERE status IN ('prepared', 'committed') AND expires_at <= ?`,
    ).run(now, now));
    for (const row of rows) (await this.queueReservation(row.id));
    return rows.length;
  }

  private async queueAll(): Promise<void> {
    for (const state of (await this.listStates())) (await this.queueState(state.modelId));
    const operations = (await this.store.database.raw.prepare(
      "SELECT id FROM deployment_operations",
    ).all()) as unknown as Array<{ id: string }>;
    for (const operation of operations) (await this.queueOperation(operation.id));
    const reservations = (await this.store.database.raw.prepare(
      "SELECT id FROM route_reservations",
    ).all()) as unknown as Array<{ id: string }>;
    for (const reservation of reservations) (await this.queueReservation(reservation.id));
  }

  private async queueState(modelId: string): Promise<void> {
    const state = (await this.getState(modelId));
    if (!state) return;
    (await this.store.database.enqueueRemoteChange("deployment_states", modelId, "upsert", {
      model_id: state.modelId,
      desired_state: state.desiredState,
      observed_state: state.observedState,
      generation: state.generation,
      observed_generation: state.observedGeneration,
      retry_count: state.retryCount,
      next_retry_at: state.nextRetryAt,
      last_error: state.lastError,
      active_operation_id: state.activeOperationId,
      controller_owner: state.controllerOwner,
      controller_lease_until: state.controllerLeaseUntil,
      created_at: state.createdAt,
      updated_at: state.updatedAt,
    }));
  }

  private async queueOperation(operationId: string): Promise<void> {
    const operation = (await this.getOperation(operationId));
    if (!operation) return;
    (await this.store.database.enqueueRemoteChange("deployment_operations", operationId, "upsert", {
      id: operation.id,
      model_id: operation.modelId,
      generation: operation.generation,
      kind: operation.kind,
      status: operation.status,
      attempt: operation.attempt,
      idempotency_key: operation.idempotencyKey,
      error_code: operation.errorCode,
      error_message: operation.errorMessage,
      metadata: operation.metadata,
      started_at: operation.startedAt,
      updated_at: operation.updatedAt,
      finished_at: operation.finishedAt,
    }));
  }

  private async queueReservation(reservationId: string): Promise<void> {
    const reservation = (await this.getReservation(reservationId));
    if (!reservation) return;
    (await this.store.database.enqueueRemoteChange("route_reservations", reservationId, "upsert", {
      id: reservation.id,
      model_id: reservation.modelId,
      operation_id: reservation.operationId,
      generation: reservation.generation,
      status: reservation.status,
      route_digest: reservation.routeDigest,
      stages: reservation.stages,
      canary: reservation.canary,
      expires_at: reservation.expiresAt,
      committed_at: reservation.committedAt,
      released_at: reservation.releasedAt,
      error: reservation.error,
      created_at: reservation.createdAt,
      updated_at: reservation.updatedAt,
    }));
    const leases = (await this.store.database.raw.prepare(
      "SELECT id FROM deployment_stage_leases WHERE reservation_id = ?",
    ).all(reservationId)) as unknown as Array<{ id: string }>;
    for (const lease of leases) (await this.queueStageLease(lease.id));
  }

  private async queueStageLease(leaseId: string): Promise<void> {
    const row = (await this.store.database.raw.prepare(
      "SELECT * FROM deployment_stage_leases WHERE id = ?",
    ).get(leaseId)) as
      | {
          id: string;
          reservation_id: string;
          model_id: string;
          node_id: string;
          stage_index: number;
          memory_mib: number;
          status: string;
          expires_at: number;
          created_at: number;
          updated_at: number;
        }
      | undefined;
    if (!row) return;
    (await this.store.database.enqueueRemoteChange("deployment_stage_leases", leaseId, "upsert", {
      id: row.id,
      reservation_id: row.reservation_id,
      model_id: row.model_id,
      node_id: row.node_id,
      stage_index: Number(row.stage_index),
      memory_mib: Number(row.memory_mib),
      status: row.status,
      expires_at: Number(row.expires_at),
      created_at: Number(row.created_at),
      updated_at: Number(row.updated_at),
    }));
  }
}

function mapDeploymentState(row: DeploymentStateRow): DeploymentState {
  return {
    modelId: row.model_id,
    desiredState: row.desired_state,
    observedState: row.observed_state,
    generation: Number(row.generation),
    observedGeneration: Number(row.observed_generation),
    retryCount: Number(row.retry_count),
    nextRetryAt: row.next_retry_at === null ? null : Number(row.next_retry_at),
    lastError: row.last_error,
    activeOperationId: row.active_operation_id,
    controllerOwner: row.controller_owner,
    controllerLeaseUntil:
      row.controller_lease_until === null ? null : Number(row.controller_lease_until),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapDeploymentOperation(row: DeploymentOperationRow): DeploymentOperation {
  return {
    id: row.id,
    modelId: row.model_id,
    generation: Number(row.generation),
    kind: row.kind,
    status: row.status,
    attempt: Number(row.attempt),
    idempotencyKey: row.idempotency_key,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    metadata: JSON.parse(row.metadata_json) as Record<string, unknown>,
    startedAt: Number(row.started_at),
    updatedAt: Number(row.updated_at),
    finishedAt: row.finished_at === null ? null : Number(row.finished_at),
  };
}

function mapRouteReservation(row: RouteReservationRow): RouteReservation {
  return {
    id: row.id,
    modelId: row.model_id,
    operationId: row.operation_id,
    generation: Number(row.generation),
    status: row.status,
    routeDigest: row.route_digest,
    stages: JSON.parse(row.stages_json) as RouteStageReservation[],
    canary: row.canary_json
      ? JSON.parse(row.canary_json) as Record<string, unknown>
      : null,
    expiresAt: Number(row.expires_at),
    committedAt: row.committed_at === null ? null : Number(row.committed_at),
    releasedAt: row.released_at === null ? null : Number(row.released_at),
    error: row.error,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}
