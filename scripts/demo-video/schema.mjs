// Screenplay schema for the deterministic PR demo-video pipeline.
// A screenplay is a small, reviewable script: it describes what to open,
// what to click, which region to focus and what to caption. Rendering is a
// pure function of the captured stills, so nothing on screen is simulated.
import {z} from 'zod';

const point = z.object({x: z.number(), y: z.number()});
const rect = z.object({x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive()});
const target = z.union([z.string().min(1), point]);

// In motion scenes `ms` sets how long the pointer/scroll travels, `after`
// how long the shot holds once the action lands, and `focus` overrides where
// the camera aims after that action completes. Still scenes ignore them.
const timing = {ms: z.number().positive().optional(), after: z.number().nonnegative().optional(), focus: target.optional()};

const action = z.union([
  z.object({click: z.string().min(1), ...timing}),
  z.object({hover: z.string().min(1), ...timing}),
  z.object({move: target, ...timing}),
  z.object({scroll: z.union([z.number(), z.string().min(1)]), ...timing}),
  z.object({
    type: z.object({
      selector: z.string().min(1),
      text: z.string(),
      submit: z.boolean().optional(),
      replace: z.boolean().optional(),
    }),
    ...timing,
  }),
  z.object({press: z.string().min(1), selector: z.string().min(1).optional(), ...timing}),
  z.object({wait: z.number().nonnegative()}),
]);

const shot = z.object({
  url: z.string().optional(),
  actions: z.array(action).default([]),
});

const compare = z.object({
  before: shot,
  after: shot,
  leftLabel: z.string().default('Before'),
  rightLabel: z.string().default('After'),
});

const scene = z.object({
  caption: z.string().optional(),
  voiceover: z.union([z.string().min(1), z.literal(false)]).optional(),
  url: z.string().optional(),
  actions: z.array(action).default([]),
  // Focus drives the camera zoom + highlight ring. Either a selector (captured
  // after actions) or an explicit viewport-space rectangle in CSS pixels.
  focus: z.union([z.string().min(1), rect]).optional(),
  // The synthetic pointer rests/clicks here. Selector, point, or focus center.
  cursor: target.optional(),
  click: z.boolean().default(false),
  highlight: z.boolean().default(true),
  durationMs: z.number().positive().default(4200),
  settleMs: z.number().nonnegative().default(320),
  zoom: z.number().min(1).max(4).optional(),
  compare: compare.optional(),
  // Real motion: record the actions as they happen (pointer travel, typing,
  // scrolling, the app's own transitions) instead of a single still.
  motion: z.boolean().default(false),
  // Motion only: the camera tracks the pointer at this zoom (Screen Studio
  // style). Without it the camera frames `focus`, or the whole window.
  follow: z.number().min(1).max(3).optional(),
  leadInMs: z.number().nonnegative().optional(),
  holdMs: z.number().nonnegative().optional(),
});

const brand = z.object({
  background: z.string().default('#0e1712'),
  panel: z.string().default('rgba(238,233,226,0.06)'),
  text: z.string().default('#eee9e2'),
  muted: z.string().default('#b9c2b6'),
  accent: z.string().default('#d9b98c'),
  line: z.string().default('rgba(238,233,226,0.16)'),
}).default({});

export const screenplaySchema = z.object({
  title: z.string().min(1),
  // localStorage entries set on the app origin before every page load.
  storage: z.record(z.string(), z.string()).default({}),
  // How the pointer is drawn: a desktop arrow, or a fingertip dot for screenplays
  // recorded in a phone-sized viewport.
  pointer: z.enum(['arrow', 'touch']).default('arrow'),
  subtitle: z.string().optional(),
  tagline: z.string().optional(),
  base: z.string().optional(),
  voice: z.union([
    z.boolean(),
    z.object({
      enabled: z.boolean().default(true),
      lang: z.enum(['en', 'es']).default('en'),
      sid: z.number().int().min(0).default(0),
      speed: z.number().min(0.5).max(2).default(1.04),
      // Spoken respellings for words the voice misreads, e.g. {"Mico": "Meeko"}.
      // Whole words only; captions keep the written form.
      pronounce: z.record(z.string().min(1), z.string().min(1)).default({}),
    }),
  ]).default(false),
  brand,
  viewport: z.object({
    width: z.number().int().positive().default(1440),
    height: z.number().int().positive().default(810),
  }).default({}),
  deviceScaleFactor: z.number().positive().default(2),
  introMs: z.number().nonnegative().default(1500),
  outroMs: z.number().nonnegative().default(1800),
  fps: z.number().int().positive().default(30),
  scenes: z.array(scene).min(1),
});

export function parseScreenplay(value) {
  const parsed = screenplaySchema.parse(value);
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
