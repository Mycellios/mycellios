import type { Prisma } from "./client.js";

type Scope = { spaceId: string; userId: string };

/** Dispatch and admission of a returning PC both use this transaction lock. */
export async function lockWorkReservations(tx: Prisma.TransactionClient, scope: Scope) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`work:${scope.spaceId}:${scope.userId}`}, 0))`;
}

export async function activeWorkReservations(tx: Pick<Prisma.TransactionClient, "task">, scope: Scope) {
  const tasks = await tx.task.findMany({
    where: { spaceId: scope.spaceId, userId: scope.userId, delegationState: "running" },
    select: {
      id: true,
      resources: true,
      delegatedRunId: true,
      runs: {
        where: {
          trigger: "delegated_task",
          status: "queued",
          waitingForDevice: { not: null },
          startedAt: null,
          checkpoint: null,
        },
        select: { id: true },
      },
    },
  });
  // An initial turn parked before any work releases its reservation. A paused
  // continuation keeps it, as does a task whose current run is already leased.
  return tasks
    .filter(task => !task.runs.some(run => run.id === task.delegatedRunId))
    .map(({ id, resources }) => ({ id, resources }));
}
