// Deterministic capture pass: drive the app in an isolated Chromium, take a
// crisp 2x still at each screenplay scene, and record where the camera should
// focus and where the synthetic cursor rests. No video is recorded here; the
// stage renders motion from these stills so output is reproducible and small.
import {writeFile, copyFile} from 'node:fs/promises';
import path from 'node:path';
import {CHROMIUM_ARGS, chromiumSandbox, ensureDir, here, loadChromium, serveDirectory, stageAssets, UserError} from './lib.mjs';

// Longest finished video a screenplay may produce, intro and outro included.
export const MAX_VIDEO_MS = 180000;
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
  // Fonts and images get a bounded wait; a response that never ends must not
  // pin a render worker. The bound lives on our side: the page could stop
  // its own timers.
  let timer;
  const waited = page.evaluate(() => Promise.race([new Promise((resolve) => setTimeout(resolve, 8000)), (async () => {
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
  })()]));
  waited.catch(() => {});
  await Promise.race([waited, new Promise((resolve) => (timer = setTimeout(resolve, 8500)))]).finally(() => clearTimeout(timer));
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
  let box = await locator.boundingBox({timeout: 8000}).catch(() => {
    // Selectors come from screenplay authors; name the one that is missing.
    throw new UserError(`could not find "${target}" on the page`);
  });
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

// Scene URLs resolve against the recorded site and must stay on it: no other
// origin and never file:, chrome: or other local schemes.
export function resolveSceneUrl(base, url) {
  const root = new URL(base);
  // A base without a trailing slash still names a folder ("/app" + "page"
  // opens "/app/page"), unless it carries a query or fragment.
  if (!root.pathname.endsWith('/') && !root.search && !root.hash) root.pathname += '/';
  let target;
  try {
    target = new URL(url, root);
  } catch {
    throw new UserError(`scene url is not valid: ${url}`);
  }
  if ((target.protocol !== 'http:' && target.protocol !== 'https:') || target.origin !== root.origin) {
    throw new UserError('scene urls must stay on the recorded site');
  }
  return target.href;
}

async function navigate(page, base, url) {
  await page.goto(resolveSceneUrl(base, url), {waitUntil: 'load', timeout: 30000});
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
  // A service run routes every browser connection through its egress guard.
  // Chromium bypasses proxies for loopback unless told otherwise, and QUIC and
  // WebRTC could leave outside the proxy, so those paths are closed.
  const browser = await chromium.launch({
    headless: true,
    chromiumSandbox: chromiumSandbox(),
    args: [
      ...CHROMIUM_ARGS,
      ...(options.proxy ? [
        '--proxy-bypass-list=<-loopback>', '--disable-quic',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--webrtc-ip-handling-policy=disable_non_proxied_udp',
        // No local DNS at all: names are resolved only by the egress proxy.
        '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', '--dns-prefetch-disable',
        '--disable-features=DnsOverHttps,NetworkPrediction',
      ] : []),
    ],
    ...(options.proxy ? {proxy: {server: options.proxy, bypass: '<-loopback>'}} : {}),
  });
  const captured = [];
  let frameIndex = 0;

  try {
    const context = await browser.newContext({
      viewport: {width: world.width, height: world.height},
      deviceScaleFactor: screenplay.deviceScaleFactor,
      reducedMotion: 'no-preference',
      // A service worker would issue requests outside the routing below.
      serviceWorkers: 'block',
    });
    // Privacy: by default captures stay on the app's own origin, so a third-party
    // request cannot leak page data or put foreign content into a still.
    if (!screenplay.allowThirdParty) {
      await context.route('**/*', (route) => {
        const url = new URL(route.request().url());
        return url.origin === baseOrigin || url.protocol === 'data:' || url.protocol === 'blob:' ? route.continue() : route.abort();
      });
    }
    // CLI-only extension point (never set by the render service, whose job
    // runner passes no such option and whose request body has no such field):
    // lets a local caller prepare the context, e.g. sign in to a dev stack.
    if (options.prepareContext) await options.prepareContext(context, baseOrigin);
    // Screenplay-owned page state (dismissed prompts, chosen language) is set
    // before any app script runs, so first-run cards never reach a frame.
    if (Object.keys(screenplay.storage).length) {
      // Only the recorded site's own frames get these values.
      await context.addInitScript(([origin, entries]) => {
        if (location.origin !== origin) return;
        try {
          for (const [key, value] of entries) localStorage.setItem(key, value);
        } catch {}
      }, [baseOrigin, Object.entries(screenplay.storage)]);
    }
    // A controllable clock lets motion scenes step time frame by frame. Still
    // scenes leave it running at normal speed.
    await context.clock.install();
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    const fps = options.fps ?? screenplay.fps;
    // A caller may pin a shorter ceiling (the duration it quoted and priced). Going over it fails the
    // job here, after capture and speech but before the expensive render.
    const quoted = Number.isFinite(options.maxDurationMs) ? Math.min(MAX_VIDEO_MS, options.maxDurationMs) : null;
    const limitMs = quoted ?? MAX_VIDEO_MS;
    const tooLong = () => new UserError(quoted !== null && quoted < MAX_VIDEO_MS ? 'the recording ran longer than quoted' : `the video would be longer than ${MAX_VIDEO_MS / 1000} s`);
    const budget = {seconds: limitMs / 1000, frames: Math.ceil((limitMs / 1000) * fps), error: tooLong};
    const voiceClips = await synthesizeVoiceovers(screenplay, {outDir, voice: options.voice});
    {
      // Speech alone fixes a floor for every scene: fail before opening a single page when it exceeds the bound.
      const floorMs = screenplay.introMs + screenplay.outroMs + screenplay.scenes.reduce((sum, scene, i) => {
        const clip = voiceClips?.[i];
        return sum + Math.max(scene.durationMs, clip ? 240 + clip.durationMs + 420 : 0);
      }, 0);
      if (floorMs > limitMs) throw tooLong();
    }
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
          fps, world, framesDir, sceneIndex: index, quality: 92, pointer, minClipMs, budget,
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

    const totalMs = screenplay.introMs + screenplay.outroMs + captured.reduce((sum, scene) => sum + scene.durationMs, 0);
    if (totalMs > limitMs) throw tooLong();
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
