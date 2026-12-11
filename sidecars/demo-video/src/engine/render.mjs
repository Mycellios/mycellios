// Render pass: open the offline stage, step it frame by frame, and encode a
// clean H.264 MP4 (plus an optional looped GIF) with the system ffmpeg. Motion
// comes from the stage timeline, so the output is frame-exact and repeatable.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {CHROMIUM_ARGS, chromiumSandbox, loadChromium, run, serveDirectory, UserError} from './lib.mjs';
import {renderAudio} from './audio.mjs';

export const FORMATS = ['16x9', '9x16', '1x1'];
// Default output width per format. 16:9 masters at 1440p: captures run at
// device scale 2, so the extra pixels are real detail, and YouTube serves
// 1440p uploads with a higher-quality encode. Social formats stay 1080 wide.
const DEFAULT_WIDTH = {'16x9': 2560, '9x16': 1080, '1x1': 1080};

const cueTime = (ms, sep) => {
  const t = Math.max(0, Math.round(ms));
  const h = String(Math.floor(t / 3600000)).padStart(2, '0');
  const m = String(Math.floor((t % 3600000) / 60000)).padStart(2, '0');
  const sec = String(Math.floor((t % 60000) / 1000)).padStart(2, '0');
  return `${h}:${m}:${sec}${sep}${String(t % 1000).padStart(3, '0')}`;
};

// Sidecar subtitles (SRT + WebVTT) from captions and voice timing.
export async function writeSubtitles(outDir, stageData) {
  const cues = [];
  let acc = stageData.introMs;
  for (const scene of stageData.scenes) {
    if (scene.caption) {
      const start = scene.voice ? acc + scene.voice.startMs : acc + 200;
      const end = scene.voice
        ? Math.min(acc + scene.durationMs, acc + scene.voice.startMs + scene.voice.durationMs + 160)
        : acc + scene.durationMs - 80;
      // One line, and no cue arrow, so a caption cannot break the cue format.
      cues.push({start, end, text: scene.caption.replace(/\s*[\r\n]+\s*/g, ' ').replace(/-->/g, '→')});
    }
    acc += scene.durationMs;
  }
  const srtBody = cues.map((c, i) => `${i + 1}\n${cueTime(c.start, ',')} --> ${cueTime(c.end, ',')}\n${c.text}\n`).join('\n');
  const vttBody = 'WEBVTT\n\n' + cues.map((c) => `${cueTime(c.start, '.')} --> ${cueTime(c.end, '.')}\n${c.text}\n`).join('\n');
  const srtFile = path.join(outDir, 'demo.srt');
  const vttFile = path.join(outDir, 'demo.vtt');
  await Promise.all([writeFile(srtFile, srtBody), writeFile(vttFile, vttBody)]);
  return {srt: srtFile, vtt: vttFile};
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

  const host = await serveDirectory(outDir);
  const chromium = await loadChromium();
  const browser = await chromium.launch({headless: true, chromiumSandbox: chromiumSandbox(), args: [...CHROMIUM_ARGS, '--force-color-profile=srgb']});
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
        serviceWorkers: 'block',
      });
      // The stage only reads its own folder; nothing else may load.
      await context.route('**/*', (route) => (route.request().url().startsWith(host.origin + '/') ? route.continue() : route.abort()));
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
    const grain = options.grain ?? 0;
    const audio = options.audio === false ? null : await renderAudio(outDir, stageData, {voice: options.voice});
    await writeSubtitles(outDir, stageData);
    const mp4 = path.join(outDir, `demo${suffix}.mp4`);

    const encode = [
      '-y',
      '-f', 'image2pipe',
      '-vcodec', 'mjpeg',
      '-framerate', String(fps),
      '-i', 'pipe:0',
    ];
    if (audio) encode.push('-i', audio.file);
    const vfParts = [
      'scale=in_range=full:out_color_matrix=bt709:out_range=tv',
      'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
      'format=yuv420p',
    ];
    if (grain > 0) vfParts.push(`noise=alls=${grain}:allf=t+u`);
    // A size ceiling (for chat attachments) turns into a peak video bitrate:
    // what the file may hold over its duration, minus audio and a margin.
    const audioKbps = options.maxBytes ? 128 : 192;
    let rate = [];
    if (options.maxBytes) {
      const seconds = Math.max(1, durationMs / 1000);
      const videoKbps = Math.floor((options.maxBytes * 8 * 0.9) / seconds / 1000 - (audio ? audioKbps : 0));
      if (videoKbps < 150) throw new UserError('the video is too long for the requested file size');
      rate = ['-maxrate', `${videoKbps}k`, '-bufsize', `${videoKbps * 2}k`];
    }
    encode.push(
      '-vf', vfParts.join(','),
      '-c:v', 'libx264',
      '-preset', 'slow',
      '-crf', options.maxBytes ? '20' : '17',
      ...rate,
      '-tune', 'animation',
      '-profile:v', 'high',
      '-pix_fmt', 'yuv420p',
      '-colorspace', 'bt709',
      '-color_primaries', 'bt709',
      '-color_trc', 'bt709',
      '-color_range', 'tv',
    );
    if (audio) {
      encode.push('-map', '0:v:0', '-map', '1:a:0', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '48000', '-c:a', 'aac', '-b:a', `${audioKbps}k`);
    }
    encode.push('-movflags', '+faststart', '-shortest', mp4);

    const ffmpegProc = spawn(ffmpeg, encode, {stdio: ['pipe', 'ignore', 'pipe']});
    let stderrTail = '';
    ffmpegProc.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
    });
    let ffmpegExited = false;
    let pipeError = null;
    ffmpegProc.stdin.on('error', (error) => {
      pipeError = error;
    });
    const ffmpegDone = new Promise((resolve, reject) => {
      ffmpegProc.on('error', (error) => {
        ffmpegExited = true;
        reject(error);
      });
      ffmpegProc.on('exit', (code) => {
        ffmpegExited = true;
        if (code === 0) resolve();
        else reject(new Error(`${ffmpeg} exited with ${code}\n${stderrTail}`));
      });
    });

    const workers = Math.max(1, Math.min(total, options.workers ?? Math.min(4, Math.max(1, Math.floor(os.cpus().length / 2)))));
    // Workers take short blocks of consecutive frames (keeps image decodes
    // warm) and may run only a bounded window ahead of the frame ffmpeg needs
    // next, so memory stays proportional to the worker count, not the length.
    const BLOCK = 8;
    const WINDOW = workers * BLOCK * 2;
    let cursor = 0;
    const waiters = [];
    const readyBuffers = new Array(total);
    let nextFrame = 0;
    let done = 0;
    let flushing = false;
    let flushAgain = false;

    async function flushFrames() {
      if (flushing) {
        flushAgain = true;
        return;
      }
      flushing = true;
      try {
        do {
          flushAgain = false;
          while (nextFrame < total && readyBuffers[nextFrame]) {
            if (pipeError) throw pipeError;
            if (ffmpegExited) throw new Error(`ffmpeg exited unexpectedly before frame ${nextFrame}\n${stderrTail}`);
            const buf = readyBuffers[nextFrame];
            readyBuffers[nextFrame] = null;
            nextFrame++;
            while (waiters.length && waiters[0].frame - nextFrame < WINDOW) waiters.shift().resolve();
            if (!ffmpegProc.stdin.write(buf)) {
              await Promise.race([once(ffmpegProc.stdin, 'drain'), ffmpegDone]);
            }
          }
        } while (flushAgain);
      } finally {
        flushing = false;
      }
    }

    try {
      await Promise.all(Array.from({length: workers}, async (_, w) => {
        const {page, cdp} = w === 0 ? first : await openStage();
        for (;;) {
          const start = cursor;
          if (start >= total) break;
          cursor += BLOCK;
          for (let i = start; i < Math.min(total, start + BLOCK); i++) {
          if (i - nextFrame >= WINDOW) {
            await new Promise((resolve) => {
              waiters.push({frame: i, resolve});
              waiters.sort((a, b) => a.frame - b.frame);
            });
          }
          await page.evaluate((ms) => window.__setTime(ms), (i / fps) * 1000);
          // Pipe q98 JPEGs straight into ffmpeg in frame order to avoid disk churn.
          const shot = await cdp.send('Page.captureScreenshot', {format: 'jpeg', quality: 98, optimizeForSpeed: true});
          readyBuffers[i] = Buffer.from(shot.data, 'base64');
          done++;
          if (done % fps === 0 || done === total) process.stderr.write(`\r  rendering ${done}/${total} frames (${workers} workers)`);
          await flushFrames();
          }
        }
      }));
      process.stderr.write('\n');
      if (errors.length) throw new Error('stage raised: ' + errors.join('; '));
      await flushFrames();
      ffmpegProc.stdin.end();
      await ffmpegDone;
    } catch (error) {
      ffmpegProc.stdin.destroy();
      if (!ffmpegExited) ffmpegProc.kill('SIGKILL');
      throw error;
    }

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
    return {format, mp4, gif, frames: total, durationMs, width: outputWidth, height: outputHeight};
  } finally {
    await browser.close();
    await host.close();
  }
}
