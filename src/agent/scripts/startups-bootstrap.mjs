import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
// Rehydrate bundled PG binaries before the read-only, offline step.
const directory = await mkdtemp(path.join(tmpdir(), 'synthetic-pg-bootstrap-'));
const cluster = new EmbeddedPostgres({ databaseDir: directory, user: 'postgres', password: 'bootstrap-fixture-only',
  persistent: true, autoRehydrateSymlinks: true, onLog: () => {}, onError: () => {} });
try { await cluster.initialise(); } finally { await rm(directory, { recursive: true, force: true }); }
