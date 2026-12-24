import type { FastifyInstance } from "fastify";
import type { CoordinatorConfig } from "../core/config.js";
import type { EconomicLedger } from "../economy/economic-ledger.js";
import type { Scheduler } from "../scheduler/scheduler.js";
import type { WorkerHub } from "./worker-hub.js";
import type { initializeManagedProvider } from "./managed-provider.js";
import { visibleModels } from "./managed-vast.js";
import { mycelliosModelCatalog } from "./model-credit-pricing.js";
import { readMuseGpu } from "./muse-gpu.js";
import { cachedPublicModels, publicModels } from "./public-models.js";

export function mountPublicCatalogRoutes(app: FastifyInstance, config: CoordinatorConfig,
  scheduler: Scheduler, hub: WorkerHub, economicLedger: EconomicLedger,
  managedGateway: Awaited<ReturnType<typeof initializeManagedProvider>>) {
  app.get("/public/v1/muse-gpu", async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    return { gpu: await readMuseGpu(process.env.MYCELLIOS_MUSE_GPU_FILE) };
  });

  const readPublicModels = cachedPublicModels(async () => {
    const models = await scheduler.listAvailableModels({ connectedWorkerIds: hub.connectedWorkerIds() }, config);
    const [catalog, media] = await Promise.all([
      mycelliosModelCatalog(models, economicLedger, managedGateway && { catalog: managedGateway.publicCatalog }),
      managedGateway?.mediaCatalog() ?? [],
    ]);
    return visibleModels(publicModels(catalog, media), null);
  });
  app.get("/public/v1/models", async (_request, reply) => {
    reply.header("Cache-Control", "public, max-age=15");
    return { data: await readPublicModels() };
  });
}
