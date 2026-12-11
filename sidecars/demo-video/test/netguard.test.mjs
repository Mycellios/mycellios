import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import {startEgressProxy} from '../src/service/egress-proxy.mjs';
import {allowedPort, checkTargetUrl, formatTrustedHosts, isPublicAddress, parseTrustedHosts, resolveAllowed} from '../src/service/netguard.mjs';

test('only public unicast addresses pass', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '151.101.1.69']) assert.equal(isPublicAddress(ip), true, ip);
  for (const ip of [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1',
    '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '::1', '::', 'fd00::1', 'fe80::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:169.254.169.254', '::ffff:7f00:1', '64:ff9b::a9fe:a9fe', '2002:7f00:1::', 'not-an-ip',
    '::ffff:0:127.0.0.1', '::ffff:0:169.254.169.254', '64:ff9b:1::7f00:1', '3fff::1', '5f00::1', '200::1', '2606:4700::1%eth0', '2001:db8::1',
  ]) assert.equal(isPublicAddress(ip), false, ip);
});

test('a name with any private record is refused', async () => {
  const resolver = async () => [{address: '93.184.216.34', family: 4}, {address: '10.0.0.5', family: 4}];
  await assert.rejects(resolveAllowed('rebind.example', {resolver}), /not reachable/);
  // "Private" and "does not exist" read the same to a tenant.
  const missing = await resolveAllowed('nope.example', {resolver: async () => { throw new Error('ENOTFOUND'); }}).catch((e) => e.message);
  const internal = await resolveAllowed('db.internal', {resolver: async () => [{address: '10.0.0.5', family: 4}]}).catch((e) => e.message);
  assert.equal(missing.replace('nope.example', 'X'), internal.replace('db.internal', 'X'));
  const ok = async () => [{address: '2606:4700::1', family: 6}, {address: '93.184.216.34', family: 4}];
  assert.deepEqual((await resolveAllowed('example.com', {resolver: ok})).map((r) => r.address), ['2606:4700::1', '93.184.216.34']);
});

test('trusted hosts may resolve privately; localhost only when trusted', async () => {
  const resolver = async () => [{address: '10.0.0.5', family: 4}];
  const trusted = parseTrustedHosts('Staging.internal., localhost:3000, [::1]:8080');
  assert.equal((await resolveAllowed('staging.internal', {resolver, trusted}))[0].address, '10.0.0.5');
  assert.equal((await resolveAllowed('localhost', {trusted}))[0].address, '127.0.0.1');
  await assert.rejects(resolveAllowed('localhost'), /not reachable/);
  await assert.rejects(resolveAllowed('app.localhost'), /not reachable/);
  // A trusted host opens only its listed ports (80/443 when none is listed).
  assert.equal(allowedPort(443, 'staging.internal', trusted), true);
  assert.equal(allowedPort(5432, 'staging.internal', trusted), false);
  assert.equal(allowedPort(3000, 'localhost', trusted), true);
  assert.equal(allowedPort(80, 'localhost', trusted), false);
  assert.equal(allowedPort(0, 'example.com'), false);
  assert.equal(allowedPort(70000, 'localhost', parseTrustedHosts('localhost:70000')), false);
  assert.deepEqual(parseTrustedHosts(formatTrustedHosts(trusted)), trusted);
});

test('target urls: scheme, credentials and ports', async () => {
  const resolver = async () => [{address: '93.184.216.34', family: 4}];
  await assert.rejects(checkTargetUrl('file:///etc/passwd', {resolver}), /http or https/);
  await assert.rejects(checkTargetUrl('https://user:pw@example.com', {resolver}), /credentials/);
  await assert.rejects(checkTargetUrl('https://example.com:22/', {resolver}), /port 22/);
  await assert.rejects(checkTargetUrl('http://169.254.169.254/latest', {resolver}), /not reachable/);
  await assert.rejects(checkTargetUrl('http://[::ffff:127.0.0.1]/', {resolver}), /not reachable/);
  assert.equal((await checkTargetUrl('https://example.com/app', {resolver})).href, 'https://example.com/app');
});

async function origin() {
  const server = http.createServer((req, res) => res.end('secret'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {server, port: server.address().port};
}

function viaProxy(proxyUrl, target) {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const req = http.request({host: proxy.hostname, port: proxy.port, path: target, headers: {host: new URL(target).host}}, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({status: res.statusCode, body}));
    });
    req.on('error', reject);
    req.end();
  });
}

function connectVia(proxyUrl, target) {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(proxy.port), proxy.hostname, () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    socket.once('data', (chunk) => {
      resolve(chunk.toString().split('\r\n')[0]);
      socket.destroy();
    });
    socket.on('error', reject);
  });
}

test('the proxy refuses loopback and allows trusted hosts', async () => {
  const {server, port} = await origin();
  const denied = [];
  const closed = await startEgressProxy({onDenied: (t) => denied.push(t)});
  try {
    assert.equal((await viaProxy(closed.url, `http://127.0.0.1:${port}/`)).status, 403);
    assert.match(await connectVia(closed.url, `127.0.0.1:${port}`), /403/);
    assert.match(await connectVia(closed.url, `[::1]:${port}`), /403/);
    assert.equal(denied.length, 3);
  } finally {
    await closed.close();
  }
  const open = await startEgressProxy({trusted: parseTrustedHosts(`127.0.0.1:${port}`)});
  try {
    const res = await viaProxy(open.url, `http://127.0.0.1:${port}/`);
    assert.deepEqual([res.status, res.body], [200, 'secret']);
    assert.match(await connectVia(open.url, `127.0.0.1:${port}`), /200/);
    assert.match(await connectVia(open.url, `127.0.0.1:${port + 1}`), /403/);
    assert.match(await connectVia(open.url, `127.0.0.1:0`), /400/);
  } finally {
    await open.close();
  }
  // Same-site mode reaches only the recorded host and port.
  const only = await startEgressProxy({trusted: parseTrustedHosts(`127.0.0.1:${port},localhost:${port}`), onlyHost: `localhost:${port}`});
  try {
    assert.equal((await viaProxy(only.url, `http://127.0.0.1:${port}/`)).status, 403);
    assert.equal((await viaProxy(only.url, `http://localhost:${port}/`)).status, 200);
  } finally {
    await only.close();
  }
  // Past the byte cap, new connections are refused.
  const capped = await startEgressProxy({trusted: parseTrustedHosts(`127.0.0.1:${port}`), maxBytes: 100});
  try {
    await viaProxy(capped.url, `http://127.0.0.1:${port}/`).catch(() => {});
    assert.equal(capped.exceeded(), true);
    const second = await viaProxy(capped.url, `http://127.0.0.1:${port}/`).then((r) => r.status, () => 'reset');
    assert.notEqual(second, 200);
  } finally {
    await capped.close();
    server.close();
  }
});
