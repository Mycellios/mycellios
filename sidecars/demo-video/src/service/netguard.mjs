// Decides which network addresses a recording may reach. A render worker runs
// next to private infrastructure, so every hostname is resolved here and only
// public unicast addresses pass, unless the operator trusts that host and port.
import {lookup} from 'node:dns/promises';
import net from 'node:net';

const blockedV4 = new net.BlockList();
for (const [prefix, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blockedV4.addSubnet(prefix, bits, 'ipv4');

// IPv6 is an allowlist: only global unicast (2000::/3), minus the special
// ranges inside it (Teredo/benchmarking/ORCHID, documentation, 6to4).
const globalV6 = new net.BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const specialV6 = new net.BlockList();
for (const [prefix, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) specialV6.addSubnet(prefix, bits, 'ipv6');

function expandIPv6(address) {
  let text = address;
  const dotted = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const p = dotted[1].split('.').map(Number);
    text = text.slice(0, -dotted[1].length) + ((p[0] << 8) | p[1]).toString(16) + ':' + ((p[2] << 8) | p[3]).toString(16);
  }
  const [head, tail] = text.split('::');
  const part = (s) => (s ? s.split(':').map((w) => parseInt(w, 16)) : []);
  const a = part(head);
  const b = tail === undefined ? [] : part(tail);
  const fill = tail === undefined ? [] : new Array(8 - a.length - b.length).fill(0);
  const words = [...a, ...fill, ...b];
  return words.length === 8 && words.every((w) => Number.isInteger(w) && w >= 0 && w <= 0xffff) ? words : null;
}

export function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return !blockedV4.check(address, 'ipv4');
  if (family !== 6 || address.includes('%')) return false;
  const words = expandIPv6(address);
  if (!words) return false;
  // IPv4-mapped (::ffff:a.b.c.d) is judged by its IPv4 address.
  if (words.slice(0, 5).every((w) => w === 0) && words[5] === 0xffff) {
    return isPublicAddress([words[6] >> 8, words[6] & 255, words[7] >> 8, words[7] & 255].join('.'));
  }
  return globalV6.check(address, 'ipv6') && !specialV6.check(address, 'ipv6');
}

export function normalizeHost(host) {
  return String(host).trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

// Hosts the operator lets resolve to private addresses (a staging app on the
// same network): "host" allows ports 80 and 443, "host:port" adds that port.
// Returns Map<host, Set<port>>.
export function parseTrustedHosts(value) {
  const trusted = new Map();
  for (const raw of String(value ?? '').split(',')) {
    const entry = raw.trim();
    if (!entry) continue;
    const match = /^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(entry);
    if (!match) throw new Error(`invalid trusted host entry: ${entry}`);
    const host = normalizeHost(match[1]);
    const ports = trusted.get(host) ?? new Set();
    if (match[2]) ports.add(Number(match[2]));
    else ports.add(80).add(443);
    trusted.set(host, ports);
  }
  return trusted;
}

export function validPort(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function allowedPort(port, host, trusted = new Map()) {
  if (!validPort(port)) return false;
  const ports = trusted.get(normalizeHost(host));
  return ports ? ports.has(port) : port === 80 || port === 443;
}

export class EgressDenied extends Error {
  constructor(message, detail = message) {
    super(message);
    this.code = 'egress_denied';
    // For operator logs only; `message` is what a tenant may see.
    this.detail = detail;
  }
}

// One answer for "does not exist" and "is private", so a tenant cannot map
// internal DNS names by comparing errors.
const unreachable = (name, detail) => new EgressDenied(`${name} is not reachable from the recorder`, detail);

// Resolves a hostname once and returns every address to try. Connecting to
// these exact addresses (not the name again) closes DNS-rebinding gaps.
export async function resolveAllowed(host, {trusted = new Map(), resolver = lookup} = {}) {
  const name = normalizeHost(host);
  if (!name) throw new EgressDenied('empty host');
  const isTrusted = trusted.has(name);
  if (net.isIP(name)) {
    if (isTrusted || isPublicAddress(name)) return [{address: name, family: net.isIP(name)}];
    throw unreachable(name, `address ${name} is not public`);
  }
  if (name === 'localhost' || name.endsWith('.localhost')) {
    if (isTrusted) return [{address: '127.0.0.1', family: 4}];
    throw unreachable(name, 'localhost');
  }
  let records;
  try {
    records = await resolver(name, {all: true, verbatim: true});
  } catch {
    throw unreachable(name, 'does not resolve');
  }
  if (!records.length) throw unreachable(name, 'does not resolve');
  if (isTrusted) return records;
  // Every record must be public: a mixed answer is a rebinding attempt.
  if (records.some((r) => !isPublicAddress(r.address))) throw unreachable(name, 'resolves to a non-public address');
  return records;
}

// Checks a recording URL before a job is accepted.
export async function checkTargetUrl(value, options = {}) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new EgressDenied('url is not valid');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new EgressDenied('url must be http or https');
  if (url.username || url.password) throw new EgressDenied('url must not contain credentials');
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!allowedPort(port, url.hostname, options.trusted)) throw new EgressDenied(`port ${port} is not allowed`);
  await resolveAllowed(url.hostname, options);
  return url;
}

// The inverse of parseTrustedHosts, to hand the same trust to a job process.
export function formatTrustedHosts(trusted) {
  const entries = [];
  for (const [host, ports] of trusted) {
    const name = net.isIP(host) === 6 ? `[${host}]` : host;
    for (const port of ports) entries.push(`${name}:${port}`);
  }
  return entries.join(',');
}
