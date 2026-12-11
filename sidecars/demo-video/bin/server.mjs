#!/usr/bin/env node
// Starts the render service from environment variables. See README.md.
import {readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createService} from '../src/service/server.mjs';
import {parseTrustedHosts} from '../src/service/netguard.mjs';

const env = process.env;
const token = env.DEMO_VIDEO_TOKEN_FILE ? readFileSync(env.DEMO_VIDEO_TOKEN_FILE, 'utf8').trim() : env.DEMO_VIDEO_TOKEN;
// Never leave the secret where child processes or crash dumps could read it.
delete env.DEMO_VIDEO_TOKEN;

const log = (message, fields = {}) => process.stderr.write(JSON.stringify({time: new Date().toISOString(), message, ...fields}) + '\n');
const number = (name, fallback) => (env[name] ? Number(env[name]) : fallback);

const service = createService({
  token,
  dataDir: path.resolve(env.DEMO_VIDEO_DATA_DIR ?? path.join(os.homedir(), '.cache', 'demo-video', 'service')),
  concurrency: number('DEMO_VIDEO_CONCURRENCY', Math.max(1, Math.floor(os.availableParallelism() / 4))),
  maxQueued: number('DEMO_VIDEO_MAX_QUEUED', 50),
  maxQueuedPerTenant: number('DEMO_VIDEO_MAX_PER_TENANT', 3),
  maxStoredPerTenant: number('DEMO_VIDEO_MAX_STORED_PER_TENANT', 20),
  timeoutMs: number('DEMO_VIDEO_JOB_TIMEOUT_MS', 10 * 60 * 1000),
  retentionMs: number('DEMO_VIDEO_RETENTION_HOURS', 24) * 3600 * 1000,
  trusted: parseTrustedHosts(env.DEMO_VIDEO_TRUSTED_HOSTS),
  log,
});

const address = await service.listen(number('PORT', 8080), env.HOST ?? '127.0.0.1');
log('listening', {address: `${address.address}:${address.port}`});
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    log('stopping', {signal});
    await service.close();
    process.exit(0);
  });
}
