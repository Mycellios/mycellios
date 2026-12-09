// Render pass: open the offline stage, step it frame by frame, and encode a
// clean H.264 MP4 (plus an optional looped GIF) with the system ffmpeg. Motion
// comes from the stage timeline, so the output is frame-exact and repeatable.
import {readFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {ensureDir, loadChromium, run, serveDirectory} from './lib.mjs';

const pad5 = (n) => String(n).padStart(5, '0');

export async function renderVideo(outDir, options = {}) {
  const fps = options.fps ?? 30;
  const ffmpeg = options.ffmpeg ?? 'ffmpeg';
  const stageData = JSON.parse(await readFile(path.join(outDir, 'stage-data.json'), 'utf8'));
  const world = stageData.world;
  const outputWidth = options.width ?? 1920;
  const outputHeight = Math.round((outputWidth * world.height) / world.width);
  const scale = outputWidth / world.width;
  const framesDir = path.join(outDir, 'video-frames');
  await rm(framesDir, {recursive: true, force: true});
  await ensureDir(framesDir);

  const host = await serveDirectory(outDir);
  const chromium = await loadChromium();
  const browser = await chromium.launch({headless: true, args: ['--force-color-profile=srgb']});
  try {
    const context = await browser.newContext({
      viewport: {width: outputWidth, height: outputHeight},
      deviceScaleFactor: 1,
      colorScheme: 'dark',
      reducedMotion: 'no-preference',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(60000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(host.origin + '/stage.html', {waitUntil: 'load'});
    await page.waitForFunction(() => window.__ready === true || window.__error, null, {timeout: 30000});
    const failure = await page.evaluate(() => window.__error || null);
    if (failure) throw new Error('stage failed: ' + failure);

    await page.evaluate((f) => window.__scale(f), scale);
    const durationMs = await page.evaluate(() => window.__duration);
    const total = Math.max(1, Math.round((durationMs / 1000) * fps));
    for (let i = 0; i < total; i++) {
      const t = (i / fps) * 1000;
      await page.evaluate((ms) => window.__setTime(ms), t);
      await page.screenshot({path: path.join(framesDir, `frame-${pad5(i)}.png`), type: 'png'});
      if (i % fps === 0 || i === total - 1) {
        process.stdout.write(`\r  rendering ${i + 1}/${total} frames`);
      }
    }
    process.stdout.write('\n');
    if (errors.length) throw new Error('stage raised: ' + errors.join('; '));

    const grain = options.grain ?? 0;
    const mp4 = path.join(outDir, 'demo.mp4');
    const encode = [
      '-y', '-framerate', String(fps),
      '-i', path.join(framesDir, 'frame-%05d.png'),
    ];
    // A light temporal grain keeps flat UI from looking sterile; done here so
    // the browser stays fast (a full-frame CSS blend was ~3x slower).
    if (grain > 0) encode.push('-vf', `noise=alls=${grain}:allf=t+u`);
    encode.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4);
    await run(ffmpeg, encode, {stdio: 'ignore'});

    let gif = null;
    if (options.gif) {
      gif = path.join(outDir, 'demo.gif');
      await run(ffmpeg, [
        '-y', '-i', mp4,
        '-filter_complex',
        'fps=15,scale=960:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=256:stats_mode=diff[p];[s1][p]paletteuse=dither=sierra2_4a',
        '-loop', '0', gif,
      ], {stdio: 'ignore'});
    }
    return {mp4, gif, frames: total, durationMs};
  } finally {
    await browser.close();
    await host.close();
  }
}
