// Shared helpers: package paths, a tiny static file host, math easing,
// asset staging and the Playwright import.
import {createServer} from 'node:http';
import {readFile, stat, mkdir, copyFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';

export const here = path.dirname(fileURLToPath(import.meta.url));

export async function loadChromium() {
  const {chromium} = await import('playwright');
  return chromium;
}

export const manropeAsset = path.join(here, 'assets', 'manrope.woff2');
export const frauncesAsset = path.join(here, 'assets', 'fraunces-latin.woff2');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.gif': 'image/gif',
};

// Serve one directory on an ephemeral loopback port. Requests never leave the
// process, so captures cannot reach a third-party origin.
export async function serveDirectory(root) {
  const base = path.resolve(root);
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const relative = decodeURIComponent(url.pathname);
      let target = path.resolve(base, '.' + relative);
      if (target !== base && !target.startsWith(base + path.sep)) throw new Error('escape');
      if ((await stat(target)).isDirectory()) target = path.join(target, 'index.html');
      const body = await readFile(target);
      res.setHeader('Content-Type', MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      res.end(body);
    } catch {
      res.statusCode = 404;
      res.end('not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// An error caused by the screenplay or the recorded site, safe to show the
// person who submitted it. Any other error is reported as a generic failure.
export class UserError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UserError';
  }
}

// Chromium flags shared by every launch: /dev/shm is tiny in containers.
export const CHROMIUM_ARGS = ['--disable-dev-shm-usage'];

// The renderer sandbox is on unless the operator turns it off for a host
// that cannot provide it (DEMO_VIDEO_CHROMIUM_SANDBOX=0, local use only).
export const chromiumSandbox = () => process.env.DEMO_VIDEO_CHROMIUM_SANDBOX !== '0';

export async function ensureDir(dir) {
  await mkdir(dir, {recursive: true});
}

export async function stageAssets(outDir) {
  const assets = path.join(outDir, 'assets');
  await ensureDir(assets);
  const copied = {};
  for (const [name, source] of [['manrope.woff2', manropeAsset], ['fraunces.woff2', frauncesAsset]]) {
    if (!existsSync(source)) throw new Error(`missing required asset: ${source}`);
    const dest = path.join(assets, name);
    await copyFile(source, dest);
    copied[name] = dest;
  }
  return copied;
}

export function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {stdio: options.stdio ?? 'inherit', cwd: options.cwd});
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`))));
  });
}

export const clamp01 = (v) => Math.min(1, Math.max(0, v));
export const smoothstep = (a, b, v) => {
  const t = clamp01((v - a) / (b - a || 1));
  return t * t * (3 - 2 * t);
};
export const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
