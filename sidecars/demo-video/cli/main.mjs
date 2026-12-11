// The local CLI behind bin/demo-video.mjs (and `npm run demo:*` at the repo
// root, through scripts/demo-video/cli.mjs). Not part of the render service or
// the container image. Usage:
//   demo-video <screenplay.json> [options]
// Options:
//   --base <url>      Base URL of the running app (overrides screenplay.base)
//   --serve <dir>     Serve a local directory as the app and use it as base
//   --dev             Record this checkout's running Mycellios Dev, signed in
//                     with its local throwaway account (repository checkout only)
//   --out <dir>       Output folder (default: $DEMO_VIDEO_OUT_DIR or ./demo-video-out, then <slug>)
//   --fps <n>         Frames per second (default: screenplay.fps or 30)
//   --gif             Also render a looped GIF
//   --formats <list>  Comma list of 16x9, 9x16, 1x1 (default: 16x9)
//   --workers <n>     Parallel render pages (default: half the CPUs, max 4)
//   --voice           Enable local neural TTS voiceover from captions
//   --no-voice        Disable voiceover even if enabled in the screenplay
//   --no-audio        Skip the generated soundtrack
//   --ffmpeg <path>   ffmpeg binary (default: ffmpeg on PATH)
//   --capture-only    Stop after capturing stills (writes stage-data.json)
//   --render-only     Skip capture and render an existing output folder
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {captureScreenplay} from '../src/engine/capture.mjs';
import {FORMATS, renderVideo} from '../src/engine/render.mjs';
import {parseScreenplay, slugify} from '../src/engine/schema.mjs';

export function parseArgs(argv) {
  const args = {positional: []};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    switch (token) {
      case '--base': args.base = argv[++i]; break;
      case '--serve': args.serve = argv[++i]; break;
      case '--dev': args.dev = true; break;
      case '--out': args.out = argv[++i]; break;
      case '--fps': args.fps = Number(argv[++i]); break;
      case '--width': args.width = Number(argv[++i]); break;
      case '--grain': args.grain = Number(argv[++i]); break;
      case '--ffmpeg': args.ffmpeg = argv[++i]; break;
      case '--workers': args.workers = Number(argv[++i]); break;
      case '--formats': args.formats = argv[++i].split(',').map((f) => f.trim()).filter(Boolean); break;
      case '--gif': args.gif = true; break;
      case '--voice': args.voice = true; break;
      case '--no-voice': args.voice = false; break;
      case '--no-audio': args.audio = false; break;
      case '--capture-only': args.captureOnly = true; break;
      case '--render-only': args.renderOnly = true; break;
      default:
        if (token.startsWith('--')) throw new Error(`unknown option ${token}`);
        args.positional.push(token);
    }
  }
  return args;
}

export async function main(argv, env = process.env, deps = {}) {
  const args = parseArgs(argv);
  const screenplayPath = args.positional[0];
  if (!screenplayPath) throw new Error('usage: demo-video <screenplay.json> [--base url | --serve dir | --dev] [--out dir] (see README.md for every option)');
  if (args.dev && (args.base || args.serve)) throw new Error('--dev cannot be combined with --base or --serve');

  const screenplay = parseScreenplay(JSON.parse(await readFile(path.resolve(screenplayPath), 'utf8')));
  const outDir = path.resolve(args.out ?? path.join(env.DEMO_VIDEO_OUT_DIR || 'demo-video-out', slugify(screenplay.title)));

  if (!args.renderOnly) {
    process.stdout.write(`Capturing ${screenplay.scenes.length} scene(s) → ${outDir}\n`);
    // Dev support is loaded only on request: the module reads the repository's
    // Mycellios Dev profile and exists only in a checkout.
    const dev = args.dev ? await (deps.devStack ?? (await import('./dev-stack.mjs')).devStack)() : null;
    const result = await (deps.captureScreenplay ?? captureScreenplay)(screenplay, {
      outDir,
      base: dev?.base ?? args.base,
      prepareContext: dev ? (await import('./dev-stack.mjs')).signInWith(dev.account) : undefined,
      serve: args.serve ? path.resolve(args.serve) : undefined,
      fps: args.fps,
      voice: args.voice,
    });
    process.stdout.write(`  captured ${result.frameCount} still(s)\n`);
  }

  if (args.captureOnly) {
    process.stdout.write(JSON.stringify({outDir, stageData: path.join(outDir, 'stage-data.json')}, null, 2) + '\n');
    return;
  }

  const fps = args.fps ?? screenplay.fps;
  const formats = args.formats ?? ['16x9'];
  for (const format of formats) {
    if (!FORMATS.includes(format)) throw new Error(`unknown format ${format}; use ${FORMATS.join(', ')}`);
  }
  const results = [];
  for (const format of formats) {
    process.stdout.write(`Rendering ${format}\n`);
    const rendered = await renderVideo(outDir, {
      fps, format, gif: args.gif, ffmpeg: args.ffmpeg, width: args.width, grain: args.grain, audio: args.audio, voice: args.voice, workers: args.workers,
    });
    results.push({
      format,
      mp4: rendered.mp4,
      gif: rendered.gif,
      size: `${rendered.width}x${rendered.height}`,
      frames: rendered.frames,
      seconds: Math.round(rendered.durationMs / 100) / 10,
    });
  }
  process.stdout.write(JSON.stringify({
    fps,
    subtitles: path.join(outDir, 'demo.srt'),
    vtt: path.join(outDir, 'demo.vtt'),
    results,
  }, null, 2) + '\n');
}
