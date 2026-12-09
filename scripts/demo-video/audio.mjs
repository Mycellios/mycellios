// Original, license-free sound design generated from the same timeline as the
// picture: a quiet warm drone, a soft whoosh on scene changes and a gentle
// click where the cursor presses. No external assets, no third-party music.
import {writeFile} from 'node:fs/promises';
import path from 'node:path';

const SR = 48000;

function writeWav(file, left, right) {
  const n = left.length;
  const data = Buffer.alloc(44 + n * 4);
  data.write('RIFF', 0);
  data.writeUInt32LE(36 + n * 4, 4);
  data.write('WAVE', 8);
  data.write('fmt ', 12);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(2, 22);
  data.writeUInt32LE(SR, 24);
  data.writeUInt32LE(SR * 4, 28);
  data.writeUInt16LE(4, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(n * 4, 40);
  const clamp = (v) => Math.max(-1, Math.min(1, v));
  for (let i = 0; i < n; i++) {
    data.writeInt16LE(Math.round(clamp(left[i]) * 32767), 44 + i * 4);
    data.writeInt16LE(Math.round(clamp(right[i]) * 32767), 46 + i * 4);
  }
  return writeFile(file, data);
}

// Seeded noise keeps the soundtrack identical between renders.
function seeded(seed) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13; x >>>= 0;
    x ^= x >> 17;
    x ^= x << 5; x >>>= 0;
    return x / 4294967296;
  };
}
const random = seeded(0x5eed1234);

const smooth = (a, b, v) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a || 1)));
  return t * t * (3 - 2 * t);
};

function sceneTimes(stageData) {
  const times = [];
  let acc = stageData.introMs;
  for (const scene of stageData.scenes) {
    const clicks = [];
    const keys = [];
    if (scene.motion) {
      const base = acc + scene.motion.leadMs;
      for (const e of scene.motion.events) {
        if (e.type === 'click') clicks.push(base + e.ms);
        else if (e.type === 'key') keys.push(base + e.ms);
      }
    } else if (scene.click) {
      clicks.push(acc + scene.durationMs * 0.31);
    }
    times.push({start: acc, end: acc + scene.durationMs, clicks, keys});
    acc += scene.durationMs;
  }
  return {times, introEnd: stageData.introMs, outroStart: acc, totalMs: acc + stageData.outroMs};
}

export async function renderAudio(outDir, stageData) {
  const {times, introEnd, outroStart, totalMs} = sceneTimes(stageData);
  const n = Math.max(1, Math.round((totalMs / 1000) * SR));
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const totalSec = totalMs / 1000;

  // Warm drone: A minor drifting to F major, very quiet, wide and slow.
  const A = [110, 164.81, 220, 261.63, 329.63];
  const F = [87.31, 130.81, 174.61, 220, 261.63];
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const fade = smooth(0, 1.6, t) * (1 - smooth(totalSec - 2.4, totalSec - 0.2, t));
    const morph = smooth(totalSec * 0.32, totalSec * 0.78, t);
    const lfo = 0.85 + 0.15 * Math.sin(2 * Math.PI * 0.07 * t + 0.4);
    let l = 0, r = 0;
    for (let v = 0; v < A.length; v++) {
      const f = A[v] * (1 - morph) + F[v] * morph;
      const det = 0.0016 * (v - 2);
      l += Math.sin(2 * Math.PI * (f - det) * t) * (1 - v * 0.09);
      r += Math.sin(2 * Math.PI * (f + det) * t + 0.6) * (1 - v * 0.09);
    }
    const sub = Math.sin(2 * Math.PI * 55 * t);
    const amp = 0.026 * fade * lfo;
    left[i] += (l / A.length + sub * 0.35) * amp;
    right[i] += (r / A.length + sub * 0.35) * amp;
  }

  // Airy room noise (filtered), barely audible.
  let lpL = 0, lpR = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const fade = smooth(0, 1.5, t) * (1 - smooth(totalSec - 2, totalSec - 0.1, t));
    lpL += 0.02 * ((random() * 2 - 1) - lpL);
    lpR += 0.02 * ((random() * 2 - 1) - lpR);
    left[i] += lpL * 0.012 * fade;
    right[i] += lpR * 0.012 * fade;
  }

  // Soft whoosh on each cut.
  const cuts = [introEnd, ...times.slice(1).map((s) => s.start), outroStart];
  for (const cut of cuts) {
    const start = (cut / 1000) * SR;
    const len = Math.round(0.45 * SR);
    let lp = 0;
    for (let k = 0; k < len; k++) {
      const idx = Math.round(start + k - 0.12 * SR);
      if (idx < 0 || idx >= n) continue;
      const env = Math.sin(Math.PI * (k / len)) ** 2;
      lp += 0.08 * ((random() * 2 - 1) - lp);
      const v = lp * env * 0.05;
      left[idx] += v;
      right[idx] += v * 0.92;
    }
  }

  // Gentle click where the pointer presses.
  for (const scene of times) for (const click of scene.clicks) {
    const start = (click / 1000) * SR;
    const len = Math.round(0.09 * SR);
    for (let k = 0; k < len; k++) {
      const idx = Math.round(start + k);
      if (idx < 0 || idx >= n) continue;
      const dt = k / SR;
      const env = Math.exp(-dt * 55);
      const tone = Math.sin(2 * Math.PI * 1450 * dt) * 0.16 + Math.sin(2 * Math.PI * 720 * dt) * 0.07;
      const tick = (random() * 2 - 1) * Math.exp(-dt * 160) * 0.04;
      const v = (tone + tick) * env;
      left[idx] += v;
      right[idx] += v * 0.96;
    }
  }

  // Typing: short, soft, slightly varied key ticks, panned a touch per key.
  for (const scene of times) for (const key of scene.keys) {
    const start = (key / 1000) * SR;
    const len = Math.round(0.05 * SR);
    const pitch = 2100 + random() * 700;
    const level = 0.045 + random() * 0.02;
    const pan = (random() - 0.5) * 0.3;
    for (let k = 0; k < len; k++) {
      const idx = Math.round(start + k);
      if (idx < 0 || idx >= n) continue;
      const dt = k / SR;
      const v = ((random() * 2 - 1) * Math.exp(-dt * 260) * 0.6 + Math.sin(2 * Math.PI * pitch * dt) * Math.exp(-dt * 120) * 0.4) * level;
      left[idx] += v * (1 - pan);
      right[idx] += v * (1 + pan);
    }
  }

  // Soft limit and peak-normalise to a comfortable -3 dBFS.
  let peak = 0;
  for (let i = 0; i < n; i++) {
    left[i] = Math.tanh(left[i] * 1.15);
    right[i] = Math.tanh(right[i] * 1.15);
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  }
  const gain = peak > 0 ? 0.7 / peak : 1;
  for (let i = 0; i < n; i++) { left[i] *= gain; right[i] *= gain; }

  const file = path.join(outDir, 'audio.wav');
  await writeWav(file, left, right);
  return {file, seconds: totalSec};
}
