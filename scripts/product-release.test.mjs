import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { assertProductReleaseOnMain, canReplaceBlockedProductRelease, canReplaceFailedInstallerRelease, canReplaceUnbuiltProductRelease, canReplaceStalledProductRelease, canStartNextProductRelease, currentProductRelease, hostedBaseline, hostedReleaseVersion, isHostedOnlyChange, nextProductVersion, productReleaseAt, publicProductMatches, recoveryWebBaseline } from './product-release.mjs';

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
    const apiPath = 'src/agent/apps/api/src/ready.ts';
    mkdirSync(path.dirname(apiPath), { recursive: true });
    writeFileSync(apiPath, 'export const ready = true;');
    git('add', apiPath);
    git('commit', '--quiet', '-m', 'Hosted API change');
    const hosted = git('rev-parse', 'HEAD');
    const publicState = revision => ({
      agent: { ok: true, revision, version: '0.61.0' },
      coordinator: { status: 'ready', revision, draining: false },
      desktop: { version: '0.61.0' },
    });
    assert.equal(hostedReleaseVersion(hosted, hosted, publicState(candidate)), '0.61.0');
    assert.equal(hostedReleaseVersion(hosted, hosted, publicState(hosted)), '0.61.0');
    assert.equal(hostedReleaseVersion(hosted, sameVersion, publicState(candidate)), '');
    assert.equal(hostedReleaseVersion(hosted, hosted, { ...publicState(candidate), desktop: null }), '');
    assert.equal(hostedReleaseVersion(hosted, hosted, { ...publicState(candidate), coordinator: null }), '');
    const baseline = { revision: hosted, version: '0.61.0', productRevision: candidate };
    assert.deepEqual(hostedBaseline(publicState(hosted), currentProductRelease(hosted), hosted), baseline);
    writeFileSync(versionPath, JSON.stringify({ version: '0.61.0', description: 'Metadata change' }));
    git('add', versionPath);
    git('commit', '--quiet', '-m', 'Desktop metadata change');
    assert.deepEqual(currentProductRelease('HEAD'), { revision: candidate, version: '0.61.0' });
    const mixed = git('rev-parse', 'HEAD');
    assert.equal(hostedReleaseVersion(mixed, mixed, publicState(hosted)), '');
    assert.doesNotThrow(() => assertProductReleaseOnMain(candidate, '0.61.0', sameVersion));
    assert.throws(() => assertProductReleaseOnMain(sameVersion, '0.61.0', sameVersion), /did not introduce/);
    const newer = commitVersion('0.62.0');
    assert.equal(hostedReleaseVersion(hosted, newer, publicState(candidate)), '');
    assert.throws(() => assertProductReleaseOnMain(candidate, '0.61.0', newer), /advanced to another/);
    const replacement = commitVersion('0.62.1');
    assert.deepEqual(recoveryWebBaseline(replacement, candidate), { revision: candidate, version: '0.61.0' });
    assert.deepEqual(recoveryWebBaseline(replacement, hosted), baseline);
    assert.throws(() => recoveryWebBaseline(replacement, sameVersion), /not a qualified product or hosted release/);
    assert.throws(() => recoveryWebBaseline(replacement, replacement), /must precede/);
    assert.throws(() => recoveryWebBaseline(newer, 'main'), /exact blocked and serving revisions/);
  } finally {
    process.chdir(previousDirectory);
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('hosted eligibility requires API or worker source and rejects other release inputs', () => {
  const api = 'src/agent/apps/api/src/chat/route.ts';
  const worker = 'src/agent/apps/worker/src/jobs/sync.ts';
  const note = 'src/agent/changelog.d/worker-fix.md';
  assert.equal(isHostedOnlyChange([api, worker, note]), true);
  assert.equal(isHostedOnlyChange([note]), false);
  for (const path of [
    'src/agent/apps/desktop/src/api.ts',
    'src/agent/apps/api/package.json',
    'src/agent/apps/web/src/app.tsx',
    'src/agent/packages/db/prisma/migrations/20261208_change/migration.sql',
    '.github/workflows/deploy.yml',
  ]) assert.equal(isHostedOnlyChange([api, path]), false, path);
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
    android: { revision: release.revision, version: '0.78.0', versionCode: 178000 },
    run: {
      path: '.github/workflows/deploy.yml', event: 'push', head_branch: 'main',
      head_repository: { full_name: 'Mycellios/mycellios' }, head_sha: release.revision,
      status: 'completed', conclusion: 'failure',
    },
    job: {
      conclusion: 'failure',
      steps: [
        { name: 'Request the deployment of this revision', conclusion: 'success' },
        { name: 'Verify the public web and coordinator revision', conclusion: 'failure' },
      ],
    },
  };
  assert.equal(canReplaceBlockedProductRelease(evidence, release, previous), true);
  const steps = (request, verify, finish) => ({ job: { conclusion: 'failure', steps: [
    { name: 'Request the deployment of this revision', conclusion: request },
    { name: 'Verify the public web and coordinator revision', conclusion: verify },
    { name: 'Wait for Jarvis to finish the deployment', conclusion: finish },
  ] } });
  // Rolled back after the web briefly served it, or refused as a terminal intent on a rerun.
  for (const accepted of [steps('success', 'success', 'failure'), steps('failure', 'skipped', 'skipped')]) {
    assert.equal(canReplaceBlockedProductRelease({ ...evidence, ...accepted }, release, previous), true);
  }
  assert.equal(canReplaceBlockedProductRelease({ ...evidence, ...steps('success', 'success', 'success') }, release, previous), false);
  assert.equal(canReplaceBlockedProductRelease({ ...evidence, ...steps('failure', 'skipped', 'skipped'),
    publicState: { ...evidence.publicState, agent: { ok: true, ...release } } }, release, previous), false);
  for (const changed of [
    { run: { ...evidence.run, event: 'workflow_dispatch' } },
    { run: { ...evidence.run, head_branch: 'test' } },
    { run: { ...evidence.run, head_sha: previous.revision } },
    { run: { ...evidence.run, status: 'in_progress', conclusion: null } },
    { job: { ...evidence.job, steps: evidence.job.steps.slice(0, 1) } },
    { publicState: { ...evidence.publicState, desktop: { version: previous.version } } },
    { publicState: { ...evidence.publicState, coordinator: { ...evidence.publicState.coordinator, revision: release.revision } } },
    { android: { ...evidence.android, revision: previous.revision } },
  ]) {
    assert.equal(canReplaceBlockedProductRelease({ ...evidence, ...changed }, release, previous), false);
  }
});

test('a release whose image build failed is replaced only while nothing is public', () => {
  const release = { revision: 'a'.repeat(40), version: '0.80.0' };
  const previous = { revision: 'b'.repeat(40), version: '0.79.9' };
  const evidence = {
    publicState: {
      agent: { ok: true, ...previous },
      coordinator: { status: 'ready', draining: false, revision: previous.revision },
      desktop: { version: previous.version },
    },
    android: { revision: previous.revision, version: '0.79.9', versionCode: 179009 },
    run: {
      path: '.github/workflows/deploy.yml', event: 'push', head_branch: 'main',
      head_repository: { full_name: 'Mycellios/mycellios' }, head_sha: release.revision,
      status: 'completed', conclusion: 'failure',
    },
    jobs: [
      { name: 'Publish agent image', conclusion: 'success' },
      { name: 'Publish coordinator image', conclusion: 'failure' },
      { name: 'Request Jarvis deployment', conclusion: 'skipped' },
    ],
    windowsTag: '',
  };
  assert.equal(canReplaceUnbuiltProductRelease(evidence, release, previous), true);
  for (const changed of [
    { jobs: evidence.jobs.map(job => ({ ...job, conclusion: job.conclusion === 'failure' ? 'success' : job.conclusion })) },
    { jobs: evidence.jobs.map(job => job.name.startsWith('Request') ? { ...job, conclusion: 'failure' } : job) },
    { run: { ...evidence.run, event: 'workflow_dispatch' } },
    { run: { ...evidence.run, head_sha: previous.revision } },
    { run: { ...evidence.run, conclusion: 'cancelled' } },
    { windowsTag: 'abc\trefs/tags/desktop-v0.80.0-windows-preview' },
    { publicState: { ...evidence.publicState, desktop: { version: release.version } } },
    { publicState: { ...evidence.publicState, agent: { ok: true, ...release } } },
    { android: { ...evidence.android, revision: release.revision } },
  ]) {
    assert.equal(canReplaceUnbuiltProductRelease({ ...evidence, ...changed }, release, previous), false);
  }
});

test('a stalled release can only be replaced before its installer and Jarvis jobs have started', () => {
  const release = { revision: 'a'.repeat(40), version: '0.79.2' };
  const baseline = { revision: 'b'.repeat(40), version: '0.79.1' };
  const evidence = {
    publicState: {
      agent: { ok: true, ...baseline },
      coordinator: { status: 'ready', draining: false, revision: baseline.revision },
      desktop: { version: baseline.version },
    },
    android: { revision: baseline.revision, version: '0.79.1', versionCode: 179001 },
    run: {
      id: 123,
      path: '.github/workflows/installer-release.yml',
      event: 'push',
      head_branch: 'main',
      head_repository: { full_name: 'Mycellios/mycellios' },
      head_sha: release.revision,
      status: 'queued',
      run_attempt: 1,
      updated_at: '2026-12-07T19:13:24Z',
    },
    jobCount: 0,
    installerRunIds: [123],
    deployCount: 0,
    check: {
      name: 'CI summary', head_sha: release.revision, app: { slug: 'github-actions' },
      status: 'completed', conclusion: 'success',
    },
    windowsTag: '',
    now: Date.parse('2026-12-07T20:13:24Z'),
  };
  assert.equal(canReplaceStalledProductRelease(evidence, release, baseline), true);
  for (const changed of [
    { now: evidence.now - 1 },
    { run: { ...evidence.run, event: 'workflow_dispatch' } },
    { run: { ...evidence.run, head_sha: baseline.revision } },
    { run: { ...evidence.run, run_attempt: 2 } },
    { run: { ...evidence.run, status: 'in_progress' } },
    { jobCount: 1 },
    { deployCount: 1 },
    { installerRunIds: [456, 123] },
    { windowsTag: release.revision },
    { check: { ...evidence.check, head_sha: baseline.revision } },
    { check: { ...evidence.check, conclusion: 'failure' } },
    { publicState: { ...evidence.publicState, desktop: { version: release.version } } },
    { android: { ...evidence.android, revision: release.revision } },
  ]) {
    assert.equal(canReplaceStalledProductRelease({ ...evidence, ...changed }, release, baseline), false);
  }
});

test('installer recovery verifies platform or image failure before publication and the corresponding public state', () => {
  const baseline = { version: '0.103.0', revision: 'a'.repeat(40) };
  const release = { version: '0.104.0', revision: 'b'.repeat(40) };
  const sourceSha256 = 'c'.repeat(64);
  const run = {
    id: 123, event: 'push', path: '.github/workflows/installer-release.yml', head_branch: 'main',
    head_repository: { full_name: 'Mycellios/mycellios' }, head_sha: release.revision,
    status: 'completed', run_attempt: 1, conclusion: 'failure',
  };
  const evidence = {
    run, installerRunIds: [run.id], publishedRef: '', draft: false,
    jobs: [
      { name: 'admit', conclusion: 'success' }, { name: 'ci', conclusion: 'success' },
      { name: 'linux / package', conclusion: 'failure' }, { name: 'publish', conclusion: 'skipped' },
    ],
    deploy: { ...run, id: 124, path: '.github/workflows/deploy.yml', conclusion: 'success' },
    check: { name: 'CI summary', head_sha: release.revision, app: { slug: 'github-actions' },
      status: 'completed', conclusion: 'success' },
    publicState: {
      agent: { ok: true, ...release },
      coordinator: { status: 'ready', draining: false, revision: release.revision },
      desktop: { version: baseline.version, source: { sha256: sourceSha256 } },
    },
    android: { ...baseline, versionCode: 203000, sourceSha256 },
  };
  const image = {
    ...evidence,
    deploy: { ...evidence.deploy, conclusion: 'failure' },
    deployJobs: [
      { name: 'Request Jarvis deployment', conclusion: 'skipped' },
      { name: 'Publish coordinator image', conclusion: 'failure',
        steps: [{ name: 'Run docker/build-push-action@sha', conclusion: 'failure' }] },
    ],
    jobs: [...evidence.jobs.slice(0, 2), { name: 'publish', conclusion: 'failure', steps: [
      { name: 'Require images built from this version commit', conclusion: 'failure' },
      { name: 'Publish only the exact qualified platform set', conclusion: 'skipped' },
    ] }],
    publicState: {
      ...evidence.publicState, agent: { ok: true, ...baseline },
      coordinator: { ...evidence.publicState.coordinator, revision: baseline.revision },
    },
  };
  assert.equal(canReplaceFailedInstallerRelease(image, release, baseline), true);
  for (const change of [
    { deployJobs: image.deployJobs.slice(1) }, { deployJobs: image.deployJobs.slice(0, 1) },
    { deployJobs: [{ ...image.deployJobs[0], conclusion: 'success' }, image.deployJobs[1]] },
    { deploy: { ...image.deploy, run_attempt: 2 } }, { deploy: { ...image.deploy, head_sha: baseline.revision } },
    { publicState: evidence.publicState }, { draft: true }, { publishedRef: 'tag' },
    { jobs: [...image.jobs.slice(0, 2), { ...image.jobs[2], steps: image.jobs[2].steps.slice(0, 1) }] },
    { jobs: [...image.jobs.slice(0, 2), { ...image.jobs[2], steps: [
      image.jobs[2].steps[0], { ...image.jobs[2].steps[1], conclusion: 'success' },
    ] }] },
  ]) {
    assert.equal(canReplaceFailedInstallerRelease({ ...image, ...change }, release, baseline), false);
  }
  const eligible = changes => canReplaceFailedInstallerRelease({ ...evidence, ...changes }, release, baseline);
  assert.equal(eligible({}), true);
  for (const name of ['windows / package', 'macos / package (x64, macos-26-intel, x86_64, mac)', 'android / package']) {
    assert.equal(eligible({ jobs: evidence.jobs.map(job => job.name.startsWith('linux') ? { ...job, name } : job) }), true);
  }
  for (const change of [
    { event: 'workflow_dispatch' }, { head_branch: 'branch' }, { head_repository: { full_name: 'fork/other' } },
    { head_sha: baseline.revision }, { status: 'in_progress' }, { run_attempt: 2 },
    { path: '.github/workflows/other.yml' }, { conclusion: 'cancelled' },
  ]) assert.equal(eligible({ run: { ...run, ...change } }), false);
  for (const job of evidence.jobs) {
    assert.equal(eligible({ jobs: evidence.jobs.filter(other => other !== job) }), false);
    assert.equal(eligible({ jobs: evidence.jobs.map(other => other === job ? { ...job, conclusion: 'cancelled' } : other) }), false);
  }
  const { deploy, check, android, publicState } = evidence;
  for (const change of [
    { installerRunIds: [456] }, { installerRunIds: [123, 456] }, { publishedRef: 'tag' }, { draft: true },
    { deploy: { ...deploy, conclusion: 'failure' } }, { deploy: { ...deploy, head_sha: baseline.revision } },
    { check: { ...check, conclusion: 'failure' } }, { check: { ...check, head_sha: baseline.revision } },
    { check: { ...check, app: { slug: 'other' } } }, { publicState: { ...publicState, agent: null } },
    { publicState: { ...publicState, coordinator: { ...publicState.coordinator, draining: true } } },
    { publicState: { ...publicState, desktop: { ...publicState.desktop, version: release.version } } },
    { android: { ...android, revision: release.revision } }, { android: { ...android, versionCode: 1 } },
    { android: { ...android, sourceSha256: 'd'.repeat(64) } },
  ]) assert.equal(eligible(change), false);
});
