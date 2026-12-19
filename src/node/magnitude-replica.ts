import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, isAbsolute } from "node:path";
import { z } from "zod";
import type { AdapterChunk, AdapterRequest, InferenceAdapter } from "../adapters/base.js";
import { LocalMagnitude } from "../adapters/magnitude-local.js";
import { DEPLOYMENT_CANARY_CHALLENGE_PROMPT, DEPLOYMENT_CANARY_CHALLENGE_MAX_OUTPUT_TOKENS } from "../contracts/evidence-challenge.js";
import { magnitudeDeployment, magnitudeProfile, type MagnitudeProfile } from "../contracts/magnitude.js";
import type { ModelDeployment } from "../contracts/types.js";
import type { NativeReplicaSlot } from "../worker/native-replica-slot.js";

const settings = z.object({
  profile: magnitudeProfile,
  localId: z.string().regex(/^local:[^\s]{1,500}$/),
  ggufPath: z.string().refine(p => isAbsolute(p) && /\.gguf$/i.test(p)),
  port: z.int().min(1).max(65535).default(10100),
}).strict();
const service = z.object({
  id: z.string().min(1), version: z.string(),
  state: z.object({ _tag: z.literal("Ready"), hardware: z.object({
    backend: z.string(), cpuModel: z.string().optional(), gpuCount: z.int().nonnegative(),
  }) }),
});
type Snapshot = Awaited<ReturnType<LocalMagnitude["inspect"]>>;
type Options = { nodeId: string; buildSourceId: string; enabled: (profile: MagnitudeProfile) => boolean };
type Activation = { deployment: ModelDeployment; instance: string; stamp: string; checkedAt: number };

function reject(): never { throw new Error("magnitude_replica_unavailable"); }

/** A watched folder must be unambiguous. The path never leaves the device. */
async function fileStamp(path: string): Promise<string> {
  const entries = await readdir(dirname(path), { withFileTypes: true });
  if (entries.some(e => e.isDirectory() || e.isSymbolicLink() || (/\.gguf$/i.test(e.name) && e.name !== basename(path)))) reject();
  const stat = await lstat(path, { bigint: true });
  if (!stat.isFile() || stat.size < 4n) reject();
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/");
}

export class MagnitudeReplica implements NativeReplicaSlot, InferenceAdapter {
  readonly kind = "magnitude" as const;
  private readonly config: z.infer<typeof settings>;
  private readonly client: LocalMagnitude;
  private timer?: NodeJS.Timeout;
  private active: Activation | null = null;
  private job: { id: string; controller: AbortController } | null = null;
  private checking: AbortController | null = null;
  private stopped = false;

  constructor(input: unknown, private readonly options: Options) {
    this.config = settings.parse(input);
    this.client = new LocalMagnitude(this.config.port);
  }

  private verify({ health, data }: Snapshot): string {
    const info = service.parse(health);
    const { profile, localId, ggufPath } = this.config;
    const hardware = info.state.hardware;
    const matches = data.filter(m => m.id === localId);
    const model = matches[0];
    if (info.version !== profile.version || hardware.backend !== profile.backend
      || (profile.backend === "cpu" ? hardware.cpuModel !== profile.deviceName : hardware.gpuCount !== 1)
      || matches.length !== 1 || model?.owned_by !== "folder" || model.description !== "Found in " + dirname(ggufPath)
      || typeof model.context_length !== "number" || model.context_length < profile.contextLimit) reject();
    return info.id;
  }

  start() {
    if (this.timer) return;
    void this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, 10_000);
    this.timer.unref();
  }

  private enabled() { return !this.stopped && this.options.enabled(this.config.profile); }

  async refresh() {
    if (!this.enabled()) return this.withdraw();
    if (this.checking) return;
    const controller = new AbortController();
    this.checking = controller;
    const { profile, ggufPath } = this.config;
    try {
      const stamp = await fileStamp(ggufPath);
      const instance = this.verify(await this.client.inspect(controller.signal));
      if (this.active && (this.active.stamp !== stamp || this.active.instance !== instance)) {
        this.withdraw();
        return;
      }
      if (!this.active) {
        const hash = createHash("sha256");
        for await (const part of createReadStream(ggufPath, { signal: controller.signal })) hash.update(part);
        if ("sha256:" + hash.digest("hex") !== profile.modelDigest || stamp !== await fileStamp(ggufPath)
          || instance !== this.verify(await this.client.inspect(controller.signal))) reject();
        controller.signal.throwIfAborted();
        if (!this.enabled()) return;
        const deployment = magnitudeDeployment(profile, this.options.nodeId, this.options.buildSourceId, randomUUID());
        this.active = { deployment, instance, stamp, checkedAt: Date.now() };
      } else this.active.checkedAt = Date.now();
    } catch { this.withdraw(); }
    finally { this.checking = null; }
  }

  withdraw() {
    this.active = null;
    this.checking?.abort();
    this.job?.controller.abort();
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.withdraw();
  }

  deployments(): ModelDeployment[] {
    if (!this.active || !this.enabled() || Date.now() - this.active.checkedAt > 30_000) return [];
    return [{ ...this.active.deployment, freeSlots: this.job ? 0 : 1 }];
  }

  adapterFor(model: string, modelDigest: string) {
    const deployment = this.deployments()[0];
    return deployment?.model === model && deployment.modelDigest === modelDigest && deployment.freeSlots ? this : null;
  }

  async *generate(job: AdapterRequest, signal: AbortSignal): AsyncIterable<AdapterChunk> {
    const activation = this.active;
    const { profile, localId, ggufPath } = this.config;
    const { request, lease } = job;
    if (!activation || !this.adapterFor(request.model, profile.modelDigest)) reject();
    if (!lease && !(job.jobId.startsWith("evidence-") && request.workload_class === "benchmark"
      && request.max_tokens === DEPLOYMENT_CANARY_CHALLENGE_MAX_OUTPUT_TOKENS && request.temperature === 0
      && request.messages.length === 1 && request.messages[0]?.role === "user"
      && request.messages[0].content === DEPLOYMENT_CANARY_CHALLENGE_PROMPT)) reject();
    const remaining = lease ? lease.deadline - Date.now() : request.deadline_ms;
    if (!remaining || remaining <= 0 || (lease && !lease.id)) reject();
    const controller = new AbortController();
    const deadline = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(remaining)]);
    this.job = { id: job.jobId, controller };
    const check = (snapshot: Snapshot) => {
      if (this.active !== activation || !this.enabled() || this.verify(snapshot) !== activation.instance) reject();
    };
    try {
      if (await fileStamp(ggufPath) !== activation.stamp) reject();
      let usage: AdapterChunk | undefined;
      // Only the loopback transport knows the local id. It receives neither the lease nor routing metadata.
      for await (const chunk of this.client.generate({
        jobId: job.jobId, request: { ...request, model: localId },
      }, deadline, check)) {
        if (!this.enabled()) reject();
        if (chunk.metrics) usage = chunk;
        else yield chunk;
      }
      if (!usage?.metrics?.inputTokens || !usage.metrics.outputTokens
        || usage.metrics.inputTokens + usage.metrics.outputTokens > profile.contextLimit
        || await fileStamp(ggufPath) !== activation.stamp) reject();
      check(await this.client.inspect(deadline));
      deadline.throwIfAborted();
      yield usage;
    } catch {
      if (!deadline.aborted) this.withdraw();
      // Local validation errors can contain the owner's file path.
      reject();
    } finally { this.job = null; }
  }

  async cancel(id: string) { if (this.job?.id === id) this.job.controller.abort(); }
  async warm(model: string) { if (this.deployments()[0]?.model !== model) reject(); }
  async probe() { return { kind: this.kind, models: this.deployments().map(d => d.model), streaming: true, embeddings: false, reranking: false }; }
  async metrics() { return { ready: !!this.deployments().length, loadedModels: (await this.probe()).models, activeJobs: Number(!!this.job) }; }
}
