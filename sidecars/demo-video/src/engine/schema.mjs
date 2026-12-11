// Screenplay schema for the deterministic demo-video pipeline.
// A screenplay is a small, reviewable script: it describes what to open,
// what to click, which region to focus and what to caption. Rendering is a
// pure function of the captured stills, so nothing on screen is simulated.
import {z} from 'zod';

// Hard bounds keep one screenplay from monopolizing a shared render worker.
export const LIMITS = Object.freeze({
  scenes: 16,
  actionsPerScene: 24,
  textChars: 2000,
  selectorChars: 500,
  coordinate: 10000,
  waitMs: 15000,
  sceneMs: 30000,
  storageEntries: 32,
});
const text = (max = LIMITS.textChars) => z.string().max(max);
const selector = z.string().min(1).max(LIMITS.selectorChars);
const coord = z.number().finite().min(-LIMITS.coordinate).max(LIMITS.coordinate);
const ms = (max = LIMITS.sceneMs) => z.number().finite().nonnegative().max(max);
// Only literal colors: brand values become CSS custom properties.
const color = z.string().max(64).regex(/^(#[0-9a-fA-F]{3,8}|rgba?\(\s*[0-9.\s,%]+\))$/, 'use a hex or rgb()/rgba() color');

const point = z.object({x: coord, y: coord});
const rect = z.object({x: coord, y: coord, w: coord.positive(), h: coord.positive()});
const target = z.union([selector, point]);

// In motion scenes `ms` sets how long the pointer/scroll travels, `after`
// how long the shot holds once the action lands, and `focus` overrides where
// the camera aims after that action completes. Still scenes ignore them.
const timing = {ms: ms(LIMITS.waitMs).positive().optional(), after: ms(LIMITS.waitMs).optional(), focus: target.optional()};

const action = z.union([
  z.object({click: selector, ...timing}),
  z.object({hover: selector, ...timing}),
  z.object({move: target, ...timing}),
  z.object({scroll: z.union([coord, selector]), ...timing}),
  z.object({
    type: z.object({
      selector,
      text: text(),
      submit: z.boolean().optional(),
      replace: z.boolean().optional(),
    }),
    ...timing,
  }),
  z.object({press: z.string().min(1).max(40), selector: selector.optional(), ...timing}),
  z.object({wait: ms(LIMITS.waitMs)}),
]);

const actions = z.array(action).max(LIMITS.actionsPerScene).default([]);

const shot = z.object({
  url: text().optional(),
  actions,
});

const compare = z.object({
  before: shot,
  after: shot,
  leftLabel: text(60).default('Before'),
  rightLabel: text(60).default('After'),
});

const scene = z.object({
  caption: text(300).optional(),
  voiceover: z.union([text(600).min(1), z.literal(false)]).optional(),
  url: text().optional(),
  actions,
  // Focus drives the camera zoom + highlight ring. Either a selector (captured
  // after actions) or an explicit viewport-space rectangle in CSS pixels.
  focus: z.union([selector, rect]).optional(),
  // The synthetic pointer rests/clicks here. Selector, point, or focus center.
  cursor: target.optional(),
  click: z.boolean().default(false),
  highlight: z.boolean().default(true),
  durationMs: ms().positive().default(4200),
  settleMs: ms(LIMITS.waitMs).default(320),
  zoom: z.number().min(1).max(4).optional(),
  compare: compare.optional(),
  // Real motion: record the actions as they happen (pointer travel, typing,
  // scrolling, the app's own transitions) instead of a single still.
  motion: z.boolean().default(false),
  // Motion only: the camera tracks the pointer at this zoom (Screen Studio
  // style). Without it the camera frames `focus`, or the whole window.
  follow: z.number().min(1).max(3).optional(),
  leadInMs: ms(LIMITS.waitMs).optional(),
  holdMs: ms(LIMITS.waitMs).optional(),
});

const brand = z.object({
  // Shown as the watermark, intro eyebrow and end-card footer. Omit to hide.
  name: text(40).optional(),
  background: color.default('#0e1712'),
  panel: color.default('rgba(238,233,226,0.06)'),
  text: color.default('#eee9e2'),
  muted: color.default('#b9c2b6'),
  accent: color.default('#d9b98c'),
  line: color.default('rgba(238,233,226,0.16)'),
}).default({});

export const screenplaySchema = z.object({
  title: text(120).min(1),
  // localStorage entries set on the app origin before every page load.
  storage: z.record(text(200), text()).refine((v) => Object.keys(v).length <= LIMITS.storageEntries, `at most ${LIMITS.storageEntries} storage entries`).default({}),
  // How the pointer is drawn: a desktop arrow, or a fingertip dot for screenplays
  // recorded in a phone-sized viewport.
  pointer: z.enum(['arrow', 'touch']).default('arrow'),
  // Let the page load from other origins (CDNs, fonts). Off by default.
  allowThirdParty: z.boolean().default(false),
  subtitle: text(200).optional(),
  tagline: text(200).optional(),
  base: text().optional(),
  voice: z.union([
    z.boolean(),
    z.object({
      enabled: z.boolean().default(true),
      lang: z.enum(['en', 'es']).default('en'),
      sid: z.number().int().min(0).max(9).default(0),
      speed: z.number().min(0.5).max(2).default(1.04),
      // Spoken respellings for words the voice misreads, e.g. {"Mico": "Meeko"}.
      // Whole words only; captions keep the written form.
      pronounce: z.record(text(60).min(1), text(120).min(1)).refine((v) => Object.keys(v).length <= 64, 'at most 64 respellings').default({}),
    }),
  ]).default(false),
  brand,
  viewport: z.object({
    width: z.number().int().min(320).max(2560).default(1440),
    height: z.number().int().min(320).max(2560).default(810),
  }).default({}),
  deviceScaleFactor: z.number().min(1).max(3).default(2),
  introMs: ms(10000).default(1500),
  outroMs: ms(10000).default(1800),
  fps: z.number().int().min(12).max(60).default(30),
  scenes: z.array(scene).min(1).max(LIMITS.scenes),
});

export function parseScreenplay(value) {
  const parsed = screenplaySchema.parse(value);
  // Bound the captured pixels (viewport x scale), not just each number.
  const {width, height} = parsed.viewport;
  if (width * height * parsed.deviceScaleFactor ** 2 > 2560 * 1600 * 4) {
    throw new z.ZodError([{code: 'custom', path: ['deviceScaleFactor'], message: 'viewport x deviceScaleFactor is too large', input: parsed.deviceScaleFactor}]);
  }
  if (parsed.scenes.length === 0) throw new Error('screenplay requires at least one scene');
  return parsed;
}

// Slug used for the default output folder.
export function slugify(value) {
  return value
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'demo';
}
