// Deterministic capture pass: drive the app in an isolated Chromium, take a
// crisp 2x still at each screenplay scene, and record where the camera should
// focus and where the synthetic cursor rests. No video is recorded here; the
// stage renders motion from these stills so output is reproducible and small.
import {writeFile, copyFile} from 'node:fs/promises';
import path from 'node:path';
import {ensureDir, here, loadChromium, serveDirectory, stageAssets} from './lib.mjs';
import {captureMotionScene} from './motion.mjs';
import {synthesizeVoiceovers} from './voice.mjs';

const pad = (n) => String(n).padStart(2, '0');

function clampRect(rect, world) {
  const x = Math.round(Math.max(0, Math.min(rect.x, world.width - 4)));
  const y = Math.round(Math.max(0, Math.min(rect.y, world.height - 4)));
  const w = Math.round(Math.max(4, Math.min(rect.w, world.width - x)));
  const h = Math.round(Math.max(4, Math.min(rect.h, world.height - y)));
  return {x, y, w, h};
}

function center(rect) {
  return {x: rect.x + rect.w / 2, y: rect.y + rect.h / 2};
}

async function settle(page, ms) {
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
    await Promise.all(
      Array.from(document.images).map((img) =>
        img.complete
          ? Promise.resolve()
          : new Promise((resolve) => {
              img.addEventListener('load', resolve, {once: true});
              img.addEventListener('error', resolve, {once: true});
            }),
      ),
    );
  });
  if (ms > 0) await page.waitForTimeout(ms);
}

async function runActions(page, actions) {
  for (const action of actions) {
    if ('click' in action) {
      await page.locator(action.click).first().click();
    } else if ('hover' in action) {
      await page.locator(action.hover).first().hover();
    } else if ('move' in action) {
      if (typeof action.move === 'string') await page.locator(action.move).first().hover();
      else await page.mouse.move(action.move.x, action.move.y);
    } else if ('scroll' in action) {
      if (typeof action.scroll === 'number') {
        await page.evaluate((y) => window.scrollTo({top: y, behavior: 'instant'}), action.scroll);
      } else {
        await page.locator(action.scroll).first().scrollIntoViewIfNeeded();
      }
    } else if ('type' in action) {
      const field = page.locator(action.type.selector).first();
      await field.fill(action.type.text);
      if (action.type.submit) await field.press('Enter');
    } else if ('press' in action) {
      if (action.selector) await page.locator(action.selector).first().press(action.press);
      else await page.keyboard.press(action.press);
    } else if ('wait' in action) {
      await page.waitForTimeout(action.wait);
    }
  }
}

// Playwright returns {x, y, width, height}; normalize to the screenplay rect
// shape so camera math never sees a missing width/height.
const normalizeBox = (box) => ({x: box.x, y: box.y, w: box.width, h: box.height});

async function locate(page, target, world) {
  if (target == null) return null;
  if (typeof target === 'object') {
    return 'w' in target && 'h' in target ? {kind: 'rect', value: clampRect(target, world)} : {kind: 'point', value: target};
  }
  const locator = page.locator(target).first();
  let box = await locator.boundingBox();
  // Only scroll when the target is genuinely off-screen; changing the scroll
  // for an already-visible element would move the composition away from it.
  const visible = box && box.x < world.width && box.y < world.height && box.x + box.width > 0 && box.y + box.height > 0;
  if (!visible) {
    await locator.scrollIntoViewIfNeeded().catch(() => {});
    box = await locator.boundingBox();
  }
  return box ? {kind: 'rect', value: clampRect(normalizeBox(box), world)} : null;
}

async function measureRect(page, target, world) {
  const hit = await locate(page, target, world);
  return hit && hit.kind === 'rect' ? hit.value : null;
}

async function measurePoint(page, target, world) {
  const hit = await locate(page, target, world);
  if (!hit) return null;
  return hit.kind === 'rect' ? center(hit.value) : hit.value;
}

async function navigate(page, base, url) {
  const root = base.endsWith('/') ? base : base + '/';
  const target = new URL(url, root).toString();
  await page.goto(target, {waitUntil: 'load', timeout: 30000});
}

// Signs the capture browser into Mycellios Dev, so the recording opens on the
// seeded workspace instead of a sign-in form.
async function signIn(context, origin, account) {
  const response = await context.request.post(`${origin}/api/auth/sign-in/email`, {
    headers: {origin}, data: account, maxRedirects: 0,
  });
  if (!response.ok()) throw new Error(`Mycellios Dev sign-in failed (${response.status()})`);
}

export async function captureScreenplay(screenplay, options = {}) {
  const outDir = path.resolve(options.outDir);
  const framesDir = path.join(outDir, 'frames');
  await ensureDir(framesDir);
  await stageAssets(outDir);

  let host = null;
  const base = options.base || screenplay.base;
  if (!base) throw new Error('screenplay has no base URL; pass --base or add "base"');
  if (options.serve) {
    host = await serveDirectory(options.serve);
  }
  const baseUrl = host ? host.origin + (base.startsWith('/') ? base : '/' + base) : base;
  const baseOrigin = new URL(baseUrl).origin;

  const world = {width: screenplay.viewport.width, height: screenplay.viewport.height};
  const chromium = await loadChromium();
  const browser = await chromium.launch({headless: true});
  const captured = [];
  let frameIndex = 0;

  try {
    const context = await browser.newContext({
      viewport: {width: world.width, height: world.height},
      deviceScaleFactor: screenplay.deviceScaleFactor,
      reducedMotion: 'no-preference',
    });
    // Privacy: captures stay on the loopback host. Any third-party request is
    // aborted before it can leak account data into a still.
    await context.route('**/*', (route) => {
      const origin = new URL(route.request().url()).origin;
      return origin === baseOrigin ? route.continue() : route.abort();
    });
    if (options.account) await signIn(context, baseOrigin, options.account);
    // Screenplay-owned page state (dismissed prompts, chosen language) is set
    // before any app script runs, so first-run cards never reach a frame.
    if (Object.keys(screenplay.storage).length) {
      await context.addInitScript((entries) => {
        for (const [key, value] of entries) localStorage.setItem(key, value);
      }, Object.entries(screenplay.storage));
    }
    // A controllable clock lets motion scenes step time frame by frame. Still
    // scenes leave it running at normal speed.
    await context.clock.install();
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    const fps = options.fps ?? screenplay.fps;
    const voiceClips = await synthesizeVoiceovers(screenplay, {outDir, voice: options.voice});
    let pointer = null;

    for (let index = 0; index < screenplay.scenes.length; index++) {
      const scene = screenplay.scenes[index];
      const clip = voiceClips?.[index] ?? null;
      const voiceStartMs = 240;
      const minSceneMs = clip ? voiceStartMs + clip.durationMs + 420 : 0;
      const data = {
        index,
        url: scene.url ?? null,
        caption: scene.caption ?? null,
        click: scene.click,
        highlight: scene.highlight,
        durationMs: Math.round(Math.max(scene.durationMs, minSceneMs)),
        zoom: scene.zoom ?? null,
        focus: null,
        cursor: null,
        frame: null,
        compare: null,
        voice: clip ? {file: clip.relativeFile, startMs: voiceStartMs, durationMs: clip.durationMs, text: clip.text} : null,
      };

      if (scene.compare) {
        const shots = {};
        for (const side of ['before', 'after']) {
          const sideShot = scene.compare[side];
          if (sideShot.url) await navigate(page, baseUrl, sideShot.url);
          await runActions(page, sideShot.actions ?? []);
          await settle(page, scene.settleMs);
          const file = `scene-${pad(index)}-${side}.png`;
          await page.screenshot({path: path.join(framesDir, file), type: 'png'});
          shots[side] = `frames/${file}`;
          frameIndex++;
        }
        data.compare = {
          left: shots.before,
          right: shots.after,
          leftLabel: scene.compare.leftLabel,
          rightLabel: scene.compare.rightLabel,
        };
        captured.push(data);
        continue;
      }

      if (scene.motion) {
        if (scene.url) await navigate(page, baseUrl, scene.url);
        await settle(page, scene.settleMs);
        const leadMs = 650;
        const tailMs = 250;
        const minClipMs = clip ? Math.max(0, minSceneMs - leadMs - tailMs) : 0;
        const focusBefore = await measureRect(page, scene.focus, world);
        const motionClip = await captureMotionScene(page, scene, {
          fps, world, framesDir, sceneIndex: index, quality: 92, pointer, minClipMs,
        });
        pointer = motionClip.pointer;
        // Measure focus after actions finish so dynamically revealed panels are
        // captured, falling back to the pre-action box if it closed.
        data.focus = (await measureRect(page, scene.focus, world)) ?? focusBefore;
        const clipMs = (motionClip.frames.length / fps) * 1000;
        data.durationMs = Math.round(Math.max(scene.durationMs, minSceneMs, leadMs + clipMs + tailMs));
        data.click = false;
        data.cursor = null;
        data.motion = {
          fps,
          leadMs,
          frames: motionClip.frames,
          cursor: motionClip.cursor,
          events: motionClip.events,
          follow: scene.follow ?? null,
        };
        data.frame = motionClip.frames[motionClip.frames.length - 1];
        data.firstFrame = motionClip.frames[0];
        frameIndex += motionClip.frames.length;
        captured.push(data);
        continue;
      }

      if (scene.url) await navigate(page, baseUrl, scene.url);
      await runActions(page, scene.actions);
      await settle(page, scene.settleMs);

      const focus = await measureRect(page, scene.focus, world);
      data.focus = focus;
      if (scene.cursor !== undefined) {
        data.cursor = await measurePoint(page, scene.cursor, world);
      } else if (scene.click && focus) {
        data.cursor = center(focus);
      }

      const file = `scene-${pad(index)}.png`;
      await page.screenshot({path: path.join(framesDir, file), type: 'png'});
      data.frame = `frames/${file}`;
      frameIndex++;
      captured.push(data);
    }

    const stageData = {
      title: screenplay.title,
      subtitle: screenplay.subtitle ?? null,
      tagline: screenplay.tagline ?? null,
      brand: screenplay.brand,
      pointer: screenplay.pointer,
      world,
      introMs: screenplay.introMs,
      outroMs: screenplay.outroMs,
      scenes: captured,
    };
    await writeFile(path.join(outDir, 'stage-data.json'), JSON.stringify(stageData, null, 2));
    // Ship the stage next to the data so render.mjs can serve the folder as-is.
    await copyFile(path.join(here, 'stage.html'), path.join(outDir, 'stage.html'));
    return {outDir, stageData, frameCount: frameIndex};
  } finally {
    await browser.close();
    await host?.close();
  }
}
