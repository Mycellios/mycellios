import assert from 'node:assert/strict';
import { createDb, asSystem, reconcileWork } from '@mycellios/db';

// Connection to the parent's disposable loopback DB travels on stdin, never argv/logs.
let input = '';
for await (const chunk of process.stdin) input += chunk;
const { url } = JSON.parse(input) as { url: string };
assert.equal(new URL(url).hostname, '127.0.0.1');
assert.equal(process.env.RAKAZO_PROJECT_LOCAL, '1');
const db = createDb(url, { encryptContent: false, applicationName: 'synthetic-restarted-worker' });
try {
  await reconcileWork(asSystem(db.prisma, 'synthetic restarted reconciler'));
  await reconcileWork(asSystem(db.prisma, 'synthetic restarted reconciler'));
} finally {
  await db.prisma.$disconnect();
  await db.pool.end();
}
