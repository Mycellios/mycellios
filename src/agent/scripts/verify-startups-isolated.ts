import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import EmbeddedPostgres from 'embedded-postgres';
import type { Actor } from '@mycellios/contracts';
import type { AdapterContext } from '@mycellios/adapter-kit';
import { asSystem, computerHomeKey, createDb, delegateWork, reconcileWork, runAsTenant } from '@mycellios/db';
import { LocalAgentHomeStore } from '../packages/adapters/src/home.js';
import { reconcileWorkStops } from '../packages/adapters/src/work-stop-reconciler.js';
import { createTaskControls } from '../apps/api/src/task-controls.js';
import { startups } from './fixtures/startups-synthetic.mjs';

// Run only inside the dedicated, unprivileged --network=none container.
assert.equal(process.env.STARTUPS_EPHEMERAL, '1');
assert.equal(process.env.RAKAZO_PROJECT_LOCAL, '1');
assert.equal(process.platform, 'linux');
assert.notEqual(process.getuid?.(), 0);
assert.ok(Object.values(networkInterfaces()).flat().every(address => !address || address.internal));
assert.equal((await readFile('/proc/net/route', 'utf8')).trim().split('\n').length, 1, 'no IPv4 route out');
for (const key of Object.keys(process.env)) {
  assert.ok(!/TOKEN|SECRET|API_KEY|DATABASE_URL|DATABASE_MIGRATION_URL|PROXY|AWS_|AZURE_|GOOGLE_/i.test(key), `Unexpected configuration: ${key}`);
}
assert.equal(startups.length, 20);
assert.equal(new Set(startups.map(startup => startup.id)).size, 20);
assert.ok(startups.every(startup => startup.fictional && startup.contacts.length === 0));
const output = '/proof';
await mkdir(output, { recursive: true });
await writeFile(path.join(output, 'result.json'), JSON.stringify({ passed: false, stage: 'starting' }));
const directory = await mkdtemp(path.join(tmpdir(), 'mycellios-startups-'));
const socket = createServer();
await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = (socket.address() as { port: number }).port;
await new Promise<void>(resolve => socket.close(() => resolve()));
const password = randomBytes(24).toString('hex');
const cluster = new EmbeddedPostgres({ databaseDir: path.join(directory, 'pg'), port,
  user: 'postgres', password, persistent: true, autoRehydrateSymlinks: false,
  initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
let db: ReturnType<typeof createDb> | undefined;
let started = false;
const checks: string[] = [];
const restarts: Array<{ pid: number; code: number | null; signal: string | null }> = [];
let stage = 'database bootstrap';
let receipt: Record<string, unknown> | undefined;
async function restart(url: string) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/startups-restart-worker.ts'], {
      cwd: process.cwd(), stdio: ['pipe', 'ignore', 'pipe'], env: process.env,
    });
    // Errors are intentionally content-free: PG connection values never enter the receipt.
    child.stderr.resume();
    child.once('error', reject);
    const deadline = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Restart timed out')); }, 30_000);
    child.once('exit', (code, signal) => {
      clearTimeout(deadline);
      restarts.push({ pid: child.pid!, code, signal });
      code === 0 ? resolve() : reject(new Error(`Restart exit ${code}`));
    });
    child.stdin.end(JSON.stringify({ url }));
  });
}
try {
  await cluster.initialise(); await cluster.start(); started = true;
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
  await promisify(execFile)(process.execPath, [path.resolve('node_modules/prisma/build/index.js'), 'db', 'push', '--config', 'packages/db/prisma.config.ts'], {
    env: { ...process.env, DATABASE_URL: url, DATABASE_MIGRATION_URL: url }, maxBuffer: 1024 * 1024,
  });
  db = createDb(url, { encryptContent: false, applicationName: 'synthetic-startups' });
  const system = asSystem(db.prisma, 'synthetic isolated startup fixture');
  // db push omits SQL CHECKs. Reuse the published delegation constraint, rather than claiming full migration qualification.
  const migration = await readFile('packages/db/prisma/migrations/20261104180000_durable_work_delegation/migration.sql', 'utf8');
  const check = migration.match(/ALTER TABLE tasks ADD CONSTRAINT tasks_delegation_state_check CHECK[\s\S]*?;/)?.[0];
  assert.ok(check); await db.pool.query(check);
  stage = 'synthetic ownership and delegation fixtures';
  const id = randomUUID();
  const scope = { spaceId: `space-${id}`, userId: `owner-${id}` };
  await system.user.create({ data: { id: scope.userId, name: 'Synthetic owner', email: `${id}@example.invalid` } });
  await system.organization.create({ data: { id, name: 'Synthetic', slug: id, createdAt: new Date() } });
  await system.space.create({ data: { id: scope.spaceId, name: 'Synthetic startups', organizationId: id } });
  await system.space.create({ data: { id: `foreign-${id}`, name: 'Other synthetic Space', organizationId: id } });
  const bots = [];
  for (const name of ['Coordinator', 'Researcher', 'Replacement']) bots.push(await system.bot.create({
    data: { ...scope, name, color: 'green', agentEngine: 'pi', taskConcurrency: 1, thread: { create: scope } }, include: { thread: true },
  }));
  const actor: Actor = { ...scope, email: `${id}@example.invalid`, isDeploymentOwner: false };
  const parent = await system.task.create({ data: { ...scope, botId: bots[0]!.id, threadId: bots[0]!.thread!.id,
    prompt: 'Classify the 20 fictional startups; never contact anyone', status: 'running' } });
  const original = await system.run.create({ data: { ...scope, botId: parent.botId, threadId: parent.threadId, taskId: parent.id,
    status: 'running', trigger: 'user', leaseOwner: 'synthetic-worker', leaseFence: 1, leaseExpiresAt: new Date(Date.now() + 300_000) } });
  const source = { ...scope, id: original.id, taskId: parent.id, botId: parent.botId, threadId: parent.threadId, leaseOwner: 'synthetic-worker', leaseFence: 1 };
  const children: Array<{ taskId: string; startupId: string }> = [];
  for (const startup of startups) {
    const input = { key: `${id}:${startup.id}`, botId: bots[1]!.id, instruction: `Classify ${startup.id} offline; contacts forbidden`,
      expectedResult: `One structured synthetic classification for ${startup.id}`, resources: ['host'], dependencies: children.length ? [children[children.length - 1]!.taskId] : [] };
    const [first, duplicate] = await Promise.all([delegateWork(system, source, input), delegateWork(system, source, input)]);
    assert.equal(first.taskId, duplicate.taskId);
    children.push({ taskId: first.taskId, startupId: startup.id });
  }
  await assert.rejects(delegateWork(system, { ...source, spaceId: `foreign-${id}` }, {
    key: `${id}:foreign`, botId: bots[1]!.id, instruction: 'Must reject', expectedResult: 'No work', resources: ['host'],
  }));
  assert.equal(await system.task.count({ where: { parentTaskId: parent.id } }), 20);
  await system.run.update({ where: { id: original.id }, data: { status: 'completed', leaseOwner: null, leaseExpiresAt: null } });
  checks.push('20 duplicate submissions produce exactly 20 child Tasks; foreign Space rejected');
  const cancelled: string[] = [];
  const deps = { prisma: db.prisma, sandbox: {}, jobs: { cancel: async (key: string) => { cancelled.push(key); }, enqueue: async () => undefined } };
  const controls = createTaskControls(deps as never);
  const call = <T>(fn: () => Promise<T>) => runAsTenant(scope, fn);
  const homes = new LocalAgentHomeStore(path.join(directory, 'storage'));
  const keys = bots.map(bot => computerHomeKey({ mode: 'isolated', ...scope, botId: bot.id }));
  assert.equal(new Set(keys).size, bots.length);
  const context: AdapterContext = { ...scope, operationId: id, traceId: id, signal: AbortSignal.timeout(300_000) };
  await homes.writeFile(keys[2]!, 'sentinel.txt', 'Replacement private home', context);
  for (let index = 0; index < children.length; index++) {
    await Promise.all([reconcileWork(system), reconcileWork(system)]);
    stage = `child-${index + 1}:recovery`;
    const child = children[index]!;
    let task = await system.task.findUniqueOrThrow({ where: { id: child.taskId } });
    assert.ok(task.delegatedRunId);
    let run = await system.run.findUniqueOrThrow({ where: { id: task.delegatedRunId } });
    assert.equal(await system.run.count({ where: { taskId: task.id } }), 1);
    await restart(url);
    assert.equal(await system.run.count({ where: { taskId: task.id } }), 1);
    assert.equal((await system.task.findUniqueOrThrow({ where: { id: task.id } })).delegatedRunId, run.id);
    if (index === 5) {
      stage = 'task-controls-and-concurrent-handoff';
      await system.run.update({ where: { id: run.id }, data: { status: 'running' } });
      const before = await call(() => controls.get(actor, run.id));
      const foreignActor = { ...actor, spaceId: `foreign-${id}` };
      await assert.rejects(runAsTenant(foreignActor, () => controls.get(foreignActor, run.id)));
      await assert.rejects(call(() => controls.control(actor, { runId: run.id, expectedVersion: before.version, action: 'reassign', botId: bots[2]!.id })));
      await call(() => controls.control(actor, { runId: run.id, expectedVersion: before.version, action: 'pause' }));
      await call(() => reconcileWorkStops(deps as never, { ...scope, taskIds: [task.id] }));
      const paused = await system.task.findUniqueOrThrow({ where: { id: task.id } });
      assert.equal(paused.paused, true); assert.equal(paused.workStopPending, false);
      assert.equal((await system.run.findUniqueOrThrow({ where: { id: run.id } })).status, 'cancelled');
      await assert.rejects(call(() => controls.control(actor, { runId: run.id, expectedVersion: before.version, action: 'resume' })));
      await system.run.update({ where: { id: run.id }, data: { leaseOwner: 'unreleased-fixture', leaseExpiresAt: new Date(Date.now() + 60_000) } });
      await assert.rejects(call(() => controls.control(actor, { runId: run.id, expectedVersion: paused.assignmentVersion, action: 'reassign', botId: bots[2]!.id })));
      await system.run.update({ where: { id: run.id }, data: { leaseOwner: null, leaseExpiresAt: null } });
      const attempts = await Promise.allSettled([0, 1].map(() => call(() => controls.control(actor, {
        runId: run.id, expectedVersion: paused.assignmentVersion, action: 'reassign', botId: bots[2]!.id,
      }))));
      assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
      await restart(url);
      task = await system.task.findUniqueOrThrow({ where: { id: task.id } });
      assert.equal(task.botId, bots[2]!.id); assert.equal(task.assignmentVersion, before.version + 2);
      assert.notEqual(task.threadId, run.threadId);
      assert.equal((await system.run.findUniqueOrThrow({ where: { id: run.id } })).threadId, run.threadId);
      assert.ok(task.delegatedRunId);
      run = await system.run.findUniqueOrThrow({ where: { id: task.delegatedRunId } });
      assert.equal(await system.run.count({ where: { taskId: task.id } }), 2);
      checks.push('Task/Run API: pause, stale assignmentVersion, live lease, concurrent handoff and immutable prior Run history');
    }
    // Synthetic executor: deterministic output only; no LLM or contact adapter.
    const key = keys[task.botId === bots[2]!.id ? 2 : 1]!;
    await homes.writeFile(key, `${child.startupId}.json`, JSON.stringify({ id: child.startupId, classification: 'synthetic', contacts: [] }), context);
    await system.externalEffect.create({ data: { spaceId: scope.spaceId, runId: run.id, kind: 'synthetic_classification',
      idempotencyKey: `${id}:result:${child.startupId}`, status: 'completed', request: { startupId: child.startupId }, result: { contacts: [] } } });
    await system.run.update({ where: { id: run.id }, data: { status: 'completed', completedAt: new Date(), leaseOwner: null, leaseExpiresAt: null } });
  }
  await Promise.all([reconcileWork(system), reconcileWork(system)]);
  await restart(url);
  assert.equal(await system.run.count({ where: { taskId: parent.id, trigger: 'task_return' } }), 1);
  assert.equal(await system.task.count({ where: { parentTaskId: parent.id, delegationState: 'completed' } }), 20);
  assert.equal(await system.task.count({ where: { ...scope } }), 21, 'one root and exactly 20 subtasks after handoff/recovery');
  assert.equal(await system.run.count({ where: { ...scope } }), 23, 'root + 20 child runs + one intentional handoff run + one return');
  for (const child of children) {
    assert.equal(await system.run.count({ where: { taskId: child.taskId } }), child.startupId === startups[5]!.id ? 2 : 1);
  }
  stage = 'terminal-state-and-storage-lifetime';
  const effects = await system.externalEffect.findMany({ where: { spaceId: scope.spaceId } });
  assert.equal(effects.length, 20);
  assert.ok(effects.every(effect => effect.kind === 'synthetic_classification'));
  assert.equal(new Set(effects.map(effect => effect.idempotencyKey)).size, 20);
  assert.equal(await system.run.count({ where: { spaceId: `foreign-${id}` } }), 0);
  for (const child of children) {
    const destination = child.startupId === startups[5]!.id ? keys[2]! : keys[1]!;
    assert.equal(JSON.parse(await homes.readFile(destination, `${child.startupId}.json`, context)).id, child.startupId);
    await assert.rejects(homes.readFile(keys[0]!, `${child.startupId}.json`, context));
  }
  await assert.rejects(homes.readFile(keys[1]!, '../escape.json', context));
  await assert.rejects(homes.readFile(keys[1]!, `${startups[5]!.id}.json`, context));
  await assert.rejects(homes.readFile(keys[2]!, `${startups[0]!.id}.json`, context));
  const reopenedHomes = new LocalAgentHomeStore(path.join(directory, 'storage'));
  assert.equal(await reopenedHomes.readFile(keys[2]!, 'sentinel.txt', context), 'Replacement private home');
  // Explicit fixture teardown after all owned Runs settle; never on pause/handoff.
  const returned = await system.task.findUniqueOrThrow({ where: { id: parent.id } });
  assert.ok(returned.returnRunId);
  await system.run.update({ where: { id: returned.returnRunId }, data: { status: 'completed', leaseOwner: null, leaseExpiresAt: null } });
  await reconcileWork(system);
  await homes.remove(keys[1]!);
  await assert.rejects(homes.readFile(keys[1]!, `${startups[0]!.id}.json`, context));
  assert.equal(await reopenedHomes.readFile(keys[2]!, 'sentinel.txt', context), 'Replacement private home');
  checks.push('fresh-process recovery, one parent return, 20 terminal children and 20 unique synthetic results');
  checks.push('exclusive home keys, persistence across store recreation, no implicit copy on handoff and fixture-only cleanup');
  receipt = { passed: true, checks, startups: 20, contacts: 0, tasks: 21, runs: 23,
    expectedHandoffRuns: 1, parentReturnRuns: 1, restarts,
    realPostgres: true, freshProcesses: true, syntheticExecutor: true, realModels: false, multiHost: false,
    fullMigrationsQualified: false, egress: 'Docker network none; loopback-only interfaces and no IPv4 route',
    notRun: ['real LLM executor/checkpoint', 'real Docker desktops/supervisor', 'physical host restart', 'long-lived worker crash/lease recovery', 'root coordinator leader election', 'UI', 'production', 'release'] };
} catch {
  await writeFile(path.join(output, 'failure.json'), JSON.stringify({ passed: false, stage, reason: 'Integrated assertion failed; inspect isolated process without exporting DB secrets' }));
  process.exitCode = 1;
} finally {
  try {
    if (db) { await db.prisma.$disconnect(); await db.pool.end(); }
    if (started) await cluster.stop();
  } finally { await rm(directory, { recursive: true, force: true }); }
}

if (receipt && !process.exitCode) await writeFile(path.join(output, 'result.json'), JSON.stringify(receipt, null, 2));
