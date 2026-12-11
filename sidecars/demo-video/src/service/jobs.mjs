// Durable job queue and worker pool. Each job lives in its own folder:
//   request.json  what to record (written once at submit)
//   job.json      status, owner and timestamps
//   result.json   outputs, written by the job process
//   out/          the files a client may download
// The pool runs at most `concurrency` jobs, one per tenant at a time, in a
// child process with a scrubbed environment and a hard time limit.
//
// All admission and scheduling decisions happen synchronously on the event
// loop before any await, so concurrent requests cannot overshoot the limits.
import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, readdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {formatTrustedHosts} from './netguard.mjs';

const runner = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run-job.mjs');
const ID = /^[0-9a-f-]{36}$/;
const FILE_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
// Only what the job process needs; the service token never reaches it.
const PASS_ENV = ['PATH', 'HOME', 'LANG', 'TZ', 'PLAYWRIGHT_BROWSERS_PATH', 'DEMO_VIDEO_TTS_DIR', 'DEMO_VIDEO_MAX_EGRESS_BYTES', 'DEMO_VIDEO_RENDER_WORKERS', 'DEMO_VIDEO_CHROMIUM_SANDBOX', 'FONTCONFIG_PATH'];
const ACTIVE = new Set(['queued', 'running']);

let tempCounter = 0;
async function writeJson(file, value) {
  const temp = `${file}.${process.pid}.${++tempCounter}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2));
  await rename(temp, file);
}

export class KeyConflict extends Error {
  constructor(message) {
    super(message);
    this.code = 'idempotency_conflict';
  }
}

function requestDigest(request) {
  return createHash('sha256').update(JSON.stringify(request)).digest('hex');
}

export class QueueFull extends Error {
  constructor(message) {
    super(message);
    this.code = 'queue_full';
  }
}

export class JobQueue {
  constructor({dataDir, trusted = new Map(), concurrency = 1, maxQueued = 50, maxQueuedPerTenant = 3, maxStoredPerTenant = 20, timeoutMs = 10 * 60 * 1000, retentionMs = 24 * 3600 * 1000, log = () => {}}) {
    this.dir = path.join(dataDir, 'jobs');
    Object.assign(this, {trusted, concurrency, maxQueued, maxQueuedPerTenant, maxStoredPerTenant, timeoutMs, retentionMs, log});
    this.jobs = new Map();
    this.order = [];
    // id -> child process, or null while the job is starting.
    this.running = new Map();
    this.saving = new Map();
  }

  // Loads jobs from disk. A job that was running when the service stopped did
  // not finish; it is marked failed instead of silently re-running.
  async start() {
    await mkdir(this.dir, {recursive: true});
    for (const id of await readdir(this.dir)) {
      if (!ID.test(id)) continue;
      try {
        const job = JSON.parse(await readFile(path.join(this.dir, id, 'job.json'), 'utf8'));
        this.jobs.set(id, job);
        if (job.status === 'queued') this.order.push(id);
        else if (job.status === 'running') {
          Object.assign(job, {status: 'failed', error: 'the service restarted during the render', finishedAt: Date.now()});
          await this.save(job);
          await rm(path.join(this.dir, id, 'work'), {recursive: true, force: true});
        }
      } catch {
        await rm(path.join(this.dir, id), {recursive: true, force: true});
      }
    }
    this.order.sort((a, b) => this.jobs.get(a).createdAt - this.jobs.get(b).createdAt);
    await this.sweep();
    this.sweeper = setInterval(() => this.sweep().catch(() => {}), 10 * 60 * 1000).unref();
    this.pump();
  }

  async stop() {
    clearInterval(this.sweeper);
    this.stopped = true;
    for (const child of this.running.values()) if (child) killGroup(child);
  }

  // Writes for one job happen one at a time, in order, so an earlier progress
  // write can never land after the final status.
  save(job) {
    const snapshot = {...job};
    const previous = this.saving.get(job.id) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(() => writeJson(path.join(this.dir, job.id, 'job.json'), snapshot));
    this.saving.set(job.id, next);
    next.finally(() => {
      if (this.saving.get(job.id) === next) this.saving.delete(job.id);
    }).catch(() => {});
    return next;
  }

  // Same tenant and idempotency key: the same job, never a second render (and
  // never a second charge). A different request under a used key is refused.
  findByKey(tenant, key, request) {
    if (!key) return null;
    const digest = requestDigest(request);
    for (const job of this.jobs.values()) {
      if (job.tenant === tenant && job.key === key && !job.canceled) {
        if (job.digest !== digest) throw new KeyConflict('this idempotency key was used for a different request');
        return job;
      }
    }
    return null;
  }

  // The same raw body under the same key is the same job. This needs no validation (and so no DNS), so a
  // repeated submission still finds its job while the site's DNS is down or has changed.
  findByRawKey(tenant, key, rawDigest) {
    if (!key) return null;
    for (const job of this.jobs.values()) {
      if (job.tenant === tenant && job.key === key && !job.canceled && job.rawDigest === rawDigest) return job;
    }
    return null;
  }

  async submit(tenant, request, key = null, rawDigest = null) {
    const existing = this.findByKey(tenant, key, request);
    if (existing) return {job: existing, created: false};
    // Admission is decided synchronously, then the job is registered as
    // "storing" so no other request can take its slot during the disk writes.
    const mine = [...this.jobs.values()].filter((j) => j.tenant === tenant);
    if (this.order.length + this.pending() >= this.maxQueued) throw new QueueFull('the render queue is full; try again later');
    if (mine.filter((j) => ACTIVE.has(j.status) || j.status === 'storing').length >= this.maxQueuedPerTenant) {
      throw new QueueFull(`at most ${this.maxQueuedPerTenant} renders per account at a time`);
    }
    // Failed jobs hold no output and are not worth a slot: a run of failures must not lock the tenant out.
    if (mine.filter((j) => j.status !== 'failed').length >= this.maxStoredPerTenant) throw new QueueFull(`at most ${this.maxStoredPerTenant} stored renders per account; delete some first`);
    const id = randomUUID();
    const job = {id, tenant, key, digest: key ? requestDigest(request) : null, rawDigest: key ? rawDigest : null, status: 'storing', phase: null, error: null, createdAt: Date.now(), startedAt: null, finishedAt: null};
    this.jobs.set(id, job);
    try {
      await mkdir(path.join(this.dir, id), {recursive: true});
      await writeJson(path.join(this.dir, id, 'request.json'), request);
      job.status = 'queued';
      await this.save(job);
    } catch (error) {
      this.jobs.delete(id);
      await rm(path.join(this.dir, id), {recursive: true, force: true});
      throw error;
    }
    if (job.canceled) {
      this.jobs.delete(id);
      await rm(path.join(this.dir, id), {recursive: true, force: true});
      throw new Error('canceled');
    }
    this.order.push(id);
    this.pump();
    return {job, created: true};
  }

  pending() {
    let n = 0;
    for (const job of this.jobs.values()) if (job.status === 'storing') n++;
    return n;
  }

  // A tenant sees only its own jobs; anything else reads as "not found".
  get(tenant, id) {
    const job = ID.test(id) ? this.jobs.get(id) : null;
    return job && job.tenant === tenant && job.status !== 'storing' && !job.canceled ? job : null;
  }

  async result(job) {
    if (job.status !== 'succeeded') return null;
    try {
      return JSON.parse(await readFile(path.join(this.dir, job.id, 'result.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  filePath(job, name) {
    if (!FILE_NAME.test(name) || path.basename(name) !== name) throw new Error('invalid output name');
    return path.join(this.dir, job.id, 'out', name);
  }

  // Deleting is immediate for the client: the job disappears from reads at
  // once; a running render is killed and its folder removed when it exits.
  async cancel(job) {
    job.canceled = true;
    if (this.running.has(job.id)) {
      const child = this.running.get(job.id);
      if (child) killGroup(child);
      return;
    }
    this.order = this.order.filter((id) => id !== job.id);
    this.jobs.delete(job.id);
    await this.saving.get(job.id)?.catch(() => {});
    await rm(path.join(this.dir, job.id), {recursive: true, force: true});
  }

  pump() {
    while (!this.stopped && this.running.size < this.concurrency) {
      const busy = new Set([...this.running.keys()].map((id) => this.jobs.get(id)?.tenant));
      // Fairness: the oldest job whose tenant has nothing running yet.
      const index = this.order.findIndex((id) => !busy.has(this.jobs.get(id).tenant));
      if (index < 0) return;
      const [id] = this.order.splice(index, 1);
      // Reserve the slot before the first await.
      this.running.set(id, null);
      this.run(this.jobs.get(id)).catch((error) => this.log('job crashed', {id, error: String(error)}));
    }
  }

  async run(job) {
    const dir = path.join(this.dir, job.id);
    let code = null;
    let lastError = null;
    let stderr = '';
    let timer;
    try {
      Object.assign(job, {status: 'running', startedAt: Date.now()});
      await this.save(job);
      if (job.canceled || this.stopped) return;
      const env = Object.fromEntries(PASS_ENV.filter((k) => process.env[k] != null).map((k) => [k, process.env[k]]));
      env.DEMO_VIDEO_TRUSTED_HOSTS = formatTrustedHosts(this.trusted);
      const child = spawn(process.execPath, [runner, dir], {env, detached: true, stdio: ['ignore', 'pipe', 'pipe']});
      this.running.set(job.id, child);
      timer = setTimeout(() => {
        job.timedOut = true;
        killGroup(child);
      }, this.timeoutMs);
      let buffer = '';
      child.stdout.on('data', (chunk) => {
        buffer += chunk;
        let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          try {
            const event = JSON.parse(line);
            if (event.phase === 'error') lastError = String(event.message).slice(0, 300);
            else if (event.phase && !job.canceled) {
              job.phase = event.format ? `${event.phase} ${event.format}` : event.phase;
              this.save(job).catch(() => {});
            }
          } catch {}
        }
        // Progress lines are short; anything longer is not the protocol.
        if (buffer.length > 4096) buffer = '';
      });
      // stderr is for operators only; keep a short tail, never return it.
      child.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-4000);
      });
      code = await new Promise((resolve) => {
        child.once('error', (error) => {
          stderr += String(error);
          resolve(-1);
        });
        child.once('close', resolve);
      });
    } finally {
      clearTimeout(timer);
      this.running.delete(job.id);
      job.finishedAt = Date.now();
      if (job.canceled) {
        this.jobs.delete(job.id);
        await this.saving.get(job.id)?.catch(() => {});
        await rm(dir, {recursive: true, force: true});
      } else if (code === 0) {
        Object.assign(job, {status: 'succeeded', phase: 'done'});
      } else {
        const error = job.timedOut ? 'the render took too long' : lastError ?? (this.stopped ? 'the service stopped during the render' : 'the render failed');
        Object.assign(job, {status: 'failed', error});
        this.log('job failed', {id: job.id, error, stderr: stderr.slice(-1000)});
      }
      delete job.timedOut;
      if (!job.canceled) {
        await this.save(job).catch((error) => this.log('job save failed', {id: job.id, error: String(error)}));
        await rm(path.join(dir, 'work'), {recursive: true, force: true});
      }
      this.pump();
    }
  }

  // Finished jobs and their videos are deleted after the retention window.
  async sweep(now = Date.now()) {
    for (const job of [...this.jobs.values()]) {
      if (job.finishedAt && !this.running.has(job.id) && now - job.finishedAt > this.retentionMs) {
        this.jobs.delete(job.id);
        await rm(path.join(this.dir, job.id), {recursive: true, force: true});
      }
    }
  }
}

function killGroup(child) {
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}
