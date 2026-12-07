import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { assertProductReleaseOnMain, canReplaceBlockedProductRelease, canStartNextProductRelease, currentProductRelease, nextProductVersion, productReleaseAt, publicProductMatches, recoveryWebBaseline } from './product-release.mjs';

test('only a version increase opens a coordinated delivery', () => {
  assert.equal(nextProductVersion('0.60.0', '0.60.0'), '');
  assert.equal(nextProductVersion('0.60.1', '0.60.0'), '0.60.1');
  assert.equal(nextProductVersion('1.0.0', '0.60.0'), '1.0.0');
  assert.throws(() => nextProductVersion('0.59.99', '0.60.0'), /go backwards/);
  assert.throws(() => nextProductVersion('0.60.0-preview', '0.59.0'), /Invalid installer version/);
  assert.throws(() => nextProductVersion('0.60.1000', '0.60.0'), /monotonic bounds/);
});

test('a later main commit only admits the original release while it carries that version', () => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'mycellios-product-release-'));
  const previousDirectory = process.cwd();
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const versionPath = 'src/agent/apps/desktop/package.json';
  try {
    process.chdir(fixture);
    git('init', '--quiet', '-b', 'main');
    git('config', 'user.name', 'Release Fixture');
    git('config', 'user.email', 'release@example.invalid');
    mkdirSync(path.dirname(versionPath), { recursive: true });
    const commitVersion = version => {
      writeFileSync(versionPath, JSON.stringify({ version }));
      git('add', versionPath);
      git('commit', '--quiet', '--allow-empty', '-m', version);
      return git('rev-parse', 'HEAD');
    };
    commitVersion('0.60.0');
    const candidate = commitVersion('0.61.0');
    const sameVersion = commitVersion('0.61.0');
    assert.equal(productReleaseAt(candidate), '0.61.0');
    assert.equal(productReleaseAt(sameVersion), '');
    assert.deepEqual(currentProductRelease(sameVersion), { revision: candidate, version: '0.61.0' });
    writeFileSync(versionPath, JSON.stringify({ version: '0.61.0', description: 'Metadata change' }));
    git('add', versionPath);
    git('commit', '--quiet', '-m', 'Desktop metadata change');
    assert.deepEqual(currentProductRelease('HEAD'), { revision: candidate, version: '0.61.0' });
    assert.doesNotThrow(() => assertProductReleaseOnMain(candidate, '0.61.0', sameVersion));
    assert.throws(() => assertProductReleaseOnMain(sameVersion, '0.61.0', sameVersion), /did not introduce/);
    const newer = commitVersion('0.62.0');
    assert.throws(() => assertProductReleaseOnMain(candidate, '0.61.0', newer), /advanced to another/);
    const replacement = commitVersion('0.62.1');
    assert.deepEqual(recoveryWebBaseline(replacement, candidate), { revision: candidate, version: '0.61.0' });
    assert.throws(() => recoveryWebBaseline(replacement, sameVersion), /did not introduce/);
    assert.throws(() => recoveryWebBaseline(replacement, replacement), /must precede/);
    assert.throws(() => recoveryWebBaseline(newer, 'main'), /exact blocked and serving revisions/);

    // A protected rebase merge can reapply an unpublished bump in one main
    // ref update. The planner reads the new tip's first parent, not the old tip.
    const restored = commitVersion('0.62.0');
    const reintroduced = commitVersion('0.62.1');
    assert.throws(() => productReleaseAt(restored), /go backwards/);
    assert.equal(productReleaseAt(reintroduced), '0.62.1');
    assert.deepEqual(currentProductRelease(reintroduced), { revision: reintroduced, version: '0.62.1' });
    assert.doesNotThrow(() => assertProductReleaseOnMain(reintroduced, '0.62.1', reintroduced));
  } finally {
    process.chdir(previousDirectory);
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('waits for the current version across web and Desktop before preparing another one', () => {
  const release = { revision: 'a'.repeat(40), version: '0.61.1' };
  const agent = { ok: true, ...release };
  const coordinator = { status: 'ready', revision: release.revision, draining: false };
  const desktop = { version: release.version };
  assert.equal(canStartNextProductRelease({ agent, coordinator, desktop }, release), true);
  assert.equal(canStartNextProductRelease({ agent, coordinator, desktop: { version: '0.61.0' } }, release), false);
  assert.equal(canStartNextProductRelease({ agent: null, coordinator, desktop }, release), false);
});

test('public readiness requires the exact release on both services', () => {
  const release = { revision: 'a'.repeat(40), version: '0.60.1' };
  const agent = { ok: true, ...release };
  const coordinator = { status: 'ready', revision: release.revision, draining: false };
  assert.equal(publicProductMatches({ agent, coordinator }, release), true);
  for (const changed of [
    { agent: { ...agent, version: '0.60.0' }, coordinator },
    { agent: { ...agent, revision: 'b'.repeat(40) }, coordinator },
    { agent: { ...agent, ok: false }, coordinator },
    { agent: { revision: release.revision, ok: true }, coordinator },
    { agent, coordinator: { ...coordinator, draining: true } },
    { agent, coordinator: { ...coordinator, revision: 'b'.repeat(40) } },
    { agent: null, coordinator },
  ]) assert.equal(publicProductMatches(changed, release), false);
});

test('replacement requires the exact failed deployment and verified split public release', () => {
  const release = { revision: 'a'.repeat(40), version: '0.78.0' };
  const previous = { revision: 'b'.repeat(40), version: '0.77.0' };
  const evidence = {
    publicState: {
      agent: { ok: true, ...previous },
      coordinator: { status: 'ready', draining: false, revision: previous.revision },
      desktop: { version: release.version },
    },
    android: { revision: release.revision, version: '1.78.0', versionCode: 178000 },
    run: {
      path: '.github/workflows/deploy.yml', event: 'push', head_branch: 'main',
      head_repository: { full_name: 'Mycellios/mycellios' }, head_sha: release.revision,
      status: 'completed', conclusion: 'failure',
    },
    job: {
      conclusion: 'failure',
      steps: [
        { name: "Wait for this commit's public installers", conclusion: 'success' },
        { name: 'Request the deployment of this revision', conclusion: 'success' },
        { name: 'Verify the public web and coordinator revision', conclusion: 'failure' },
      ],
    },
  };
  assert.equal(canReplaceBlockedProductRelease(evidence, release, previous), true);
  for (const changed of [
    { run: { ...evidence.run, event: 'workflow_dispatch' } },
    { run: { ...evidence.run, head_branch: 'test' } },
    { run: { ...evidence.run, head_sha: previous.revision } },
    { run: { ...evidence.run, status: 'in_progress', conclusion: null } },
    { job: { ...evidence.job, steps: evidence.job.steps.slice(0, 2) } },
    { publicState: { ...evidence.publicState, desktop: { version: previous.version } } },
    { publicState: { ...evidence.publicState, coordinator: { ...evidence.publicState.coordinator, revision: release.revision } } },
    { android: { ...evidence.android, revision: previous.revision } },
  ]) {
    assert.equal(canReplaceBlockedProductRelease({ ...evidence, ...changed }, release, previous), false);
  }
});
