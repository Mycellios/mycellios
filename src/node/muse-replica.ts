import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import type { AdapterChunk, AdapterRequest, InferenceAdapter } from "../adapters/base.js";
import { launchMuse } from "../adapters/muse-local.js";
import { DEPLOYMENT_CANARY_CHALLENGE_PROMPT, DEPLOYMENT_CANARY_CHALLENGE_MAX_OUTPUT_TOKENS } from "../contracts/evidence-challenge.js";
import { museDeployment, museProfile, type MuseProfile } from "../contracts/muse.js";
import type { ModelDeployment } from "../contracts/types.js";
import type { NativeReplicaSlot } from "../worker/native-replica-slot.js";

const settings = z.strictObject({
  profile: museProfile,
  ggufPath: z.string().refine(p => isAbsolute(p) && /\.gguf$/i.test(p)),
  binaryPath: z.string().refine(isAbsolute),
  port: z.int().min(1024).max(65535),
});
type Options = { nodeId: string; buildSourceId: string; enabled: (profile: MuseProfile) => boolean };
type Backend = ReturnType<typeof launchMuse>;

function reject(): never { throw new Error("muse_replica_unavailable"); }
async function stamp(path: string) {
  const stat = await lstat(path, { bigint: true });
  if (!stat.isFile() || stat.size < 4n) reject();
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/");
}

export class MuseReplica implements NativeReplicaSlot, InferenceAdapter {
  readonly kind = "muse" as const;
  private readonly config: z.infer<typeof settings>;
  private timer?: NodeJS.Timeout;
  private backend: Backend | null = null;
  private active: { deployment: ModelDeployment; stamp: string; checkedAt: number } | null = null;
  private job: { id: string; controller: AbortController } | null = null;
  private checking: AbortController | null = null;
  private stopped = false;
  private closing: Promise<void> | null = null;
  private retryAt = 0;

  constructor(input: unknown, private readonly options: Options) {
    this.config = settings.parse(input);
  }

  get model() { return this.config.profile.model; }
  private enabled() { return !this.stopped && this.options.enabled(this.config.profile); }
  private async stamp() { return (await stamp(this.config.ggufPath)) + ":" + (await stamp(this.config.binaryPath)); }

  start() {
    if (this.timer) return;
    void this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, 5000);
    this.timer.unref();
  }

  async refresh() {
    if (!this.enabled()) return this.withdraw();
    if (this.checking || this.closing || Date.now() < this.retryAt) return;
    const controller = new AbortController();
    this.checking = controller;
    const { profile, ggufPath, binaryPath } = this.config;
    try {
      const current = await this.stamp();
      if (this.active) {
        if (this.active.stamp !== current || !await this.backend?.ready(controller.signal)) reject();
        if (this.active) this.active.checkedAt = Date.now();
        return;
      }
      for (const [file, expected] of [[binaryPath, profile.binarySha256], [ggufPath, profile.modelDigest.slice(7)]] as const) {
        const hash = createHash("sha256");
        for await (const part of createReadStream(file, { signal: controller.signal })) hash.update(part);
        if (hash.digest("hex") !== expected) reject();
      }
      if (await this.stamp() !== current || !this.enabled()) reject();
      controller.signal.throwIfAborted();
      const backend = this.backend = launchMuse(this.config);
      void backend.closed.then(() => { if (this.backend === backend) this.withdraw(); });
      await backend.wait(controller.signal);
      if (await this.stamp() !== current || !this.enabled()) reject();
      controller.signal.throwIfAborted();
      const deployment = museDeployment(profile, this.options.nodeId, this.options.buildSourceId, randomUUID());
      this.active = { deployment, stamp: current, checkedAt: Date.now() };
    } catch {
      if (!controller.signal.aborted) this.retryAt = Date.now() + 60_000;
      this.withdraw();
    } finally { this.checking = null; }
  }

  withdraw() {
    this.active = null;
    this.checking?.abort();
    this.job?.controller.abort();
    const previous = this.backend;
    this.backend = null;
    if (previous) this.closing = previous.stop().finally(() => { this.closing = null; });
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.withdraw();
    await this.closing;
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
    const backend = this.backend;
    const { profile } = this.config;
    const { request, lease } = job;
    if (!activation || !backend || !this.adapterFor(request.model, profile.modelDigest)) reject();
    if (!lease && !(job.jobId.startsWith("evidence-") && request.workload_class === "benchmark"
      && request.max_tokens === DEPLOYMENT_CANARY_CHALLENGE_MAX_OUTPUT_TOKENS && request.temperature === 0
      && request.messages.length === 1 && request.messages[0]?.role === "user"
      && request.messages[0].content === DEPLOYMENT_CANARY_CHALLENGE_PROMPT)) reject();
    const remaining = lease ? lease.deadline - Date.now() : request.deadline_ms;
    if (!remaining || remaining <= 0 || (lease && !lease.id)) reject();
    const controller = new AbortController();
    const deadline = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(remaining)]);
    this.job = { id: job.jobId, controller };
    const check = async () => {
      if (await this.stamp() !== activation.stamp || !await backend.ready(deadline)
        || this.active !== activation || !this.enabled()) reject();
      deadline.throwIfAborted();
    };
    try {
      await check();
      let usage: AdapterChunk | undefined;
      for await (const chunk of backend.generate(request, deadline)) {
        if (!this.enabled() || activation !== this.active) reject();
        if (chunk.metrics) usage = chunk;
        else yield chunk;
      }
      if (!usage?.metrics?.inputTokens || !usage.metrics.outputTokens
        || usage.metrics.inputTokens + usage.metrics.outputTokens > profile.contextLimit) reject();
      await check();
      yield usage;
    } catch {
      // Do not leak local paths, prompts or backend diagnostics.
      reject();
    } finally { this.job = null; }
  }

  async cancel(id: string) { if (this.job?.id === id) this.job.controller.abort(); }
  async warm(model: string) { if (this.deployments()[0]?.model !== model) reject(); }
  async probe() { return { kind: this.kind, models: this.deployments().map(d => d.model), streaming: true, embeddings: false, reranking: false }; }
  async metrics() { return { ready: !!this.deployments().length, loadedModels: (await this.probe()).models, activeJobs: Number(!!this.job) }; }
}
