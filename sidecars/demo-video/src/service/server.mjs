// HTTP API for the render service. Its only client is a trusted backend (the
// Mycellios server), which authenticates with a shared service token and names
// the account a job belongs to. End users never call this service directly.
//
//   POST   /v1/jobs                 {url, screenplay, formats?, voice?} -> 202 job
//   GET    /v1/jobs/:id             status, phase, error and output files
//   GET    /v1/jobs/:id/files/:name download one output
//   DELETE /v1/jobs/:id             cancel or delete
//   GET    /healthz                 liveness, no auth
import {createHash, timingSafeEqual} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';
import http from 'node:http';
import {ZodError} from 'zod';
import {MAX_VIDEO_MS, resolveSceneUrl} from '../engine/capture.mjs';
import {UserError} from '../engine/lib.mjs';
import {FORMATS} from '../engine/render.mjs';
import {parseScreenplay} from '../engine/schema.mjs';
import {JobQueue, KeyConflict, QueueFull} from './jobs.mjs';
import {checkTargetUrl, EgressDenied} from './netguard.mjs';

const MAX_BODY = 256 * 1024;
const TENANT = /^[A-Za-z0-9_-]{1,64}$/;

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    Object.assign(this, {status, code});
  }
}

const digest = (value) => createHash('sha256').update(value).digest();

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff'});
  res.end(text);
}

async function readJson(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'unsupported_media_type', 'send application/json');
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > MAX_BODY) throw new HttpError(413, 'too_large', 'request body is too large');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'too_large', 'request body is too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json', 'body is not valid JSON');
  }
}

function view(job, result) {
  return {
    id: job.id,
    status: job.status,
    phase: job.phase,
    error: job.error,
    createdAt: new Date(job.createdAt).toISOString(),
    finishedAt: job.finishedAt ? new Date(job.finishedAt).toISOString() : null,
    // Each file carries its byte size (written by the job process).
    files: result?.files?.map((f) => ({...f, bytes: Number.isInteger(f.bytes) ? f.bytes : undefined, url: `/v1/jobs/${job.id}/files/${encodeURIComponent(f.name)}`})) ?? [],
    blocked: result?.blocked ?? [],
  };
}

export function createService(config) {
  if (typeof config.token !== 'string' || config.token.length < 32) throw new Error('DEMO_VIDEO_TOKEN must be set to at least 32 characters');
  const tokenDigest = digest(config.token);
  const queue = new JobQueue(config);
  const trusted = config.trusted ?? new Map();

  function authenticate(req) {
    const header = req.headers.authorization ?? '';
    const presented = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!presented || !timingSafeEqual(digest(presented), tokenDigest)) throw new HttpError(401, 'unauthorized', 'missing or invalid token');
    const tenant = req.headers['x-tenant-id'];
    if (typeof tenant !== 'string' || !TENANT.test(tenant)) throw new HttpError(400, 'invalid_tenant', 'X-Tenant-Id is required');
    return tenant;
  }

  async function submit(req, res, tenant) {
    const body = await readJson(req);
    if (!body || typeof body !== 'object') throw new HttpError(400, 'invalid_request', 'body must be an object');
    const key = req.headers['idempotency-key'];
    if (key !== undefined && (typeof key !== 'string' || !/^[A-Za-z0-9_.:-]{8,128}$/.test(key))) {
      throw new HttpError(400, 'invalid_idempotency_key', 'Idempotency-Key must be 8-128 letters, digits or _.:-');
    }
    // A repeated submission is answered from the key alone, before any DNS check of the site.
    const rawDigest = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    const repeated = queue.findByRawKey(tenant, key, rawDigest);
    if (repeated) return send(res, 200, view(repeated, await queue.result(repeated)));
    let url;
    try {
      url = await checkTargetUrl(body.url, {trusted, resolver: config.resolver});
    } catch (error) {
      if (error instanceof EgressDenied) {
        config.log?.('url refused', {tenant, detail: error.detail});
        throw new HttpError(422, 'url_not_allowed', error.message);
      }
      throw error;
    }
    const formats = body.formats ?? ['16x9'];
    if (!Array.isArray(formats) || !formats.length || formats.length > FORMATS.length || formats.some((f) => !FORMATS.includes(f)) || new Set(formats).size !== formats.length) {
      throw new HttpError(422, 'invalid_formats', `formats must be distinct values of ${FORMATS.join(', ')}`);
    }
    if (body.voice !== undefined && typeof body.voice !== 'boolean') throw new HttpError(422, 'invalid_voice', 'voice must be a boolean');
    const quality = body.quality ?? 'master';
    if (quality !== 'master' && quality !== 'web') throw new HttpError(422, 'invalid_quality', 'quality must be master or web');
    const maxBytes = body.maxBytes;
    if (maxBytes !== undefined && (!Number.isInteger(maxBytes) || maxBytes < 1024 * 1024 || maxBytes > 1024 * 1024 * 1024)) {
      throw new HttpError(422, 'invalid_max_bytes', 'maxBytes must be an integer between 1 MiB and 1 GiB');
    }
    const maxDurationMs = body.maxDurationMs;
    if (maxDurationMs !== undefined && (!Number.isInteger(maxDurationMs) || maxDurationMs < 1000 || maxDurationMs > MAX_VIDEO_MS)) {
      throw new HttpError(422, 'invalid_max_duration', `maxDurationMs must be an integer between 1000 and ${MAX_VIDEO_MS}`);
    }
    let screenplay;
    try {
      screenplay = parseScreenplay({...body.screenplay, base: url.href});
    } catch (error) {
      if (error instanceof ZodError) {
        const issues = error.issues.slice(0, 10).map((i) => ({path: i.path.join('.'), message: i.message}));
        return send(res, 422, {error: {code: 'invalid_screenplay', message: 'the screenplay is not valid', issues}});
      }
      throw new HttpError(422, 'invalid_screenplay', 'the screenplay is not valid');
    }
    // Scenes always navigate within the recorded site; allowThirdParty only
    // lets that site load resources from elsewhere.
    for (const scene of screenplay.scenes) {
      for (const target of [scene.url, scene.compare?.before.url, scene.compare?.after.url]) {
        if (!target) continue;
        try {
          resolveSceneUrl(url.href, target);
        } catch (error) {
          throw new HttpError(422, 'invalid_screenplay', error instanceof UserError ? error.message : 'scene url is not valid');
        }
      }
    }
    let submitted;
    try {
      const {base, ...validated} = screenplay;
      submitted = await queue.submit(tenant, {url: url.href, screenplay: validated, formats, voice: body.voice, quality, maxBytes, maxDurationMs}, key ?? null, rawDigest);
    } catch (error) {
      if (error instanceof QueueFull) throw new HttpError(429, 'queue_full', error.message);
      if (error instanceof KeyConflict) throw new HttpError(409, 'idempotency_conflict', error.message);
      throw error;
    }
    const {job, created} = submitted;
    send(res, created ? 202 : 200, view(job, await queue.result(job)));
  }

  async function download(res, job, name) {
    const result = await queue.result(job);
    const entry = result?.files.find((f) => f.name === name);
    if (!entry) throw new HttpError(404, 'not_found', 'no such file');
    const file = queue.filePath(job, entry.name);
    let info;
    try {
      info = await stat(file);
    } catch {
      throw new HttpError(404, 'not_found', 'no such file');
    }
    const type = name.endsWith('.mp4') ? 'video/mp4' : name.endsWith('.vtt') ? 'text/vtt; charset=utf-8' : 'application/x-subrip';
    res.writeHead(200, {
      'content-type': type,
      'content-length': info.size,
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    });
    // A file deleted mid-download ends only this response.
    await pipeline(createReadStream(file), res).catch(() => res.destroy());
  }

  const server = http.createServer(async (req, res) => {
    try {
      let pathname;
      try {
        ({pathname} = new URL(req.url, 'http://service'));
      } catch {
        throw new HttpError(400, 'invalid_request', 'invalid request url');
      }
      if (req.method === 'GET' && pathname === '/healthz') return send(res, 200, {ok: true, running: queue.running.size, queued: queue.order.length});
      const tenant = authenticate(req);
      if (pathname === '/v1/jobs') {
        if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'use POST');
        return await submit(req, res, tenant);
      }
      const match = /^\/v1\/jobs\/([^/]+)(?:\/files\/([^/]+))?$/.exec(pathname);
      if (!match) throw new HttpError(404, 'not_found', 'no such route');
      const job = queue.get(tenant, match[1]);
      if (!job) throw new HttpError(404, 'not_found', 'no such job');
      if (match[2]) {
        if (req.method !== 'GET') throw new HttpError(405, 'method_not_allowed', 'use GET');
        let name;
        try {
          name = decodeURIComponent(match[2]);
        } catch {
          throw new HttpError(400, 'invalid_request', 'file name is not valid');
        }
        return await download(res, job, name);
      }
      if (req.method === 'GET') return send(res, 200, view(job, await queue.result(job)));
      if (req.method === 'DELETE') {
        await queue.cancel(job);
        res.writeHead(204).end();
        return;
      }
      throw new HttpError(405, 'method_not_allowed', 'use GET or DELETE');
    } catch (error) {
      if (res.headersSent) return res.destroy();
      if (error instanceof HttpError) return send(res, error.status, {error: {code: error.code, message: error.message}});
      config.log?.('request failed', {error: String(error)});
      send(res, 500, {error: {code: 'internal', message: 'internal error'}});
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;

  return {
    server,
    queue,
    async listen(port, host) {
      await queue.start();
      await new Promise((resolve) => server.listen(port, host, resolve));
      return server.address();
    },
    async close() {
      await queue.stop();
      server.closeIdleConnections();
      await new Promise((resolve) => {
        server.close(resolve);
        setTimeout(() => server.closeAllConnections(), 5000).unref();
      });
    },
  };
}
