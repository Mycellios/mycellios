// Real-motion capture: drive the app with genuine pointer, keyboard and scroll
// input while the page's clock is frozen, then advance time one frame at a
// time. JS timers, requestAnimationFrame and CSS/Web animations all follow the
// virtual clock, so every frame is exact and two runs produce the same pixels.
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {UserError} from './lib.mjs';

const pad5 = (n) => String(n).padStart(5, '0');
const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOutQuart = (t) => 1 - Math.pow(1 - t, 4);

// Small seeded PRNG so "human" timing is varied but reproducible.
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

// Injected once per page: freezes every running animation against a virtual
// timeline and draws a deterministic caret (the native one blinks on wall time).
const PAGE_HELPER = `(() => {
  if (window.__dvMotion) return;
  const born = new Map();
  let done = new WeakSet();
  let elapsed = 0;
  let lastKey = -1e9;
  let caret = null;
  const mirror = document.createElement('span');
  function ensureCaret() {
    if (caret && caret.isConnected) return caret;
    caret = document.createElement('div');
    caret.setAttribute('data-demo-caret', '');
    caret.style.cssText = 'position:fixed;width:2px;pointer-events:none;z-index:2147483647;border-radius:1px;display:none;';
    document.documentElement.appendChild(caret);
    return caret;
  }
  function caretFor(el) {
    const c = ensureCaret();
    const isField = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && !el.readOnly;
    if (!isField) { c.style.display = 'none'; return null; }
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    mirror.style.cssText = 'position:fixed;visibility:hidden;white-space:pre;left:-9999px;top:0;';
    mirror.style.font = cs.font;
    mirror.style.letterSpacing = cs.letterSpacing;
    const pos = typeof el.selectionEnd === 'number' ? el.selectionEnd : el.value.length;
    mirror.textContent = el.value.slice(0, pos);
    document.documentElement.appendChild(mirror);
    const textW = mirror.getBoundingClientRect().width;
    mirror.remove();
    const padL = parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth);
    const lineH = Math.min(r.height - 8, parseFloat(cs.fontSize) * 1.25);
    const x = r.left + padL + textW - el.scrollLeft;
    c.style.left = Math.min(x, r.right - parseFloat(cs.paddingRight) - 2) + 'px';
    c.style.top = (r.top + (r.height - lineH) / 2) + 'px';
    c.style.height = lineH + 'px';
    c.style.background = cs.caretColor && cs.caretColor !== 'auto' ? cs.caretColor : cs.color;
    // Solid while typing, then a calm 1.06 s blink on the virtual clock.
    const idle = elapsed - lastKey;
    const on = idle < 500 || Math.floor((idle - 500) / 530) % 2 === 1;
    c.style.display = on ? 'block' : 'none';
    // Where the eye goes while typing: the caret, for a recent keystroke only.
    return idle < 1200 ? {x: parseFloat(c.style.left), y: r.top + r.height / 2} : null;
  }
  window.__dvMotion = {
    begin() {
      if (!document.getElementById('__dvNoCaret')) {
        const style = document.createElement('style');
        style.id = '__dvNoCaret';
        style.textContent = '*{caret-color:transparent!important}';
        document.documentElement.appendChild(style);
      }
      elapsed = 0;
      lastKey = -1e9;
      born.clear();
      done = new WeakSet();
      for (const a of document.getAnimations()) born.set(a, -(a.currentTime || 0));
      this.step(0);
    },
    markKey() { lastKey = elapsed; },
    step(ms) {
      elapsed += ms;
      for (const a of document.getAnimations()) {
        if (!born.has(a)) born.set(a, elapsed);
        if (done.has(a) || !a.playbackRate) continue;
        try {
          const t = (elapsed - born.get(a)) * a.playbackRate;
          const end = a.effect?.getComputedTiming?.().endTime;
          // A paused animation never reports "finished", even past its end, so
          // code that awaits it (exit animations before a popover or sheet
          // unmounts) would wait forever. Finish it at its boundary (the end, or
          // the start when it plays backward) instead of seeking past it.
          if (Number.isFinite(end) && (a.playbackRate > 0 ? t >= end : t <= 0)) { a.finish(); done.add(a); continue; }
          a.pause();
          a.currentTime = t;
        } catch {}
      }
      return caretFor(document.activeElement);
    },
    end() {
      for (const a of born.keys()) { try { if (a.playState === 'paused') a.play(); } catch {} }
      born.clear();
      if (caret) caret.style.display = 'none';
      document.getElementById('__dvNoCaret')?.remove();
    },
    scrollY() { return window.scrollY; },
    maxScroll() { return Math.max(0, document.documentElement.scrollHeight - innerHeight); },
  };
})();`;

async function boxOf(page, selector) {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new UserError(`motion target not visible: ${selector}`);
  return box;
}

async function pointOf(page, target) {
  if (typeof target === 'object') return {x: target.x, y: target.y};
  const box = await boxOf(page, target);
  return {x: box.x + box.width / 2, y: box.y + box.height / 2};
}

// A gentle arc instead of a ruler-straight line, the way a hand moves a mouse.
function arcPoint(a, b, t, bend) {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const cx = mx - (dy / len) * len * bend;
  const cy = my + (dx / len) * len * bend;
  const u = 1 - t;
  return {x: u * u * a.x + 2 * u * t * cx + t * t * b.x, y: u * u * a.y + 2 * u * t * cy + t * t * b.y};
}

export async function captureMotionScene(page, scene, ctx) {
  const {fps, world, framesDir, sceneIndex, quality} = ctx;
  const frameMs = 1000 / fps;
  const random = rng(0x9e3779b1 ^ (sceneIndex + 1) * 2654435761);
  const frames = [];
  const cursor = [];
  const events = [];
  let down = false;
  let moving = false;
  let look = null;
  let lastPointerMoveMs = 0;
  let activeFocusSelector = scene.focus ?? null;
  let focusPoint = null;
  // Enter from just below-right of the first target, like a hand arriving.
  let pointer = ctx.pointer;
  if (!pointer) {
    const first = scene.actions.find((a) => !('wait' in a) && !('press' in a));
    const aim = first && (first.click ?? first.hover ?? first.move ?? first.type?.selector);
    const at = aim && typeof first.scroll === 'undefined' ? await pointOf(page, aim).catch(() => null) : null;
    pointer = at
      ? {x: Math.min(world.width - 8, at.x + 170), y: Math.min(world.height - 8, at.y + 110)}
      : {x: world.width * 0.62, y: world.height * 0.7};
  }
  // Direct DevTools capture is several times faster than page.screenshot.
  const cdp = await page.context().newCDPSession(page);

  await page.evaluate(PAGE_HELPER);
  const now = await page.evaluate(() => Date.now());
  // A small jump ahead: wall time keeps moving until the pause lands.
  await page.clock.pauseAt(now + 400);
  await page.evaluate(() => window.__dvMotion.begin());
  await page.mouse.move(pointer.x, pointer.y);

  const elapsedMs = () => frames.length * frameMs;

  async function shoot() {
    const file = `scene-${String(sceneIndex).padStart(2, '0')}-m${pad5(frames.length)}.jpg`;
    const shot = await cdp.send('Page.captureScreenshot', {format: 'jpeg', quality, optimizeForSpeed: true});
    await writeFile(path.join(framesDir, file), Buffer.from(shot.data, 'base64'));
    frames.push(`frames/${file}`);
    const point = {x: Math.round(pointer.x * 10) / 10, y: Math.round(pointer.y * 10) / 10, d: down ? 1 : 0};
    // `l` is where the camera should look when it differs from the pointer.
    if (look) point.l = [Math.round(look.x), Math.round(look.y)];
    cursor.push(point);
  }

  async function tick() {
    // A shared budget caps how many frames one recording may capture.
    if (ctx.budget && --ctx.budget.frames < 0) throw ctx.budget.error?.() ?? new UserError(`the video would be longer than ${ctx.budget.seconds} s`);
    await shoot();
    await page.clock.runFor(frameMs);
    const caretLook = await page.evaluate((ms) => window.__dvMotion.step(ms), frameMs);
    if (!moving && caretLook) {
      look = caretLook;
    } else if (!moving && focusPoint && elapsedMs() - lastPointerMoveMs >= 160) {
      look = focusPoint;
    } else {
      look = null;
    }
  }

  async function refreshFocus(selector) {
    if (selector !== undefined) activeFocusSelector = selector;
    if (!activeFocusSelector) {
      focusPoint = null;
      return;
    }
    focusPoint = await pointOf(page, activeFocusSelector).catch(() => null);
  }

  async function hold(ms) {
    const count = Math.max(0, Math.round(ms / frameMs));
    for (let i = 0; i < count; i++) {
      if (activeFocusSelector && !focusPoint && scene.actions.length > 0 && elapsedMs() - lastPointerMoveMs >= 160) {
        await refreshFocus();
      }
      await tick();
    }
  }

  async function moveTo(target, ms) {
    const to = await pointOf(page, target);
    const from = {...pointer};
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    if (dist < 1.5) return;
    const duration = ms ?? Math.min(1050, Math.max(420, 300 + dist * 0.75));
    const count = Math.max(2, Math.round(duration / frameMs));
    const bend = (random() - 0.5) * 0.18;
    moving = true;
    try {
      for (let i = 1; i <= count; i++) {
        const t = easeInOutCubic(i / count);
        pointer = arcPoint(from, to, t, bend);
        lastPointerMoveMs = elapsedMs();
        await page.mouse.move(pointer.x, pointer.y);
        await tick();
      }
      pointer = to;
      lastPointerMoveMs = elapsedMs();
      // The target was measured before the move. A drawer still sliding in or a
      // layout settling after the previous click moves it, and the press would
      // land on a neighbor. Re-aim, as a hand does, until the target holds still.
      if (typeof target === 'string') {
        for (let tries = 0; tries < 8; tries++) {
          const now = await pointOf(page, target);
          if (Math.hypot(now.x - pointer.x, now.y - pointer.y) < 1.5) break;
          const start = {...pointer};
          const steps = 6;
          for (let i = 1; i <= steps; i++) {
            pointer = arcPoint(start, now, easeInOutCubic(i / steps), 0);
            lastPointerMoveMs = elapsedMs();
            await page.mouse.move(pointer.x, pointer.y);
            await tick();
          }
          pointer = now;
        }
        const last = await pointOf(page, target);
        if (Math.hypot(last.x - pointer.x, last.y - pointer.y) >= 1.5) {
          process.stderr.write(`warning: ${target} kept moving; the pointer may rest off target\n`);
        }
      }
    } finally {
      moving = false;
    }
  }

  // Before pressing, make sure the target itself is under the pointer. A
  // tooltip opened on the way (or a popover still closing) can sit on top of
  // it, and a raw mouse press would land on that overlay. Dwell a few frames
  // for it to clear, then shift to a visible part of the target, the way a
  // person nudges the mouse. Fails loudly rather than record a missed click.
  async function waitUntilHittable(target, maxMs = 2000) {
    if (typeof target !== 'string') return;
    let handle = await page.locator(target).first().elementHandle();
    if (!handle) throw new UserError(`click target not found: ${target}`);
    try {
      for (let waited = 0; ;) {
        const hit = await handle.evaluate((el, [x, y, probe]) => {
          if (!el.isConnected) return {ok: false, detached: true};
          if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return {ok: false, top: 'nothing (the target is off-screen)'};
          const owns = (px, py) => { const top = document.elementFromPoint(px, py); return !!top && (top === el || el.contains(top)); };
          if (owns(x, y)) return {ok: true};
          const top = document.elementFromPoint(x, y);
          let free = null;
          if (probe) {
            const r = el.getBoundingClientRect();
            let best = Infinity;
            for (let i = 1; i <= 5; i++) for (let j = 1; j <= 5; j++) {
              const px = r.left + (r.width * i) / 6, py = r.top + (r.height * j) / 6;
              const d = Math.hypot(px - x, py - y);
              if (d < best && owns(px, py)) { best = d; free = {x: px, y: py}; }
            }
          }
          return {ok: false, free, top: top ? top.outerHTML.slice(0, 100) : 'nothing'};
        }, [pointer.x, pointer.y, waited >= 300]);
        if (hit.ok) return;
        if (hit.detached) {
          // The app re-rendered the target; aim at the new node instead.
          await handle.dispose();
          handle = await page.locator(target).first().elementHandle();
          if (!handle) throw new UserError(`click target disappeared: ${target}`);
          continue;
        }
        if (waited >= maxMs) throw new UserError(`click target ${target} stayed covered by ${hit.top}`);
        if (hit.free) {
          const start = {...pointer};
          for (let i = 1; i <= 6; i++) {
            pointer = arcPoint(start, hit.free, easeInOutCubic(i / 6), 0);
            lastPointerMoveMs = elapsedMs();
            await page.mouse.move(pointer.x, pointer.y);
            await tick();
            waited += frameMs;
          }
          pointer = hit.free;
          continue;
        }
        await tick();
        waited += frameMs;
      }
    } finally {
      await handle.dispose();
    }
  }

  async function press() {
    await hold(110);
    down = true;
    lastPointerMoveMs = elapsedMs();
    await page.mouse.down();
    events.push({type: 'click', ms: elapsedMs()});
    await tick();
    await tick();
    down = false;
    lastPointerMoveMs = elapsedMs();
    await page.mouse.up();
  }

  async function typeText(text) {
    for (const ch of Array.from(text)) {
      if (ch === '\n') await page.keyboard.press('Enter');
      else await page.keyboard.insertText(ch);
      await page.evaluate(() => window.__dvMotion.markKey());
      events.push({type: 'key', ms: elapsedMs()});
      let gap = 46 + random() * 64;
      if (ch === ' ') gap += 30 + random() * 40;
      if (/[,.!?;:]/.test(ch)) gap += 120 + random() * 80;
      await hold(Math.max(frameMs, gap));
    }
  }

  async function smoothScroll(to, ms) {
    const from = await page.evaluate(() => window.__dvMotion.scrollY());
    const max = await page.evaluate(() => window.__dvMotion.maxScroll());
    const target = Math.max(0, Math.min(max, to));
    if (Math.abs(target - from) < 1) return;
    const duration = ms ?? Math.min(1400, Math.max(650, Math.abs(target - from) * 1.1));
    const count = Math.max(2, Math.round(duration / frameMs));
    for (let i = 1; i <= count; i++) {
      const y = from + (target - from) * easeOutQuart(i / count);
      await page.evaluate((v) => window.scrollTo(0, v), y);
      if (i === 1) events.push({type: 'scroll', ms: elapsedMs()});
      await tick();
    }
  }

  if (scene.actions.length === 0 && activeFocusSelector) {
    await refreshFocus();
  }
  await hold(scene.leadInMs ?? 160);

  for (const action of scene.actions) {
    if ('move' in action || 'hover' in action) {
      await moveTo(action.move ?? action.hover, action.ms);
      await refreshFocus(action.focus);
      await hold(action.after ?? 140);
    } else if ('click' in action) {
      await moveTo(action.click, action.ms);
      await waitUntilHittable(action.click);
      await press();
      await refreshFocus(action.focus);
      await hold(action.after ?? 360);
    } else if ('type' in action) {
      const spec = action.type;
      await moveTo(spec.selector, action.ms);
      await waitUntilHittable(spec.selector);
      await press();
      await hold(140);
      const current = await page.locator(spec.selector).first().inputValue().catch(() => '');
      if (current && spec.replace !== false) {
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.press('Backspace');
        await page.evaluate(() => window.__dvMotion.markKey());
        events.push({type: 'key', ms: elapsedMs()});
        await hold(180);
      }
      await typeText(spec.text);
      if (spec.submit) {
        await hold(260);
        await page.keyboard.press('Enter');
        events.push({type: 'key', ms: elapsedMs()});
      }
      await refreshFocus(action.focus);
      await hold(action.after ?? 420);
    } else if ('scroll' in action) {
      let to;
      if (typeof action.scroll === 'number') {
        to = action.scroll;
      } else {
        const box = await boxOf(page, action.scroll);
        const y = await page.evaluate(() => window.scrollY);
        to = y + box.y - world.height * 0.22;
      }
      await smoothScroll(to, action.ms);
      await refreshFocus(action.focus);
      await hold(action.after ?? 260);
    } else if ('press' in action) {
      if (action.selector) await page.locator(action.selector).first().focus();
      await page.keyboard.press(action.press);
      events.push({type: 'key', ms: elapsedMs()});
      await refreshFocus(action.focus);
      await hold(action.after ?? 320);
    } else if ('wait' in action) {
      await hold(action.wait);
    }
  }

  await hold(scene.holdMs ?? 900);
  while (ctx.minClipMs && elapsedMs() < ctx.minClipMs) {
    await tick();
  }
  await shoot();

  await page.evaluate(() => window.__dvMotion.end());
  await page.clock.resume();
  await cdp.detach();

  return {frames, cursor, events, pointer};
}
