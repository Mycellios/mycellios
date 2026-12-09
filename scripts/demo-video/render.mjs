// Render pass: open the offline stage, step it frame by frame, and encode a
// clean H.264 MP4 (plus an optional looped GIF) with the system ffmpeg. Motion
// comes from the stage timeline, so the output is frame-exact and repeatable.
import {readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ensureDir, loadChromium, run, serveDirectory} from './lib.mjs';
import {renderAudio} from './audio.mjs';

const pad5 = (n) => String(n).padStart(5, '0');

export const FORMATS = ['16x9', '9x16', '1x1'];
// Default output width per format: 1080p for 16:9, 1080 wide for the rest.
const DEFAULT_WIDTH = {'16x9': 1920, '9x16': 1080, '1x1': 1080};

const srtTime = (ms) => {
  const t = Math.max(0, Math.round(ms));
  const h = String(Math.floor(t / 3600000)).padStart(2, '0');
  const m = String(Math.floor((t % 3600000) / 60000)).padStart(2, '0');
  const sec = String(Math.floor((t % 60000) / 1000)).padStart(2, '0');
  return `${h}:${m}:${sec},${String(t % 1000).padStart(3, '0')}`;
};

// Sidecar subtitles from the captions, for players and platforms that read them.
export async function writeSubtitles(outDir, stageData) {
  const cues = [];
  let acc = stageData.introMs;
  for (const scene of stageData.scenes) {
    if (scene.caption) cues.push({start: acc + 200, end: acc + scene.durationMs - 80, text: scene.caption});
    acc += scene.durationMs;
  }
  const body = cues.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join('\n');
  const file = path.join(outDir, 'demo.srt');
  await writeFile(file, body);
  return file;
}

export async function renderVideo(outDir, options = {}) {
  const fps = options.fps ?? 30;
  const ffmpeg = options.ffmpeg ?? 'ffmpeg';
  const stageData = JSON.parse(await readFile(path.join(outDir, 'stage-data.json'), 'utf8'));
  const format = options.format ?? '16x9';
  if (!FORMATS.includes(format)) throw new Error(`unknown format ${format}; use ${FORMATS.join(', ')}`);
  const suffix = format === '16x9' ? '' : `-${format}`;
  const outputWidth = options.width ?? DEFAULT_WIDTH[format];
  let outputHeight = outputWidth;
  let scale = 1;
  const framesDir = path.join(outDir, `video-frames${suffix}`);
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
      await page.goto(`${host.origin}/stage.html?format=${format}`, {waitUntil: 'load'});
      await page.waitForFunction(() => window.__ready === true || window.__error, null, {timeout: 30000});
      const failure = await page.evaluate(() => window.__error || null);
      if (failure) throw new Error('stage failed: ' + failure);
      // The stage owns each format's canvas; size the page to it exactly.
      const canvas = await page.evaluate(() => window.__canvas);
      scale = outputWidth / canvas.w;
      outputHeight = Math.round((canvas.h * scale) / 2) * 2;
      await page.setViewportSize({width: outputWidth, height: outputHeight});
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
    await writeSubtitles(outDir, stageData);
    const mp4 = path.join(outDir, `demo${suffix}.mp4`);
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
      gif = path.join(outDir, `demo${suffix}.gif`);
      await run(ffmpeg, [
        '-y', '-i', mp4,
        '-filter_complex',
        `fps=15,scale=${format === '16x9' ? 960 : 540}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=256:stats_mode=diff[p];[s1][p]paletteuse=dither=sierra2_4a`,
        '-loop', '0', gif,
      ], {stdio: 'ignore'});
    }
    await rm(framesDir, {recursive: true, force: true});
    return {format, mp4, gif, frames: total, durationMs, width: outputWidth, height: outputHeight};
  } finally {
    await browser.close();
    await host.close();
  }
}
