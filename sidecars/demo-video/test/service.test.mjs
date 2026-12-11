// API contract tests, queue scheduling tests, and real renders through the
// service. The renders record a fixture app on loopback (trusted only at its
// own port) that tries to reach an untrusted loopback server in every way a
// page can: subresources, fetch, a redirect and a WebSocket.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {JobQueue} from '../src/service/jobs.mjs';
import {parseTrustedHosts} from '../src/service/netguard.mjs';
import {createService} from '../src/service/server.mjs';

const TOKEN = 'test-token-0123456789abcdef0123456789abcdef';

async function startService(extra = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dvs-'));
  const service = createService({token: TOKEN, dataDir, concurrency: 1, maxQueuedPerTenant: 1, ...extra});
  const {port} = await service.listen(0, '127.0.0.1');
  const call = async (method, route, {body, tenant = 'tenant-a', token = TOKEN, raw, key} = {}) => {
    const headers = {};
    if (key) headers['idempotency-key'] = key;
    if (token) headers.authorization = `Bearer ${token}`;
    if (tenant) headers['x-tenant-id'] = tenant;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {method, headers, body: body === undefined ? undefined : JSON.stringify(body)});
    return raw ? res : {status: res.status, json: res.status === 204 ? null : await res.json().catch(() => null)};
  };
  return {service, call, dataDir, async stop() {
    await service.close();
    await rm(dataDir, {recursive: true, force: true});
  }};
}

const screenplay = {
  title: 'Fixture',
  viewport: {width: 640, height: 400},
  deviceScaleFactor: 1,
  fps: 12,
  introMs: 300,
  outroMs: 300,
  scenes: [{url: '/', caption: 'Hello', durationMs: 600}],
};

test('the api checks token, tenant, url and screenplay', async () => {
  const resolver = async (host) => (host === 'public.example' ? [{address: '93.184.216.34', family: 4}] : [{address: '10.0.0.9', family: 4}]);
  const s = await startService({resolver, concurrency: 0});
  const submit = (extra, options) => s.call('POST', '/v1/jobs', {body: {url: 'https://public.example/', screenplay, ...extra}, ...options});
  try {
    assert.equal((await s.call('GET', '/healthz', {token: null, tenant: null})).status, 200);
    // A malformed request target is a client error, not a crash.
    const port = s.service.server.address().port;
    const raw = await new Promise((resolve) => {
      const socket = net.connect(port, '127.0.0.1', () => socket.write('GET //[invalid/ HTTP/1.1\r\nHost: x\r\n\r\n'));
      socket.once('data', (chunk) => {
        resolve(chunk.toString().split('\r\n')[0]);
        socket.destroy();
      });
    });
    assert.match(raw, / 400 /);
    assert.equal((await s.call('POST', '/v1/jobs', {body: {}, token: null})).status, 401);
    assert.equal((await s.call('POST', '/v1/jobs', {body: {}, token: TOKEN.replace(/.$/, 'x')})).status, 401);
    assert.equal((await s.call('POST', '/v1/jobs', {body: {}, tenant: null})).status, 400);
    assert.equal((await s.call('POST', '/v1/jobs', {body: {}, tenant: '../x'})).status, 400);
    const internal = await submit({url: 'https://intranet.example/'});
    assert.deepEqual([internal.status, internal.json.error.code], [422, 'url_not_allowed']);
    assert.equal((await submit({url: 'http://169.254.169.254/'})).status, 422);
    const bad = await submit({screenplay: {...screenplay, scenes: []}});
    assert.deepEqual([bad.status, bad.json.error.code], [422, 'invalid_screenplay']);
    assert.equal((await submit({screenplay: {...screenplay, brand: {accent: 'url(http://x)'}}})).status, 422);
    assert.equal((await submit({screenplay: {...screenplay, viewport: {width: 2560, height: 2560}, deviceScaleFactor: 3}})).status, 422);
    // Scenes never leave the recorded site, not even with allowThirdParty.
    for (const url of ['https://other.example/', 'file:///etc/passwd', 'chrome://version', 'http://[invalid']) {
      const away = await submit({screenplay: {...screenplay, allowThirdParty: true, scenes: [{url}]}});
      assert.equal(away.status, 422, url);
    }
    assert.equal((await submit({formats: ['4x3']})).status, 422);

    const ok = await submit();
    assert.equal(ok.status, 202);
    assert.equal(ok.json.status, 'queued');
    // One job per tenant at a time; another tenant still gets a slot.
    assert.equal((await submit()).status, 429);
    assert.equal((await submit({}, {tenant: 'tenant-b'})).status, 202);
    // Jobs are invisible to other tenants.
    assert.equal((await s.call('GET', `/v1/jobs/${ok.json.id}`, {tenant: 'tenant-b'})).status, 404);
    assert.equal((await s.call('GET', `/v1/jobs/${ok.json.id}`)).json.status, 'queued');
    assert.equal((await s.call('GET', `/v1/jobs/${ok.json.id}/files/%E0%A4%A`)).status, 400);
    assert.equal((await s.call('DELETE', `/v1/jobs/${ok.json.id}`)).status, 204);
    assert.equal((await s.call('GET', `/v1/jobs/${ok.json.id}`)).status, 404);
    // An idempotency key returns the same job; reusing it differently is refused.
    const keyed = await submit({}, {tenant: 'tenant-k', key: 'purchase-0001'});
    assert.equal(keyed.status, 202);
    const again = await submit({}, {tenant: 'tenant-k', key: 'purchase-0001'});
    assert.deepEqual([again.status, again.json.id], [200, keyed.json.id]);
    assert.equal((await submit({formats: ['1x1']}, {tenant: 'tenant-k', key: 'purchase-0001'})).status, 409);
    assert.equal((await submit({}, {tenant: 'tenant-k', key: 'bad key'})).status, 400);
    assert.equal((await submit({quality: 'ultra'})).status, 422);
    assert.equal((await submit({maxBytes: 10})).status, 422);
    // A burst of submits cannot overshoot the per-tenant limit.
    const burst = await Promise.all(Array.from({length: 6}, () => submit({}, {tenant: 'tenant-c'})));
    assert.equal(burst.filter((r) => r.status === 202).length, 1);
  } finally {
    await s.stop();
  }
});

test('a repeated submission finds its job even when the site no longer resolves', async () => {
  let up = true;
  const resolver = async () => {
    if (!up) throw Object.assign(new Error('getaddrinfo EAI_AGAIN'), {code: 'EAI_AGAIN'});
    return [{address: '93.184.216.34', family: 4}];
  };
  const s = await startService({resolver, concurrency: 0});
  const submit = (extra = {}, key = 'purchase-dns-0001') => s.call('POST', '/v1/jobs', {body: {url: 'https://public.example/', screenplay, ...extra}, key});
  try {
    const first = await submit();
    assert.equal(first.status, 202);
    up = false;
    // The same body under the same key is the same job, whatever DNS says now.
    const again = await submit();
    assert.deepEqual([again.status, again.json.id], [200, first.json.id]);
    // A different body is not answered from the key: it is validated (and refused) as usual.
    assert.notEqual((await submit({formats: ['1x1']})).status, 200);
    // A new key still needs the site to resolve.
    assert.equal((await submit({}, 'purchase-dns-0002')).status, 422);
  } finally {
    await s.stop();
  }
});

test('failed jobs do not count toward the stored-jobs cap', async () => {
  const resolver = async () => [{address: '93.184.216.34', family: 4}];
  const s = await startService({resolver, concurrency: 0, maxQueuedPerTenant: 5, maxStoredPerTenant: 2});
  const submit = (key) => s.call('POST', '/v1/jobs', {body: {url: 'https://public.example/', screenplay}, key});
  try {
    const a = await submit('purchase-cap-0001');
    const b = await submit('purchase-cap-0002');
    assert.deepEqual([a.status, b.status], [202, 202]);
    assert.equal((await submit('purchase-cap-0003')).status, 429);
    for (const id of [a.json.id, b.json.id]) Object.assign(s.service.queue.jobs.get(id), {status: 'failed', finishedAt: Date.now()});
    assert.equal((await submit('purchase-cap-0003')).status, 202);
  } finally {
    await s.stop();
  }
});

test('maxDurationMs is validated and a recording over it fails before it renders', {timeout: 180000}, async () => {
  const resolver = async () => [{address: '93.184.216.34', family: 4}];
  const api = await startService({resolver, concurrency: 0});
  try {
    for (const maxDurationMs of [999, 180001, 1.5, '5000']) {
      const res = await api.call('POST', '/v1/jobs', {body: {url: 'https://public.example/', screenplay, maxDurationMs}});
      assert.deepEqual([res.status, res.json.error.code], [422, 'invalid_max_duration'], String(maxDurationMs));
    }
    assert.equal((await api.call('POST', '/v1/jobs', {body: {url: 'https://public.example/', screenplay, maxDurationMs: 180000}})).status, 202);
  } finally {
    await api.stop();
  }
  const app = await fixture();
  const s = await startService({trusted: app.trusted});
  try {
    // 300 + 300 + 600 ms of video cannot fit a 1000 ms bound.
    const submitted = await s.call('POST', '/v1/jobs', {body: {url: app.url, screenplay, formats: ['1x1'], voice: false, maxDurationMs: 1000}});
    assert.equal(submitted.status, 202, JSON.stringify(submitted.json));
    const job = await waitFor(s, submitted.json.id);
    assert.equal(job.status, 'failed');
    assert.equal(job.error, 'the recording ran longer than quoted');
    assert.deepEqual(job.files, []);
  } finally {
    await s.stop();
    app.close();
  }
});

test('the pool honours concurrency and runs one job per tenant', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dvs-q-'));
  class Probe extends JobQueue {
    async run(job) {
      this.peak = Math.max(this.peak ?? 0, [...this.running.keys()].length);
      const tenants = [...this.running.keys()].map((id) => this.jobs.get(id).tenant);
      if (new Set(tenants).size !== tenants.length) this.overlap = true;
      await new Promise((r) => setTimeout(r, 20));
      job.status = 'succeeded';
      job.finishedAt = Date.now();
      this.running.delete(job.id);
      this.pump();
    }
  }
  const q = new Probe({dataDir, concurrency: 2, maxQueuedPerTenant: 5});
  await q.start();
  try {
    await Promise.all(['a', 'a', 'a', 'b', 'b', 'c'].map((t) => q.submit(t, {})));
    assert.equal(q.jobs.size, 6);
    while ([...q.jobs.values()].some((j) => j.status !== 'succeeded')) await new Promise((r) => setTimeout(r, 10));
    assert.equal(q.peak, 2);
    assert.equal(q.overlap, undefined);
  } finally {
    await q.stop();
    await rm(dataDir, {recursive: true, force: true});
  }
});

async function fixture() {
  let leaked = 0;
  const secret = http.createServer((req, res) => {
    leaked++;
    res.end('secret');
  });
  secret.on('upgrade', (req, socket) => {
    leaked++;
    socket.destroy();
  });
  await new Promise((r) => secret.listen(0, '127.0.0.1', r));
  const away = `127.0.0.1:${secret.address().port}`;
  const app = http.createServer((req, res) => {
    if (req.url === '/redir') {
      res.writeHead(302, {location: `http://${away}/redirected.png`}).end();
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><body style="font:32px sans-serif;background:#eee"><h1>Fixture app</h1>
      <img src="http://${away}/pixel.png"><img src="/redir">
      <script>
        fetch('http://${away}/steal').catch(() => {});
        try { new WebSocket('ws://${away}/ws'); } catch {}
      </script></body>`);
  });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  return {
    url: `http://localhost:${app.address().port}/`,
    trusted: parseTrustedHosts(`localhost:${app.address().port}`),
    leaked: () => leaked,
    close() {
      app.close();
      secret.close();
    },
  };
}

async function waitFor(s, id) {
  for (let i = 0; i < 280; i++) {
    const job = (await s.call('GET', `/v1/jobs/${id}`)).json;
    if (job.status === 'succeeded' || job.status === 'failed') return job;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('timed out');
}

for (const allowThirdParty of [true, false]) {
  test(`a render runs end to end and nothing else is reached (allowThirdParty: ${allowThirdParty})`, {timeout: 300000}, async () => {
    const app = await fixture();
    const s = await startService({trusted: app.trusted});
    try {
      // The same-site run also checks the chat-sized output (web quality, size cap).
      const sizing = allowThirdParty ? {} : {quality: 'web', maxBytes: 1024 * 1024};
      const submitted = await s.call('POST', '/v1/jobs', {body: {url: app.url, screenplay: {...screenplay, allowThirdParty}, formats: ['1x1'], voice: false, ...sizing}});
      assert.equal(submitted.status, 202, JSON.stringify(submitted.json));
      const job = await waitFor(s, submitted.json.id);
      assert.equal(job.status, 'succeeded', job.error ?? '');
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(app.leaked(), 0);
      assert.ok(job.blocked.some((b) => b.target.startsWith('127.0.0.1:')), JSON.stringify(job.blocked));
      const video = job.files.find((f) => f.name === 'video-1x1.mp4');
      assert.ok(video);
      const res = await s.call('GET', video.url, {raw: true});
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'video/mp4');
      const file = path.join(s.dataDir, 'download.mp4');
      const bytes = Buffer.from(await res.arrayBuffer());
      if (sizing.maxBytes) assert.ok(bytes.length <= sizing.maxBytes, `${bytes.length} bytes`);
      // The job view reports each output's exact byte size, so a client can verify before paying.
      assert.equal(video.bytes, bytes.length);
      assert.ok(job.files.every((f) => Number.isInteger(f.bytes) && f.bytes > 0), JSON.stringify(job.files));
      await writeFile(file, bytes);
      const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height', '-of', 'json', file]).toString());
      assert.ok(probe.streams.some((st) => st.codec_type === 'video' && st.width === 1080 && st.height === 1080));
      assert.equal((await s.call('GET', `/v1/jobs/${job.id}/files/..%2Frequest.json`)).status, 404);
      assert.equal((await s.call('GET', video.url, {tenant: 'tenant-b'})).status, 404);
      // Intermediate stills are gone; only outputs remain.
      await assert.rejects(readFile(path.join(s.dataDir, 'jobs', job.id, 'work', 'stage-data.json')));
    } finally {
      await s.stop();
      app.close();
    }
  });
}

test('a site the recorder cannot reach fails with a clear message', {timeout: 180000}, async () => {
  // Trusted for submission, but nothing listens there at render time: plain
  // HTTP on its default port, and HTTPS through a tunnel.
  const free = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const {port} = probe.address();
      probe.close(() => resolve(port));
    });
  });
  const s = await startService({trusted: parseTrustedHosts(`localhost, localhost:${free}`), maxQueuedPerTenant: 2});
  try {
    for (const url of ['http://localhost/', `https://localhost:${free}/`]) {
      const submitted = await s.call('POST', '/v1/jobs', {body: {url, screenplay, voice: false}});
      assert.equal(submitted.status, 202);
      const job = await waitFor(s, submitted.json.id);
      assert.equal(job.status, 'failed', url);
      assert.equal(job.error, 'the site could not be reached from the recorder', url);
    }
  } finally {
    await s.stop();
  }
});
