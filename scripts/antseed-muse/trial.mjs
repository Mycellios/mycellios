import { randomUUID, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const freeModel = 'muse-glimmer-1.5-free';
const bridgeModel = 'muse-glimmer-1.5';
const route = '/v1/chat/completions';
const upstream = `http://muse-ingress:8080${route}`;
const bodyLimit = 8192;
const dailyLimit = 50;
const utf8 = new TextDecoder('utf-8', { fatal: true });

function fields(value, allowed) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => allowed.includes(key));
}

async function readJson(stream, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > limit) throw new RangeError('body_too_large');
    chunks.push(chunk);
  }
  return JSON.parse(utf8.decode(Buffer.concat(chunks, size)));
}

function normalizeContent(content) {
  if (typeof content === 'string') {
    return content.isWellFormed() && content.length ? content : undefined;
  }
  if (!Array.isArray(content) || !content.length || content.length > 64) return;
  const parts = [];
  for (const part of content) {
    if (!fields(part, ['type', 'text']) || part.type !== 'text' ||
        typeof part.text !== 'string' || !part.text.isWellFormed()) return;
    parts.push(part.text);
  }
  const joined = parts.join('');
  return joined.length ? joined : undefined;
}

function parseInput(input) {
  const fail = reason => ({ reason });
  if (!fields(input, ['model', 'messages', 'max_tokens', 'max_completion_tokens', 'temperature',
      'stream', 'stream_options', 'n'])) return fail('invalid_fields');
  if (input.model !== freeModel) return fail('invalid_model');
  if (input.stream !== undefined && input.stream !== false && input.stream !== true) {
    return fail('invalid_stream');
  }
  if (input.stream_options !== undefined &&
      (input.stream !== true || !fields(input.stream_options, ['include_usage']) ||
       typeof input.stream_options.include_usage !== 'boolean')) {
    return fail('invalid_stream_options');
  }
  if (input.n !== undefined && input.n !== 1) return fail('invalid_n');
  if (input.temperature !== undefined &&
      !(typeof input.temperature === 'number' && Number.isFinite(input.temperature) &&
        input.temperature >= 0 && input.temperature <= 2)) {
    return fail('invalid_temperature');
  }
  if (input.max_tokens !== undefined && input.max_completion_tokens !== undefined) {
    return fail('invalid_max_tokens');
  }
  const requested = input.max_tokens !== undefined ? input.max_tokens : input.max_completion_tokens;
  if (requested !== undefined && (!Number.isSafeInteger(requested) || requested < 1)) {
    return fail('invalid_max_tokens');
  }
  if (!Array.isArray(input.messages) || !input.messages.length || input.messages.length > 8) {
    return fail('invalid_messages');
  }
  const messages = [];
  let totalBytes = 0;
  for (const [index, message] of input.messages.entries()) {
    const allowedRoles = index === 0 ? ['system', 'user', 'assistant'] : ['user', 'assistant'];
    if (!fields(message, ['role', 'content']) || !allowedRoles.includes(message.role)) {
      return fail('invalid_message');
    }
    const content = normalizeContent(message.content);
    if (content === undefined) return fail('invalid_message');
    totalBytes += Buffer.byteLength(content);
    if (totalBytes > 1000) return fail('content_too_large');
    messages.push({ role: message.role, content });
  }
  if (messages.at(-1).role !== 'user') return fail('invalid_history');
  return { payload: { model: bridgeModel, messages,
    max_tokens: Math.min(requested ?? 128, 256),
    ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
    stream: false } };
}

async function reserveAttempt(stateDirectory, today) {
  const path = join(stateDirectory, 'trial-budget.json');
  const current = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  let attempts = 0;
  if (current) {
    try {
      const info = await current.stat();
      if (!info.isFile() || info.size >= 128) throw new Error('invalid_budget');
      const buffer = Buffer.alloc(128);
      const { bytesRead } = await current.read(buffer);
      if (bytesRead !== info.size) throw new Error('invalid_budget');
      const state = JSON.parse(utf8.decode(buffer.subarray(0, bytesRead)));
      if (!fields(state, ['day', 'attempts']) || typeof state.day !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}$/.test(state.day) ||
          new Date(state.day).toISOString().slice(0, 10) !== state.day || state.day > today ||
          !Number.isInteger(state.attempts) || state.attempts < 1 || state.attempts > dailyLimit) {
        throw new Error('invalid_budget');
      }
      if (state.day === today) attempts = state.attempts;
    } finally {
      await current.close();
    }
  }
  if (attempts === dailyLimit) return false;

  // One process owns this directory. Commit the reservation before invoking Muse.
  const temporary = join(stateDirectory, `trial-budget.${randomUUID()}.tmp`);
  const directory = await open(stateDirectory, 'r');
  try {
    const next = await open(temporary, 'wx', 0o600);
    try {
      try {
        await next.writeFile(JSON.stringify({ day: today, attempts: attempts + 1 }));
        await next.sync();
      } finally {
        await next.close();
      }
      await rename(temporary, path);
      await directory.sync();
    } finally {
      await unlink(temporary).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
  } finally {
    await directory.close();
  }
  return true;
}

function publicCompletion(value, maxTokens) {
  const choice = value?.choices?.[0];
  const message = choice?.message;
  const { prompt_tokens, completion_tokens, total_tokens } = value?.usage ?? {};
  if (value?.model !== bridgeModel || value.object !== 'chat.completion' ||
      typeof value.id !== 'string' || !Number.isSafeInteger(value.created) ||
      !Array.isArray(value.choices) || value.choices.length !== 1 || choice?.index !== 0 ||
      !['stop', 'length'].includes(choice?.finish_reason) || message?.role !== 'assistant' ||
      typeof message.content !== 'string' || message.tool_calls != null || message.function_call != null ||
      !Number.isSafeInteger(prompt_tokens) || prompt_tokens < 1 ||
      !Number.isSafeInteger(completion_tokens) || completion_tokens < 1 || completion_tokens > maxTokens ||
      !Number.isSafeInteger(total_tokens) || total_tokens !== prompt_tokens + completion_tokens) return;
  return {
    id: value.id, object: value.object, created: value.created, model: freeModel,
    choices: [{ index: 0, finish_reason: choice.finish_reason, message: { role: 'assistant', content: message.content } }],
    usage: { prompt_tokens, completion_tokens, total_tokens },
  };
}

// Buffered SSE: only emit after the single upstream response has been
// fully validated and rewritten with the free alias.
function sendStream(res, result, includeUsage) {
  if (res.destroyed) return;
  const { id, created, model, choices: [choice], usage } = result;
  const base = { id, created, model, object: 'chat.completion.chunk' };
  const event = data => 'data: ' + JSON.stringify({ ...base, ...data }) + '\n\n';
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store',
    connection: 'close' });
  res.write(event({ choices: [{ index: 0, delta: choice.message, finish_reason: null }] }));
  res.write(event({ choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason }] }));
  if (includeUsage) res.write(event({ choices: [], usage }));
  res.end('data: [DONE]\n\n');
}

export function createTrial({ trialToken, museToken, stateDirectory = '/state', transport = fetch,
  now = () => new Date(), upstreamTimeoutMs = 230_000 } = {}) {
  const tokenPattern = /^[A-Za-z0-9._~+/-]+=*$/;
  if (typeof trialToken !== 'string' || typeof museToken !== 'string' ||
      !tokenPattern.test(trialToken) || !tokenPattern.test(museToken) || trialToken === museToken) {
    throw new Error('invalid_trial_credentials');
  }
  const expected = Buffer.from(`Bearer ${trialToken}`);
  let busy = false;
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000,
    connectionsCheckingInterval: 1000, maxHeaderSize: 8192 }, async (req, res) => {
    const send = (status, data) => {
      if (!res.destroyed) {
        res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store',
          connection: 'close' }).end(JSON.stringify(data));
      }
    };
    const refuse = (status, code) => send(status, { error: { code } });
    const auth = Buffer.from(req.headers.authorization ?? '');
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return refuse(401, 'unauthorized');
    if (req.method !== 'POST' || req.url !== route) return refuse(404, 'not_found');
    if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '') ||
        req.headers['content-encoding']) return refuse(415, 'unsupported_media_type');
    if (Number(req.headers['content-length']) > bodyLimit) return refuse(413, 'body_too_large');
    if (busy) return refuse(429, 'trial_busy');

    busy = true;
    try {
      let input;
      const uploadDeadline = setTimeout(() => req.destroy(), 10_000);
      try {
        input = await readJson(req.iterator({ destroyOnReturn: false }), bodyLimit);
      } catch (error) {
        return error.message === 'body_too_large' ? refuse(413, 'body_too_large') : refuse(400, 'invalid_request');
      } finally {
        clearTimeout(uploadDeadline);
      }
      const parsed = parseInput(input);
      if (!parsed.payload) {
        console.warn('trial_invalid_request', { reason: parsed.reason });
        return refuse(400, 'invalid_request');
      }
      const { payload } = parsed;
      try {
        if (!await reserveAttempt(stateDirectory, now().toISOString().slice(0, 10))) {
          return refuse(429, 'daily_quota_exhausted');
        }
      } catch {
        return refuse(503, 'quota_unavailable');
      }
      const signal = AbortSignal.timeout(upstreamTimeoutMs);
      try {
        const response = await transport(upstream, {
          method: 'POST', redirect: 'error', signal,
          headers: { authorization: `Bearer ${museToken}`, 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (response.status !== 200) {
          await response.body?.cancel();
          const status = [429, 503].includes(response.status) ? response.status : 502;
          return refuse(status, 'upstream_unavailable');
        }
        const result = publicCompletion(await readJson(response.body, 256 * 1024), payload.max_tokens);
        if (!result) return refuse(502, 'upstream_unavailable');
        if (input.stream === true) {
          sendStream(res, result, input.stream_options?.include_usage === true);
        } else {
          send(200, result);
        }
      } catch {
        return signal.aborted ? refuse(504, 'upstream_timeout') : refuse(502, 'upstream_unavailable');
      }
    } finally {
      busy = false;
    }
  });
  server.maxConnections = 16;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createTrial({ trialToken: process.env.TRIAL_TOKEN, museToken: process.env.MUSE_TOKEN }).listen(8080, '0.0.0.0');
}
