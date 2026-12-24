import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTrial } from './trial.mjs';

const trialToken = 'fixture-trial-token';
const museToken = 'fixture-muse-token';
const model = 'muse-glimmer-1.5-free';
const route = '/v1/chat/completions';
const valid = { model, messages: [{ role: 'user', content: 'hello' }] };
const usage = { prompt_tokens: 8, completion_tokens: 1, total_tokens: 9 };
const completion = {
  id: 'chatcmpl-test', object: 'chat.completion', created: 1, model: 'muse-glimmer-1.5',
  choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }], usage,
};

async function fixture(t) {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'muse-trial-'));
  const budget = join(stateDirectory, 'trial-budget.json');
  const servers = new Set();
  const calls = [];
  t.after(async () => {
    for (const server of servers) server.closeAllConnections();
    await Promise.all([...servers].map(server => new Promise(resolve => server.close(resolve))));
    await rm(stateDirectory, { recursive: true, force: true });
  });
  async function start({ upstream = () => Response.json(completion), ...options } = {}) {
    const server = createTrial({ trialToken, museToken, stateDirectory, ...options, transport: (url, init) => {
      calls.push({ url, ...init });
      return upstream(init);
    } });
    servers.add(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    return {
      post: (body = valid, headers = {}) => fetch(base + route, { method: 'POST',
        headers: { authorization: `Bearer ${trialToken}`, 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body) }),
      base,
      stop: async () => {
        await new Promise(resolve => server.close(resolve));
        servers.delete(server);
      },
    };
  }
  return { start, calls, budget };
}

async function refused(response, status, code) {
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), { error: { code } });
}

test('requires separate, nonempty bearer credentials', () => {
  for (const options of [{}, { trialToken }, { museToken }, { trialToken, museToken: trialToken },
    { trialToken: ' whitespace', museToken }]) {
    assert.throws(() => createTrial(options), { message: 'invalid_trial_credentials' });
  }
});

test('rebuilds the fixed Muse request, then restores the free alias and preserves usage', async t => {
  const { start, calls, budget } = await fixture(t);
  const { post } = await start({ upstream: async () => {
    assert.equal(JSON.parse(await readFile(budget, 'utf8')).attempts, 1);
    return Response.json(completion);
  } });
  const response = await post();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ...completion, model });
  assert.equal(calls.length, 1);
  const [{ url, method, redirect, headers, body }] = calls;
  assert.equal(url, 'http://muse-ingress:8080/v1/chat/completions');
  assert.equal(method, 'POST');
  assert.equal(redirect, 'error');
  assert.deepEqual(headers, { authorization: `Bearer ${museToken}`, 'content-type': 'application/json' });
  assert.deepEqual(JSON.parse(body), { ...valid, model: completion.model, max_tokens: 128, stream: false });
});

test('rejects invalid, tool and oversized input before reserving quota', async t => {
  const { start, calls, budget } = await fixture(t);
  const { post, base } = await start();
  for (const body of [null, { ...valid, model: completion.model },
    { ...valid, tools: [] }, { ...valid, store: true }, { ...valid, stream_options: {} },
    ...[null, 0, 1.5, '128'].map(max_tokens => ({ ...valid, max_tokens })),
    ...['', 'á'.repeat(501), '\ud800', [], null].map(content => ({ ...valid, messages: [{ role: 'user', content }] })),
    { ...valid, messages: [{ role: 'system', content: 'hello' }] },
    { ...valid, messages: [{ ...valid.messages[0], name: 'extra' }] }]) {
    await refused(await post(body), 400, 'invalid_request');
  }
  await refused(await post(valid, { 'content-encoding': 'gzip' }), 415, 'unsupported_media_type');
  await refused(await post({ ...valid, pad: ' '.repeat(8192) }), 413, 'body_too_large');
  const chunked = await new Promise((resolve, reject) => {
    const req = request(base + route, { method: 'POST', headers: {
      authorization: `Bearer ${trialToken}`, 'content-type': 'application/json', 'transfer-encoding': 'chunked',
    } }, async res => {
      res.resume();
      await once(res, 'end');
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.write(' '.repeat(8192));
    req.end(' ');
  });
  assert.equal(chunked, 413);
  for (const body of ['{', Buffer.from([0xc0, 0xaf])]) {
    await refused(await fetch(base + route, { method: 'POST', body, headers: {
      authorization: `Bearer ${trialToken}`, 'content-type': 'application/json',
    } }), 400, 'invalid_request');
  }
  assert.equal(calls.length, 0);
  await assert.rejects(readFile(budget), { code: 'ENOENT' });
  for (const max_tokens of [1, 256]) {
    const response = await post({ model, max_tokens, stream: false,
      messages: [{ role: 'user', content: 'á'.repeat(500) }] });
    assert.equal(response.status, 200);
    await response.json();
    assert.equal(JSON.parse(calls.at(-1).body).max_tokens, max_tokens);
  }
});

test('accepts system and assistant/user history, normalizes text parts and clamps max_completion_tokens', async t => {
  const { start, calls } = await fixture(t);
  const { post } = await start();
  const response = await post({
    model, temperature: 1.5, n: 1, max_completion_tokens: 300,
    messages: [
      { role: 'system', content: 'be brief' },
      { role: 'user', content: [{ type: 'text', text: 'hello ' }, { type: 'text', text: 'world' }] },
      { role: 'assistant', content: 'greetings' },
      { role: 'user', content: 'again' },
    ],
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ...completion, model });
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].body), {
    model: completion.model,
    messages: [
      { role: 'system', content: 'be brief' },
      { role: 'user', content: 'hello world' },
      { role: 'assistant', content: 'greetings' },
      { role: 'user', content: 'again' },
    ],
    max_tokens: 256, temperature: 1.5, stream: false,
  });
  for (const temperature of [0, 2]) {
    const bounded = await post({ ...valid, temperature });
    assert.equal(bounded.status, 200);
    await bounded.json();
    assert.equal(JSON.parse(calls.at(-1).body).temperature, temperature);
  }
  const clamped = await post({ ...valid, max_tokens: 257 });
  assert.equal(clamped.status, 200);
  await clamped.json();
  assert.equal(JSON.parse(calls.at(-1).body).max_tokens, 256);
});

test('streams a validated response as buffered SSE with the free alias', async t => {
  const { start, calls } = await fixture(t);
  const { post } = await start();
  const response = await post({ ...valid, stream: true, stream_options: { include_usage: true } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  const frames = (await response.text()).split('\n\n').filter(Boolean)
    .map(frame => frame.slice('data: '.length));
  assert.deepEqual(frames, [
    JSON.stringify({ id: completion.id, created: completion.created, model,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'hello' }, finish_reason: null }] }),
    JSON.stringify({ id: completion.id, created: completion.created, model,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
    JSON.stringify({ id: completion.id, created: completion.created, model,
      object: 'chat.completion.chunk', choices: [], usage }),
    '[DONE]',
  ]);
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].body).stream, false);

  const plain = await post({ ...valid, stream: true });
  assert.equal(plain.status, 200);
  const plainFrames = (await plain.text()).split('\n\n').filter(Boolean);
  assert.equal(plainFrames.length, 3);
  assert.equal(plainFrames.at(-1), 'data: [DONE]');
  assert.ok(!plainFrames.some(frame => frame.includes('prompt_tokens')));
});

test('rejects invalid history, sampling and stream options before reserving quota', async t => {
  const { start, calls, budget } = await fixture(t);
  const { post } = await start();
  const user = content => ({ role: 'user', content });
  const assistant = content => ({ role: 'assistant', content });
  const system = content => ({ role: 'system', content });
  const nine = Array.from({ length: 9 }, () => user('hi'));
  for (const body of [
    { ...valid, stream: false, stream_options: { include_usage: true } },
    { ...valid, stream: true, stream_options: {} },
    { ...valid, stream: true, stream_options: { include_usage: 'yes' } },
    { ...valid, stream: true, stream_options: { include_usage: true, extra: 1 } },
    { ...valid, stream: 'true' },
    ...[0, 2, '1', null].map(n => ({ ...valid, n })),
    ...[-0.1, 2.1, '1', null].map(temperature => ({ ...valid, temperature })),
    { ...valid, max_tokens: 10, max_completion_tokens: 10 },
    ...[null, 0, 1.5, '128', 2 ** 53].map(max_completion_tokens => ({ ...valid, max_completion_tokens })),
    { ...valid, messages: nine },
    { ...valid, messages: [] },
    { ...valid, messages: [user('hi'), assistant('ok')] },
    { ...valid, messages: [user('hi'), system('late'), user('again')] },
    { ...valid, messages: [system('one'), system('two'), user('hi')] },
    { ...valid, messages: [{ role: 'tool', content: 'hi' }] },
    { ...valid, messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,x' } }] }] },
    { ...valid, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi', extra: 1 }] }] },
    { ...valid, messages: [{ role: 'user', content: [{ type: 'text', text: '' }] }] },
    { ...valid, messages: [{ role: 'user', content: [{ type: 'text', text: '\ud800' }] }] },
    { ...valid, messages: [{ ...user('hi'), tool_calls: [] }] },
    { ...valid, messages: [system('á'.repeat(300)), user('á'.repeat(251))] },
  ]) {
    await refused(await post(body), 400, 'invalid_request');
  }
  assert.equal(calls.length, 0);
  await assert.rejects(readFile(budget), { code: 'ENOENT' });
});

test('requires trial authentication and always refuses separate health routes', async t => {
  const { start, calls } = await fixture(t);
  const { post, base } = await start();
  await refused(await post(valid, { authorization: `Bearer ${museToken}` }), 401, 'unauthorized');
  await refused(await fetch(base + '/health'), 401, 'unauthorized');
  const headers = { authorization: `Bearer ${trialToken}` };
  await refused(await fetch(base + '/health', { headers }), 404, 'not_found');
  await refused(await fetch(base + route + '?health=1', { method: 'POST', headers }), 404, 'not_found');
  assert.equal(calls.length, 0);
});

test('admits only one request at a time without charging the busy request', async t => {
  const { start, calls, budget } = await fixture(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { post } = await start({ upstream: () => {
    entered.resolve();
    return release.promise;
  } });
  const first = post();
  await entered.promise;
  try {
    await refused(await post(), 429, 'trial_busy');
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(await readFile(budget, 'utf8')).attempts, 1);
  } finally {
    release.resolve(Response.json(completion));
    const response = await first;
    assert.equal(response.status, 200);
    await response.json();
  }
});

test('counts failed attempts, retains the cap across restart and resets at UTC midnight', async t => {
  const { start, calls, budget } = await fixture(t);
  let date = new Date('2026-12-22T23:59:59Z');
  const now = () => date;
  const day = '2026-12-22';
  await writeFile(budget, JSON.stringify({ day, attempts: 49 }));
  const first = await start({ now, upstream: () => new Response('private error', { status: 302,
    headers: { location: 'http://example.invalid' } }) });
  await refused(await first.post(), 502, 'upstream_unavailable');
  assert.deepEqual(JSON.parse(await readFile(budget, 'utf8')), { day, attempts: 50 });
  await first.stop();
  const second = await start({ now });
  await refused(await second.post(), 429, 'daily_quota_exhausted');
  assert.equal(calls.length, 1);
  date = new Date('2026-12-23T00:00:00Z');
  const response = await second.post();
  assert.equal(response.status, 200);
  await response.json();
  assert.deepEqual(JSON.parse(await readFile(budget, 'utf8')), { day: '2026-12-23', attempts: 1 });
});

test('fails closed on corrupt or future quota state and leaves it intact', async t => {
  const { start, calls, budget } = await fixture(t);
  const { post } = await start({ now: () => new Date('2026-12-22T00:00:00Z') });
  for (const contents of ['', '{', '{"day":"2026-02-30","attempts":2}',
    '{"day":"2026-12-23","attempts":2}', '{"day":"2026-12-22","attempts":51}',
    '{"day":"2026-12-22","attempts":49}' + ' '.repeat(128)]) {
    await writeFile(budget, contents);
    await refused(await post(), 503, 'quota_unavailable');
    assert.equal(await readFile(budget, 'utf8'), contents);
  }
  assert.equal(calls.length, 0);
});

test('times out, sanitizes bridge errors and releases the slot for the next attempt', async t => {
  const { start, calls, budget } = await fixture(t);
  const { post } = await start({ upstreamTimeoutMs: 25, upstream: ({ signal }) => {
    if (calls.length === 1) return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('private upstream details')), { once: true });
    });
    if (calls.length === 2) return new Response('private upstream details', { status: 503 });
    return Response.json({ ...completion, usage: { ...usage, completion_tokens: 257 } });
  } });
  await refused(await post(), 504, 'upstream_timeout');
  await refused(await post(), 503, 'upstream_unavailable');
  await refused(await post(), 502, 'upstream_unavailable');
  assert.equal(JSON.parse(await readFile(budget, 'utf8')).attempts, 3);
});
