// The sidecar's CLI-only dev stack lookup computes the Mycellios Dev profile id
// itself, because the sidecar imports nothing from outside its folder. This
// keeps that copy in step with the Agent's own definition.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('the sidecar derives the same Mycellios Dev profile id as the Agent', async () => {
  const agentRoot = path.join(repoRoot, 'src', 'agent');
  const {developmentIdentity} = await import(pathToFileURL(path.join(agentRoot, 'scripts', 'desktop-dev-state.mjs')).href);
  const {developmentId, repoRoot: sidecarRepoRoot} = await import(pathToFileURL(path.join(repoRoot, 'sidecars', 'demo-video', 'cli', 'dev-stack.mjs')).href);
  assert.equal(sidecarRepoRoot, repoRoot);
  assert.equal(await developmentId(agentRoot), (await developmentIdentity(agentRoot)).id);
});
