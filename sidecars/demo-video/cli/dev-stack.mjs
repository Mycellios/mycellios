// CLI-only: reads the running Mycellios Dev stack of this checkout and signs a
// capture browser into it. Only cli/main.mjs imports this file, and only for
// `--dev`. The render service (src/service) never imports it, the container
// image does not contain it, and nothing in a service request can reach it.
import {createHash} from 'node:crypto';
import {readFile, realpath} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// Same formula as developmentIdentity() in src/agent/scripts/desktop-dev-state.mjs
// (scripts/demo-video/dev-identity.test.mjs keeps the two in step).
export async function developmentId(agentRoot) {
  return `wt-${createHash('sha256').update(await realpath(agentRoot)).digest('hex')}`;
}

// The running Mycellios Dev stack for this checkout (npm run dev:desktop): its
// loopback URL and the throwaway local account it created. Never a real or
// production account; the stack refuses to run without its own profile.
export async function devStack({root = repoRoot, home = process.env.MYCELLIOS_DEV_HOME || path.join(os.homedir(), '.mycellios', 'development')} = {}) {
  const profile = path.join(home, await developmentId(path.join(root, 'src', 'agent')));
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

// Signs the capture browser into Mycellios Dev, so the recording opens on the
// seeded workspace instead of a sign-in form. Fits capture's `prepareContext`.
export function signInWith(account) {
  return async (context, origin) => {
    const response = await context.request.post(`${origin}/api/auth/sign-in/email`, {
      headers: {origin}, data: account, maxRedirects: 0,
    });
    if (!response.ok()) throw new Error(`Mycellios Dev sign-in failed (${response.status()})`);
  };
}
