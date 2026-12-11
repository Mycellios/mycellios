// Local neural voiceover synthesis via sherpa-onnx (Supertonic 3 ONNX).
// Models are fetched once into a local cache and verified against the
// repository's pinned SHA-256 manifest before synthesis.
import {createHash} from 'node:crypto';
import {createReadStream, createWriteStream} from 'node:fs';
import {lstat, mkdir, readFile, rename, unlink, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {ensureDir, repoRoot} from './lib.mjs';

const require = createRequire(import.meta.url);
const TARGET_SR = 48000;
const manifestPath = path.join(repoRoot, 'src', 'agent', 'apps', 'desktop', 'src', 'local-voice-models.json');
const sherpaPath = path.join(repoRoot, 'src', 'agent', 'node_modules', 'sherpa-onnx-node');

function loadSherpa() {
  return require(sherpaPath);
}

async function verifiedFile(target, spec) {
  try {
    const info = await lstat(target);
    if (!info.isFile() || info.size !== spec.bytes) return false;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(target)) hash.update(chunk);
    return hash.digest('hex') === spec.sha256;
  } catch {
    return false;
  }
}

export async function ensureTtsModels(cacheDir) {
  const dir = cacheDir || process.env.MYCELLIOS_DEMO_TTS_DIR || path.join(repoRoot, 'runtime', 'demo-video', '.tts-cache', 'tts');
  await mkdir(dir, {recursive: true});
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const files = manifest.tts;
  if (!Array.isArray(files) || !files.length) throw new Error('missing tts manifest entries');

  for (const spec of files) {
    const target = path.join(dir, spec.name);
    if (await verifiedFile(target, spec)) continue;
    process.stdout.write(`  downloading TTS model file ${spec.name}...\n`);
    const temporary = `${target}.partial-${process.pid}-${Date.now()}`;
    const response = await fetch(spec.url, {signal: AbortSignal.timeout(600_000)});
    if (!response.ok || !response.body) {
      throw new Error(`failed to download ${spec.name} (${response.status})`);
    }
    let count = 0;
    const hash = createHash('sha256');
    const stream = Readable.fromWeb(response.body);
    stream.on('data', (bytes) => {
      count += bytes.length;
      if (count > spec.bytes) stream.destroy(new Error(`model file ${spec.name} exceeds pinned size`));
      hash.update(bytes);
    });
    try {
      await pipeline(stream, createWriteStream(temporary));
      if (count !== spec.bytes || hash.digest('hex') !== spec.sha256) {
        throw new Error(`integrity check failed for ${spec.name}`);
      }
      await rename(temporary, target);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
  }
  return dir;
}

export function resolveVoiceConfig(screenplayVoice, overrideVoice) {
  if (overrideVoice === false) return null;
  if (overrideVoice !== true) {
    if (!screenplayVoice) return null;
    if (typeof screenplayVoice === 'object' && screenplayVoice.enabled === false) return null;
  }
  const cfg = typeof screenplayVoice === 'object' && screenplayVoice !== null ? screenplayVoice : {};
  return {
    enabled: true,
    lang: cfg.lang ?? 'en',
    sid: cfg.sid ?? 0,
    speed: cfg.speed ?? 1.04,
    pronounce: cfg.pronounce ?? {},
  };
}

// Applies spoken respellings to whole words, longest first so "Micos" wins over
// "Mico". Matching ignores case; the spoken word follows the written word's
// initial case.
export function applyPronunciations(text, pronounce = {}) {
  const words = Object.keys(pronounce).sort((a, b) => b.length - a.length);
  if (!words.length) return text;
  const escape = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  const lookup = new Map(words.map((w) => [w.toLowerCase(), pronounce[w]]));
  return text.replace(pattern, (match) => {
    const spoken = lookup.get(match.toLowerCase());
    const first = /^\p{Lu}/u.test(match) ? spoken.charAt(0).toUpperCase() : spoken.charAt(0).toLowerCase();
    return first + spoken.slice(1);
  });
}

function resampleTo48k(sherpa, samples, inputRate) {
  if (!samples?.length || inputRate === TARGET_SR) return new Float32Array(samples);
  if (typeof sherpa.LinearResampler === 'function') {
    const resampler = new sherpa.LinearResampler(inputRate, TARGET_SR);
    const out = resampler.flush(samples instanceof Float32Array ? samples : Float32Array.from(samples));
    if (out?.length) return out;
  }
  const ratio = inputRate / TARGET_SR;
  const outLen = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = samples[idx] ?? 0;
    const b = samples[Math.min(samples.length - 1, idx + 1)] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

function trimAndNormalize(samples) {
  if (!samples.length) return samples;
  let first = -1;
  let last = -1;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]) >= 0.003) {
      if (first === -1) first = i;
      last = i;
    }
  }
  if (first === -1) return new Float32Array(0);
  const pad = Math.round(0.04 * TARGET_SR);
  const start = Math.max(0, first - pad);
  const end = Math.min(samples.length, last + 1 + pad);
  const clipped = new Float32Array(samples.subarray(start, end));

  const fade = Math.min(Math.floor(clipped.length / 2), Math.round(0.02 * TARGET_SR));
  for (let i = 0; i < fade; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * (i + 1)) / (fade + 1)));
    clipped[i] *= w;
    clipped[clipped.length - 1 - i] *= w;
  }

  let peak = 0;
  for (let i = 0; i < clipped.length; i++) {
    const a = Math.abs(clipped[i]);
    if (a > peak) peak = a;
  }
  if (peak > 0) {
    const gain = 0.85 / peak;
    for (let i = 0; i < clipped.length; i++) clipped[i] *= gain;
  }
  return clipped;
}

function writeMonoWav(file, samples, sampleRate = TARGET_SR) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  return writeFile(file, buf);
}

export async function synthesizeVoiceovers(screenplay, options = {}) {
  const config = resolveVoiceConfig(screenplay.voice, options.voice);
  if (!config) return null;

  const modelDir = await ensureTtsModels(options.cacheDir);
  const f = (name) => path.join(modelDir, name);
  const sherpa = loadSherpa();
  const tts = new sherpa.OfflineTts({
    model: {
      supertonic: {
        durationPredictor: f('duration_predictor.int8.onnx'),
        textEncoder: f('text_encoder.int8.onnx'),
        vectorEstimator: f('vector_estimator.int8.onnx'),
        vocoder: f('vocoder.int8.onnx'),
        ttsJson: f('tts.json'),
        unicodeIndexer: f('unicode_indexer.bin'),
        voiceStyle: f('voice.bin'),
      },
      numThreads: 2,
      provider: 'cpu',
    },
    maxNumSentences: 1,
  });

  const voiceDir = path.join(options.outDir, 'voice');
  await ensureDir(voiceDir);
  const clips = [];

  for (let index = 0; index < screenplay.scenes.length; index++) {
    const scene = screenplay.scenes[index];
    const rawText = scene.voiceover === false ? null : (scene.voiceover ?? scene.caption ?? null);
    const text = typeof rawText === 'string' ? rawText.trim() : '';
    if (!text) {
      clips.push(null);
      continue;
    }
    const generated = tts.generate({
      text: applyPronunciations(text, config.pronounce),
      generationConfig: new sherpa.GenerationConfig({
        sid: config.sid,
        speed: config.speed,
        numSteps: 8,
        extra: {lang: config.lang},
      }),
    });
    const resampled = resampleTo48k(sherpa, generated.samples, generated.sampleRate);
    const samples = trimAndNormalize(resampled);
    if (!samples.length) {
      clips.push(null);
      continue;
    }
    const filename = `voice-scene-${String(index).padStart(2, '0')}.wav`;
    const file = path.join(voiceDir, filename);
    await writeMonoWav(file, samples, TARGET_SR);
    clips.push({
      sceneIndex: index,
      text,
      samples,
      sampleRate: TARGET_SR,
      durationMs: Math.round((samples.length / TARGET_SR) * 1000),
      relativeFile: `voice/${filename}`,
    });
  }

  return clips;
}
