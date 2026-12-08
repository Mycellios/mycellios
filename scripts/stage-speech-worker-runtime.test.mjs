import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SPEECH_WORKER_ENTRIES, stageSpeechWorkerRuntime } from './stage-speech-worker-runtime.mjs';

const source = resolve(import.meta.dirname, '..');
const sha = 'a'.repeat(40);
const git = (head, dirty = '') => (_cwd, args) => args[0] === 'rev-parse' ? `${head}\n` : dirty;

test('the staged entries include the supported speech workers', () => {
  assert.deepEqual(SPEECH_WORKER_ENTRIES, {
    kokoroGpu: 'dist/worker/kokoro-gpu-main.js', transcription: 'dist/worker/transcription-main.js',
    zonosGpu: 'dist/worker/zonos-gpu-main.js' });
});

test('staging refuses anything but a clean checkout at the stated HEAD, into a new folder outside it', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'speech-worker-stage-'));
  try {
    const output = join(parent, 'release');
    await assert.rejects(stageSpeechWorkerRuntime({ sourceRoot: source, output, revision: 'main', git: git(sha) }),
      /speech_worker_revision_must_be_exact_sha/);
    await assert.rejects(stageSpeechWorkerRuntime({ sourceRoot: source, output, revision: sha, git: git('b'.repeat(40)) }),
      /speech_worker_revision_is_not_head/);
    await assert.rejects(stageSpeechWorkerRuntime({ sourceRoot: source, output, revision: sha, git: git(sha, ' M src/x.ts\n') }),
      /speech_worker_source_tree_is_dirty/);
    await assert.rejects(stageSpeechWorkerRuntime({ sourceRoot: source, output: parent, revision: sha, git: git(sha) }),
      /speech_worker_output_exists/);
    await assert.rejects(stageSpeechWorkerRuntime({ sourceRoot: source, output: join(source, 'build', 'speech-release'), revision: sha, git: git(sha) }),
      /speech_worker_output_must_be_outside_source/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
