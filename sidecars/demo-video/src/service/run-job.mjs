#!/usr/bin/env node
// Runs one render job in its own process: the worker pool starts it with a
// scrubbed environment, a time limit and its own process group, then reads
// JSON progress lines from stdout. Usage: run-job.mjs <job-dir>
import {mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {captureScreenplay} from '../engine/capture.mjs';
import {UserError} from '../engine/lib.mjs';
import {renderVideo} from '../engine/render.mjs';
import {parseScreenplay} from '../engine/schema.mjs';
import {startEgressProxy} from './egress-proxy.mjs';
import {normalizeHost, parseTrustedHosts} from './netguard.mjs';

const emit = (event) => process.stdout.write(JSON.stringify(event) + '\n');

async function main() {
  const jobDir = path.resolve(process.argv[2] ?? '');
  const spec = JSON.parse(await readFile(path.join(jobDir, 'request.json'), 'utf8'));
  const screenplay = parseScreenplay({...spec.screenplay, base: spec.url});
  const workDir = path.join(jobDir, 'work');
  const outDir = path.join(jobDir, 'out');
  const site = new URL(spec.url);
  const siteHost = `${normalizeHost(site.hostname)}:${site.port || (site.protocol === 'https:' ? 443 : 80)}`;
  const denied = [];
  let siteDenied = false;
  const proxy = await startEgressProxy({
    trusted: parseTrustedHosts(process.env.DEMO_VIDEO_TRUSTED_HOSTS),
    // A screenplay that stays on its own site can reach nothing else, even
    // through redirects or WebSockets.
    onlyHost: screenplay.allowThirdParty ? null : siteHost,
    maxBytes: Number(process.env.DEMO_VIDEO_MAX_EGRESS_BYTES) || 512 * 1024 * 1024,
    onDenied: (target, reason, detail) => {
      process.stderr.write(`blocked ${target}: ${detail}\n`);
      if (target === siteHost) siteDenied = true;
      if (denied.length < 20) denied.push({target, reason});
    },
  });
  try {
    emit({phase: 'capturing'});
    // Network refusals explain a capture failure better than the browser's
    // own error, so they win whether the capture threw or not.
    const networkError = () => {
      if (proxy.exceeded()) return new UserError('the page downloaded more data than a recording allows');
      if (siteDenied) return new UserError('the site could not be reached from the recorder');
      return null;
    };
    try {
      await captureScreenplay(screenplay, {outDir: workDir, base: spec.url, proxy: proxy.url, voice: spec.voice, maxDurationMs: spec.maxDurationMs});
    } catch (error) {
      throw networkError() ?? error;
    }
    const failure = networkError();
    if (failure) throw failure;
  } finally {
    await proxy.close();
  }

  const files = [];
  await mkdir(outDir, {recursive: true});
  for (const format of spec.formats) {
    emit({phase: 'rendering', format});
    // "web" keeps files small enough to share in a chat: 1080p at most.
    const width = spec.quality === 'web' ? {'16x9': 1920, '9x16': 1080, '1x1': 1080}[format] : undefined;
    const rendered = await renderVideo(workDir, {format, width, maxBytes: spec.maxBytes, fps: screenplay.fps, voice: spec.voice, workers: Number(process.env.DEMO_VIDEO_RENDER_WORKERS) || 2});
    const name = `video-${format}.mp4`;
    await rename(rendered.mp4, path.join(outDir, name));
    const {size} = await stat(path.join(outDir, name));
    // A client sizes its limits from the recorded byte count, so an output
    // over the requested ceiling is a failed render, never a silent success.
    if (spec.maxBytes && size > spec.maxBytes) throw new UserError(`the ${format} video is larger than the requested size limit`);
    files.push({name, format, width: rendered.width, height: rendered.height, seconds: Math.round(rendered.durationMs / 100) / 10, bytes: size});
  }
  for (const [source, target] of [['demo.vtt', 'captions.vtt'], ['demo.srt', 'captions.srt']]) {
    await rename(path.join(workDir, source), path.join(outDir, target)).then(
      async () => files.push({name: target, bytes: (await stat(path.join(outDir, target))).size}),
      () => {},
    );
  }
  await writeFile(path.join(jobDir, 'result.json'), JSON.stringify({files, blocked: denied}, null, 2));
  // Stills, frames and voice clips are intermediate; only the outputs stay.
  await rm(workDir, {recursive: true, force: true});
  emit({phase: 'done'});
}

main().catch((error) => {
  // Tenants see only errors about their screenplay or site; anything else
  // (paths, ports, tool output) goes to the operator log.
  process.stderr.write(String(error?.stack ?? error) + '\n');
  const message = error instanceof UserError ? error.message.split('\n')[0].slice(0, 300) : 'the render failed';
  emit({phase: 'error', message});
  process.exit(1);
});
