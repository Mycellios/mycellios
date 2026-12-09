// Render pass: open the offline stage, step it frame by frame, and encode a
// clean H.264 MP4 (plus an optional looped GIF) with the system ffmpeg. Motion
// comes from the stage timeline, so the output is frame-exact and repeatable.
import {readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ensureDir, loadChromium, run, serveDirectory} from './lib.mjs';
import {renderAudio} from './audio.mjs';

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
    const errors = [];
    // The stage is a pure function of time, so frames render in parallel
    // pages, each taking one contiguous chunk (keeps image decodes warm).
    async function openStage() {
      const context = await browser.newContext({
        viewport: {width: outputWidth, height: outputHeight},
        deviceScaleFactor: 1,
        colorScheme: 'dark',
        reducedMotion: 'no-preference',
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60000);
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(host.origin + '/stage.html', {waitUntil: 'load'});
      await page.waitForFunction(() => window.__ready === true || window.__error, null, {timeout: 30000});
      const failure = await page.evaluate(() => window.__error || null);
      if (failure) throw new Error('stage failed: ' + failure);
      await page.evaluate((f) => window.__scale(f), scale);
      const cdp = await context.newCDPSession(page);
      return {page, cdp};
    }

    const first = await openStage();
    const durationMs = await first.page.evaluate(() => window.__duration);
    const total = Math.max(1, Math.round((durationMs / 1000) * fps));
    const workers = Math.max(1, Math.min(total, options.workers ?? Math.min(4, Math.max(1, Math.floor(os.cpus().length / 2)))));
    const chunk = Math.ceil(total / workers);
    let done = 0;
    await Promise.all(Array.from({length: workers}, async (_, w) => {
      const {page, cdp} = w === 0 ? first : await openStage();
      for (let i = w * chunk; i < Math.min(total, (w + 1) * chunk); i++) {
        await page.evaluate((ms) => window.__setTime(ms), (i / fps) * 1000);
        // JPEG q95 is visually lossless ahead of x264 and far faster than PNG.
        const shot = await cdp.send('Page.captureScreenshot', {format: 'jpeg', quality: 95, optimizeForSpeed: true});
        await writeFile(path.join(framesDir, `frame-${pad5(i)}.jpg`), Buffer.from(shot.data, 'base64'));
        done++;
        if (done % fps === 0 || done === total) process.stdout.write(`\r  rendering ${done}/${total} frames (${workers} workers)`);
      }
    }));
    process.stdout.write('\n');
    if (errors.length) throw new Error('stage raised: ' + errors.join('; '));

    const grain = options.grain ?? 0;
    const audio = options.audio === false ? null : await renderAudio(outDir, stageData);
    const mp4 = path.join(outDir, 'demo.mp4');
    const encode = [
      '-y', '-framerate', String(fps),
      '-i', path.join(framesDir, 'frame-%05d.jpg'),
    ];
    if (audio) encode.push('-i', audio.file);
    // A light temporal grain keeps flat UI from looking sterile; done here so
    // the browser stays fast (a full-frame CSS blend was ~3x slower).
    if (grain > 0) encode.push('-vf', `noise=alls=${grain}:allf=t+u`);
    encode.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p');
    if (audio) encode.push('-map', '0:v:0', '-map', '1:a:0', '-c:a', 'aac', '-b:a', '160k');
    encode.push('-movflags', '+faststart', '-shortest', mp4);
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
