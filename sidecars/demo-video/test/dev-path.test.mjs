// The CLI-only dev path (Mycellios Dev stack and sign-in) and the proof that the
// render service cannot reach it.
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {main, parseArgs} from '../cli/main.mjs';
import {developmentId, devStack, signInWith} from '../cli/dev-stack.mjs';
import {captureScreenplay} from '../src/engine/capture.mjs';
import {parseScreenplay} from '../src/engine/schema.mjs';
import {createService} from '../src/service/server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'test-token-0123456789abcdef0123456789abcdef';

async function fakeStack({web = 'http://127.0.0.1:4310', email = 'demo@mycellios.invalid', stack = true} = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dvdev-'));
  const checkout = path.join(dir, 'checkout');
  await mkdir(path.join(checkout, 'src', 'agent'), {recursive: true});
  const home = path.join(dir, 'home');
  const profile = path.join(home, await developmentId(path.join(checkout, 'src', 'agent')));
  await mkdir(profile, {recursive: true});
  if (stack) {
    await writeFile(path.join(profile, 'stack.json'), JSON.stringify({web, api: 4311}));
    await writeFile(path.join(profile, 'account.json'), JSON.stringify({email, password: 'pw-123', extra: 'ignored'}));
  }
  return {dir, checkout, home};
}

test('the dev stack is read from the checkout profile, loopback and throwaway account only', async () => {
  const ok = await fakeStack();
  const bad = [await fakeStack({web: 'http://example.com:4310'}), await fakeStack({email: 'real@example.com'}), await fakeStack({stack: false})];
  try {
    assert.deepEqual(await devStack({root: ok.checkout, home: ok.home}), {base: 'http://127.0.0.1:4310', account: {email: 'demo@mycellios.invalid', password: 'pw-123'}});
    await assert.rejects(devStack({root: bad[0].checkout, home: bad[0].home}), /must listen on loopback/);
    await assert.rejects(devStack({root: bad[1].checkout, home: bad[1].home}), /Unexpected Mycellios Dev account/);
    await assert.rejects(devStack({root: bad[2].checkout, home: bad[2].home}), /not running for this checkout/);
    // A profile of another checkout is never picked up.
    const other = await mkdtemp(path.join(os.tmpdir(), 'dvdev-'));
    await mkdir(path.join(other, 'src', 'agent'), {recursive: true});
    await assert.rejects(devStack({root: other, home: ok.home}), /not running for this checkout/);
    await rm(other, {recursive: true, force: true});
  } finally {
    for (const s of [ok, ...bad]) await rm(s.dir, {recursive: true, force: true});
  }
});

test('sign-in posts the account to the app origin and fails on a refusal', async () => {
  const calls = [];
  const context = (status) => ({request: {post: async (url, options) => (calls.push({url, options}), {ok: () => status < 300, status: () => status})}});
  await signInWith({email: 'a@mycellios.invalid', password: 'p'})(context(200), 'http://127.0.0.1:1234');
  assert.deepEqual(calls, [{url: 'http://127.0.0.1:1234/api/auth/sign-in/email', options: {headers: {origin: 'http://127.0.0.1:1234'}, data: {email: 'a@mycellios.invalid', password: 'p'}, maxRedirects: 0}}]);
  await assert.rejects(signInWith({})(context(401), 'http://127.0.0.1:1234'), /sign-in failed \(401\)/);
});

test('a real capture signs in through prepareContext before the first page loads', {timeout: 120000}, async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({method: req.method, url: req.url, cookie: req.headers.cookie ?? '', body});
      if (req.url === '/api/auth/sign-in/email') {
        res.writeHead(200, {'set-cookie': 'session=ok; Path=/'}).end('{}');
      } else {
        res.writeHead(200, {'content-type': 'text/html'}).end(`<!doctype html><body><h1>${(req.headers.cookie ?? '').includes('session=ok') ? 'Signed in' : 'Sign in form'}</h1>`);
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const outDir = await mkdtemp(path.join(os.tmpdir(), 'dvdev-out-'));
  try {
    const screenplay = parseScreenplay({title: 'Dev', viewport: {width: 640, height: 400}, deviceScaleFactor: 1, fps: 12, introMs: 300, outroMs: 300, scenes: [{url: '/', durationMs: 600}]});
    await captureScreenplay(screenplay, {outDir, base: origin, prepareContext: signInWith({email: 'a@mycellios.invalid', password: 'p'})});
    assert.equal(seen[0].url, '/api/auth/sign-in/email');
    assert.deepEqual(JSON.parse(seen[0].body), {email: 'a@mycellios.invalid', password: 'p'});
    const page = seen.find((r) => r.url === '/');
    assert.match(page.cookie, /session=ok/);
  } finally {
    server.close();
    await rm(outDir, {recursive: true, force: true});
  }
});

test('--dev is a CLI option: it supplies the base and sign-in, and a plain run does neither', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dvdev-cli-'));
  const file = path.join(dir, 'sp.json');
  await writeFile(file, JSON.stringify({title: 'T', base: '/', scenes: [{url: 'app'}]}));
  const quiet = process.stdout.write;
  const run = async (argv, deps) => {
    const calls = [];
    process.stdout.write = () => true;
    try {
      await main([file, '--capture-only', '--out', dir, ...argv], {}, {
        devStack: async () => (calls.push('devStack'), {base: 'http://127.0.0.1:9', account: {email: 'x@mycellios.invalid', password: 'p'}}),
        captureScreenplay: async (_, options) => (calls.push(options), {frameCount: 0}),
        ...deps,
      });
    } finally {
      process.stdout.write = quiet;
    }
    return calls;
  };
  try {
    const [dev, options] = await run(['--dev']);
    assert.equal(dev, 'devStack');
    assert.equal(options.base, 'http://127.0.0.1:9');
    assert.equal(typeof options.prepareContext, 'function');
    const [plain] = await run(['--base', 'http://example.test/']);
    assert.equal(plain.base, 'http://example.test/');
    assert.equal(plain.prepareContext, undefined);
    assert.equal(parseArgs(['a.json', '--dev']).dev, true);
    assert.equal(parseArgs(['a.json']).dev, undefined);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('the render service cannot reach the dev path', async () => {
  const sources = async (dir) => (await readdir(dir, {recursive: true})).filter((f) => f.endsWith('.mjs')).map((f) => path.join(dir, f));
  // Nothing under src/ except the engine's generic hook mentions the dev module, sign-in or the hook.
  for (const file of await sources(path.join(root, 'src'))) {
    const text = await readFile(file, 'utf8');
    assert.doesNotMatch(text, /dev-stack|signInWith|devStack|cli\/main/, file);
    if (!file.endsWith(path.join('engine', 'capture.mjs'))) assert.doesNotMatch(text, /prepareContext/, file);
  }
  // The job runner passes exactly these capture options and no hook.
  const runJob = await readFile(path.join(root, 'src', 'service', 'run-job.mjs'), 'utf8');
  assert.match(runJob, /captureScreenplay\(screenplay, \{outDir: workDir, base: spec\.url, proxy: proxy\.url, voice: spec\.voice, maxDurationMs: spec\.maxDurationMs\}\)/);
  // The image copies bin and src only, and the CLI folder is kept out of the build context.
  const docker = await readFile(path.join(root, 'Dockerfile'), 'utf8');
  assert.deepEqual([...docker.matchAll(/^COPY (\S+) /gm)].map((m) => m[1]).filter((n) => !n.startsWith('package')), ['bin', 'src']);
  assert.match(await readFile(path.join(root, '.dockerignore'), 'utf8'), /^cli$/m);
});

test('dev and sign-in fields in a job request are dropped, never stored or run', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dvdev-svc-'));
  const resolver = async () => [{address: '93.184.216.34', family: 4}];
  const service = createService({token: TOKEN, dataDir, concurrency: 0, maxQueuedPerTenant: 2, resolver});
  const {port} = await service.listen(0, '127.0.0.1');
  try {
    const screenplay = {title: 'Fixture', viewport: {width: 640, height: 400}, deviceScaleFactor: 1, fps: 12, scenes: [{url: '/', caption: 'Hi'}], account: {email: 'x@mycellios.invalid', password: 'p'}, dev: true, prepareContext: 'x'};
    const res = await fetch(`http://127.0.0.1:${port}/v1/jobs`, {
      method: 'POST',
      headers: {authorization: `Bearer ${TOKEN}`, 'x-tenant-id': 'tenant-a', 'content-type': 'application/json'},
      body: JSON.stringify({url: 'https://public.example/', screenplay, dev: true, account: {email: 'x@mycellios.invalid', password: 'p'}, prepareContext: 'x', signIn: true}),
    });
    assert.equal(res.status, 202);
    const files = (await readdir(dataDir, {recursive: true})).filter((f) => f.endsWith('request.json'));
    assert.equal(files.length, 1);
    const stored = JSON.parse(await readFile(path.join(dataDir, files[0]), 'utf8'));
    assert.deepEqual(Object.keys(stored).sort(), ['formats', 'quality', 'screenplay', 'url'].sort());
    const text = JSON.stringify(stored);
    assert.doesNotMatch(text, /mycellios\.invalid|prepareContext|"dev"|signIn|"account"/);
  } finally {
    await service.close();
    await rm(dataDir, {recursive: true, force: true});
  }
});
