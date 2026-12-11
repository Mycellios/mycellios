#!/usr/bin/env node
// Repository entry for the promo-video CLI behind `npm run demo:*`. The engine
// lives only in sidecars/demo-video; this wrapper makes sure the sidecar's own
// dependencies are installed, keeps outputs under runtime/demo-video, and runs
// the sidecar CLI with the arguments it was given (see that CLI for options).
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sidecar = path.join(repoRoot, 'sidecars', 'demo-video');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function run(command, args, env = process.env, cwd = undefined) {
  // On Windows npm.cmd needs a shell, so no path ever goes into its arguments.
  const result = spawnSync(command, args, {stdio: 'inherit', env, cwd, shell: process.platform === 'win32' && command === npm});
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (!existsSync(path.join(sidecar, 'node_modules', 'playwright'))) {
  process.stderr.write('Installing the demo-video recorder dependencies (sidecars/demo-video, locked)...\n');
  const status = run(npm, ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], process.env, sidecar);
  if (status !== 0) process.exit(status);
}

process.exit(run(process.execPath, [path.join(sidecar, 'bin', 'demo-video.mjs'), ...process.argv.slice(2)], {
  ...process.env,
  DEMO_VIDEO_OUT_DIR: process.env.DEMO_VIDEO_OUT_DIR || path.join(repoRoot, 'runtime', 'demo-video'),
  DEMO_VIDEO_TTS_DIR: process.env.DEMO_VIDEO_TTS_DIR || path.join(repoRoot, 'runtime', 'demo-video', '.tts-cache', 'tts'),
}));
