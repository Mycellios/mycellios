// Shared helpers: repository paths, a tiny static file host, math easing,
// asset staging and the shared Playwright import. No new dependencies.
import {createServer} from 'node:http';
import {readFile, stat, mkdir, copyFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, '..', '..');

// Playwright is vendored with the Agent workspace; reuse it instead of adding
// a second copy to the native dependency tree.
export const playwrightPath = path.join(
  repoRoot, 'src', 'agent', 'node_modules', '@playwright', 'test', 'index.mjs',
);

export async function loadChromium() {
  const mod = await import(pathToFileURL(playwrightPath).href);
  return mod.chromium;
}

export const manropeAsset = path.join(
  repoRoot, 'node_modules', '@fontsource-variable', 'manrope', 'files', 'manrope-latin-wght-normal.woff2',
);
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

// The running Mycellios Dev stack for this checkout (npm run dev:desktop):
// its loopback URL and the throwaway local account it created. Never a real
// or production account; the stack refuses to run without its own profile.
export async function devStack() {
  const agentRoot = path.join(repoRoot, 'src', 'agent');
  const {developmentIdentity} = await import(pathToFileURL(path.join(agentRoot, 'scripts', 'desktop-dev-state.mjs')).href);
  const {id} = await developmentIdentity(agentRoot);
  const profile = path.join(process.env.MYCELLIOS_DEV_HOME || path.join(os.homedir(), '.mycellios', 'development'), id);
  let stack, account;
  try {
    stack = JSON.parse(await readFile(path.join(profile, 'stack.json'), 'utf8'));
    account = JSON.parse(await readFile(path.join(profile, 'account.json'), 'utf8'));
  } catch {
    throw new Error('Mycellios Dev is not running for this checkout. Start it with npm --prefix src/agent run dev:desktop -- --headless');
  }
  const web = new URL(stack.web ?? '');
  if (web.hostname !== '127.0.0.1') throw new Error('Mycellios Dev must listen on loopback.');
  if (!/@mycellios\.invalid$/.test(account.email ?? '')) throw new Error('Unexpected Mycellios Dev account; nothing was recorded.');
  return {base: web.origin, account: {email: account.email, password: account.password}};
}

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
