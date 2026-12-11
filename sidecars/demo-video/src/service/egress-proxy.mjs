// A per-job forward proxy on loopback. The recording browser sends every
// connection here (HTTP, HTTPS and WebSockets); each one is resolved, checked
// against the network guard and dialed by address, so a page cannot reach
// private networks, the cloud metadata endpoint or the service itself. When a
// screenplay stays on its own site, only that host and port are reachable,
// which also covers redirects and WebSockets. It caps the bytes a job moves.
import http from 'node:http';
import net from 'node:net';
import {allowedPort, EgressDenied, normalizeHost, resolveAllowed, validPort} from './netguard.mjs';

const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

function stripHopByHop(headers) {
  const out = {...headers};
  const listed = String(headers.connection ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  for (const name of [...HOP_BY_HOP, ...listed]) delete out[name];
  return out;
}

export async function startEgressProxy({trusted = new Map(), onlyHost = null, maxBytes = 512 * 1024 * 1024, resolver, onDenied} = {}) {
  let moved = 0;
  const sockets = new Set();
  const exceeded = () => moved > maxBytes;
  const count = (n) => {
    moved += n;
    if (exceeded()) for (const s of sockets) s.destroy();
  };
  const deny = (target, error) => onDenied?.(target, error instanceof EgressDenied ? error.message : 'connection failed', error?.detail ?? String(error?.message ?? error));

  async function dial(host, port) {
    if (exceeded()) throw new EgressDenied('the recording moved too much data');
    if (!allowedPort(port, host, trusted)) throw new EgressDenied(`port ${port} is not allowed`);
    if (onlyHost && `${normalizeHost(host)}:${port}` !== onlyHost) throw new EgressDenied('only the recorded site is reachable');
    const records = await resolveAllowed(host, {trusted, resolver});
    // Try each checked address in turn (an IPv6 record on an IPv4-only host).
    let lastError;
    for (const {address} of records) {
      try {
        return await new Promise((resolve, reject) => {
          const socket = net.connect({host: address, port});
          socket.once('connect', () => {
            socket.removeAllListeners('error');
            socket.removeAllListeners('timeout');
            socket.setTimeout(30000, () => socket.destroy(new Error('upstream timeout')));
            resolve(socket);
          });
          socket.once('error', reject);
          socket.setTimeout(10000, () => socket.destroy(new Error('connect timeout')));
        });
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError ?? new Error('no address');
  }

  function track(socket) {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('data', (chunk) => count(chunk.length));
    socket.on('error', () => {});
  }

  const server = http.createServer(async (req, res) => {
    // Plain HTTP arrives in absolute form: GET http://host/path.
    let url;
    try {
      url = new URL(req.url);
      if (url.protocol !== 'http:') throw new Error('only http in absolute form');
    } catch {
      res.writeHead(400).end();
      return;
    }
    const port = url.port ? Number(url.port) : 80;
    let upstream;
    try {
      upstream = await dial(url.hostname, port);
    } catch (error) {
      deny(`${normalizeHost(url.hostname)}:${port}`, error);
      if (!res.destroyed) res.writeHead(403, {'content-type': 'text/plain'}).end('blocked');
      return;
    }
    if (req.destroyed || res.destroyed) {
      upstream.destroy();
      return;
    }
    track(upstream);
    const headers = stripHopByHop(req.headers);
    headers.host = url.host;
    headers.connection = 'close';
    const forward = http.request({createConnection: () => upstream, method: req.method, path: url.pathname + url.search, headers}, (response) => {
      res.writeHead(response.statusCode ?? 502, stripHopByHop(response.headers));
      response.pipe(res);
    });
    forward.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    res.on('close', () => {
      if (!res.writableFinished) forward.destroy();
      upstream.destroy();
    });
    req.pipe(forward);
  });

  // HTTPS and WebSockets: CONNECT host:port, then a blind tunnel.
  server.on('connect', async (req, client, head) => {
    const match = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(req.url ?? '');
    const port = match ? Number(match[2]) : 0;
    if (!match || !validPort(port)) {
      client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    const host = normalizeHost(match[1]);
    let upstream;
    try {
      upstream = await dial(host, port);
    } catch (error) {
      deny(`${host}:${port}`, error);
      if (!client.destroyed) client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    if (client.destroyed) {
      upstream.destroy();
      return;
    }
    track(upstream);
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head?.length) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
    upstream.on('close', () => client.destroy());
    client.on('close', () => upstream.destroy());
  });

  server.on('connection', (socket) => {
    if (exceeded()) {
      socket.destroy();
      return;
    }
    track(socket);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    bytes: () => moved,
    exceeded,
    close: () => new Promise((resolve) => {
      for (const s of sockets) s.destroy();
      server.close(() => resolve());
    }),
  };
}
