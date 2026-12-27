import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertProductReleaseOnMain, canReplaceBlockedProductRelease, canReplaceDiscardedProductRelease, canReplaceFailedInstallerRelease, canReplaceUnbuiltProductRelease, canReplaceStalledProductRelease, canStartNextProductRelease, currentProductRelease, hostedBaseline, hostedReleaseVersion, isHostedOnlyChange, nextProductVersion, productReleaseAt, publicProductMatches, recoveryWebBaseline } from './product-release.mjs';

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
    // Server delivery never depends on the installers: missing or lagging Desktop is irrelevant.
    assert.equal(hostedReleaseVersion(hosted, hosted, { ...publicState(candidate), desktop: null }), '0.61.0');
    assert.equal(hostedReleaseVersion(hosted, hosted, { ...publicState(candidate), desktop: { version: '0.60.0' } }), '0.61.0');
    const state = publicState(candidate);
    for (const degraded of [
      { ...state, agent: null },
      { ...state, agent: { ...state.agent, ok: false } },
      { ...state, agent: { ...state.agent, version: '0.60.0' } },
      { ...state, coordinator: { ...state.coordinator, draining: true } },
      { ...state, coordinator: { ...state.coordinator, status: 'starting' } },
      { ...state, coordinator: { ...state.coordinator, revision: hosted } },
      publicState('f'.repeat(40)),
    ]) assert.equal(hostedReleaseVersion(hosted, hosted, degraded), '');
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
  const executor = 'src/agent/packages/adapters/src/executor.ts';
  assert.equal(isHostedOnlyChange([executor]), true);
  // The delta between Desktop 0.151.0 (f7f1ad92) and c33fb526, plus this delivery change.
  const companions = [
    'AGENTS.md', 'src/agent/AGENTS.md', 'src/agent/changelog.d/nod-12430-reanudar-relevo.md',
    'src/agent/packages/adapters/src/executor-lazy-computer.test.ts',
    'specs/coordinated-product-release/spec.md', 'scripts/product-release.mjs',
    'scripts/product-release.test.mjs', 'scripts/agent-source.test.mjs',
  ];
  assert.equal(isHostedOnlyChange([executor, ...companions]), true);
  assert.equal(isHostedOnlyChange(companions), false, 'companions never deploy on their own');
  for (const path of companions) assert.equal(isHostedOnlyChange([path]), false, path);
  for (const path of [
    'src/agent/packages/adapters/src/executor-lazy-computer.ts',
    'src/agent/packages/adapters/src/index.ts',
    'src/agent/packages/adapters/src/executor.tsx',
    'src/agent/packages/adapters/package.json',
    'src/agent/packages/contracts/src/executor.test.ts',
    'src/agent/packages/contracts/src/index.ts',
    'src/agent/package-lock.json',
    'src/contracts/marketing-pages.ts',
    'src/coordinator/server.ts',
    'python/distributed_runtime/decision_graph.py',
    'landing/src/App.tsx',
    'scripts/product-changes.mjs',
    'scripts/product-release-helper.mjs',
    'scripts/ci-fast-delivery.test.mjs',
    'specs/guest-chat/spec.md',
    'docs/DEVELOPMENT.md',
    'docs/AGENTS.md',
  ]) assert.equal(isHostedOnlyChange([executor, path]), false, path);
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

test('operator-attested discard permits only the pinned 0.157.1 deployment while it polls Jarvis', () => {
  const release = { version: '0.157.1', revision: 'b6ce3f1295f5f5db803e6c8360d3eca0f4ea312d' };
  const baseline = { version: '0.157.0', revision: 'b1c516cc8efbcfbd60504b210f58d1626c7436db' };
  const evidence = {
    discardedIntent: '8db6067c-d3d2-4ac5-961c-baffd0b8e887',
    run: {
      id: 52130613128, run_attempt: 1, path: '.github/workflows/deploy.yml', event: 'push',
      head_branch: 'main', head_repository: { full_name: 'Mycellios/mycellios' }, head_sha: release.revision,
      status: 'in_progress', conclusion: null,
    },
    job: {
      id: 161197960373, name: 'Request Jarvis deployment', status: 'in_progress', conclusion: null,
      steps: [
        { name: "Wait for this commit's CI summary", status: 'completed', conclusion: 'success' },
        { name: 'Request the deployment of this revision', status: 'completed', conclusion: 'success' },
        { name: 'Wait for Jarvis to finish the deployment', status: 'in_progress', conclusion: null },
        { name: 'Verify the public web and coordinator revision', status: 'pending', conclusion: null },
      ],
    },
    publicState: {
      agent: { ok: true, ...baseline },
      coordinator: { status: 'ready', draining: false, revision: baseline.revision },
      desktop: { version: release.version },
    },
    android: { ...release, versionCode: 257001 },
  };
  assert.equal(canReplaceDiscardedProductRelease(evidence, release, baseline), true);
  assert.equal(canReplaceBlockedProductRelease(evidence, release, baseline), false);
  assert.equal(canReplaceDiscardedProductRelease(evidence, { ...release, version: '0.157.2' }, baseline), false);
  assert.equal(canReplaceDiscardedProductRelease(evidence, { ...release, revision: baseline.revision }, baseline), false);
  assert.equal(canReplaceDiscardedProductRelease(evidence, release, { ...baseline, version: '0.156.0' }), false);
  assert.equal(canReplaceDiscardedProductRelease(evidence, release, { ...baseline, revision: 'c'.repeat(40) }), false);

  const { run, job, publicState, android } = evidence;
  for (const change of [
    { discardedIntent: undefined }, { discardedIntent: 'another-intent' },
    { run: { ...run, id: 123 } }, { run: { ...run, run_attempt: 2 } },
    { run: { ...run, status: 'completed', conclusion: 'success' } }, { run: { ...run, conclusion: undefined } },
    { run: { ...run, event: 'workflow_dispatch' } }, { run: { ...run, head_branch: 'test' } },
    { run: { ...run, head_repository: { full_name: 'other/mycellios' } } },
    { run: { ...run, path: '.github/workflows/installer-release.yml' } },
    { job: undefined }, { job: { ...job, id: 456 } },
    { job: { ...job, name: 'Request Nucleus deployment' } },
    { job: { ...job, status: 'queued' } }, { job: { ...job, conclusion: 'failure' } },
    { publicState: { ...publicState, agent: { ok: true, ...release } } },
    { publicState: { ...publicState, coordinator: { ...publicState.coordinator, revision: release.revision } } },
    { publicState: { ...publicState, desktop: { version: baseline.version } } },
    { android: { ...android, revision: baseline.revision } }, { android: { ...android, versionCode: 257000 } },
  ]) {
    assert.equal(canReplaceDiscardedProductRelease({ ...evidence, ...change }, release, baseline), false);
  }
  for (const step of job.steps) {
    const replaceStep = change => ({
      ...evidence, job: { ...job, steps: job.steps.map(item => item === step ? { ...step, ...change } : item) },
    });
    assert.equal(canReplaceDiscardedProductRelease(replaceStep({ status: 'queued' }), release, baseline), false, step.name);
    assert.equal(canReplaceDiscardedProductRelease(replaceStep({ conclusion: undefined }), release, baseline), false, step.name);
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
  const serving = (state, revision) => ({
    ...state, agent: { ...state.agent, revision }, coordinator: { ...state.coordinator, revision },
  });
  // A server delivery on top of the failed release, with the installers still on the preceding one.
  const served = { ...release, revision: 'e'.repeat(40), productRevision: release.revision };
  const onCurrent = { ...evidence, publicState: serving(evidence.publicState, served.revision) };
  assert.equal(canReplaceFailedInstallerRelease(onCurrent, release, baseline, served), true);
  assert.equal(canReplaceFailedInstallerRelease(onCurrent, release, baseline), false);
  for (const unrelated of [
    { ...served, productRevision: baseline.revision }, { ...served, productRevision: undefined },
    { ...served, version: baseline.version },
  ]) assert.equal(canReplaceFailedInstallerRelease(onCurrent, release, baseline, unrelated), false);
  // A server delivery on the preceding release: Android stays on that release's product commit.
  const hostedPrior = { ...baseline, revision: 'f'.repeat(40), productRevision: baseline.revision };
  const onPrevious = { ...image, publicState: serving(image.publicState, hostedPrior.revision) };
  assert.equal(canReplaceFailedInstallerRelease(onPrevious, release, hostedPrior), true);
  assert.equal(canReplaceFailedInstallerRelease(onPrevious, release, baseline), false);
  assert.equal(canReplaceFailedInstallerRelease(
    { ...onPrevious, android: { ...onPrevious.android, revision: hostedPrior.revision } }, release, hostedPrior), false);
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

const script = fileURLToPath(new URL('./product-release.mjs', import.meta.url));
const desktopPackage = 'src/agent/apps/desktop/package.json';

// Runs the real CLI in a disposable repository, with public routes and the GitHub API faked.
function deliveryFixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'mycellios-hosted-release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'repo');
  mkdirSync(cwd);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '--quiet', '-b', 'main');
  git('config', 'user.name', 'Release Fixture');
  git('config', 'user.email', 'release@example.invalid');
  git('remote', 'add', 'origin', cwd);
  const commit = (file, content) => {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), content);
    git('add', '-A');
    git('commit', '--quiet', '-m', file);
    return git('rev-parse', 'HEAD');
  };
  const version = value => commit(desktopPackage, JSON.stringify({ version: value }));
  version('0.60.0');
  const prior = version('0.61.0');
  const hostedPrior = commit('src/agent/apps/api/src/ready.ts', 'one');
  const release = version('0.62.0');
  const hosted = commit('src/agent/packages/adapters/src/executor.ts', 'two');
  const mixed = commit('src/agent/apps/desktop/src/app.tsx', 'three');

  const preload = path.join(root, 'preload.mjs');
  writeFileSync(preload, `
    import { appendFileSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import timers from 'node:timers/promises';
    timers.setTimeout = async () => {};
    syncBuiltinESMExports();
    const routes = JSON.parse(process.env.FIXTURE_ROUTES);
    globalThis.fetch = async url => {
      const { pathname } = new URL(url);
      appendFileSync(process.env.FIXTURE_LOG, pathname + '\\n');
      return Response.json(routes[pathname] ?? null, { status: pathname in routes ? 200 : 503 });
    };
  `);
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
    const data = JSON.parse(process.env.FIXTURE_GH);
    if (process.argv.includes('--paginate')) process.exit(0);
    const resource = process.argv[3].replace('repos/Mycellios/mycellios/', '').split('?')[0];
    if (!(resource in data)) process.exit(1);
    process.stdout.write(JSON.stringify(data[resource]));
  `);
  chmodSync(path.join(bin, 'gh'), 0o755);

  const run = (command, { head, routes, github = {}, env = {} }) => {
    git('checkout', '--quiet', '-B', 'main', head);
    git('update-ref', 'refs/remotes/origin/main', head);
    const log = path.join(root, 'requests');
    const output = path.join(root, 'output');
    for (const file of [log, output]) writeFileSync(file, '');
    let error = '';
    try {
      execFileSync(process.execPath, ['--import', pathToFileURL(preload).href, script, command], {
        cwd, encoding: 'utf8', stdio: 'pipe',
        env: {
          ...process.env, PATH: bin + path.delimiter + process.env.PATH,
          GITHUB_SHA: head, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: output,
          FAILED_DEPLOY_RUN: '', DISCARDED_INTENT: '', STALLED_INSTALLER_RUN: '', FAILED_INSTALLER_RUN: '',
          FIXTURE_ROUTES: JSON.stringify(routes), FIXTURE_GH: JSON.stringify(github), FIXTURE_LOG: log,
          ...env,
        },
      });
    } catch (failure) {
      error = failure.stderr;
    }
    return { error, output: readFileSync(output, 'utf8'), requests: [...new Set(readFileSync(log, 'utf8').split('\n').filter(Boolean))].sort() };
  };
  return { run, prior, hostedPrior, release, hosted, mixed, commit, git, cwd, version };
}

function served(revision, version, desktop) {
  return {
    '/agent/ready': { ok: true, revision, version },
    '/ready': { status: 'ready', revision, draining: false },
    ...(desktop && { '/public/v1/desktop-downloads': { version: desktop, source: { sha256: 'c'.repeat(64) } } }),
  };
}

test('web delivery uses the cumulative product diff and leaves Desktop notes eligible', t => {
  const { run, git, commit, release, mixed } = deliveryFixture(t);
  git('checkout', '--quiet', '--detach', release);
  const web = commit('src/agent/apps/web/src/app.tsx', 'login');
  const landing = commit('landing/src/App.tsx', 'landing');
  const docs = commit('docs/DEVELOPMENT.md', 'instructions');
  const routes = served(release, '0.62.0');
  const env = { HOSTED_PRODUCT_VERSION: '0.62.0' };
  for (const head of [web, landing]) {
    assert.equal(run('plan-hosted', { head, routes }).output, 'version=0.62.0\n');
    const result = run('assert-hosted', { head, routes, env });
    assert.equal(result.error, '');
    assert.deepEqual(result.requests, ['/agent/ready', '/ready']);
  }
  assert.equal(run('plan-hosted', { head: docs, routes }).output, 'version=\n');
  assert.equal(run('admit-next', { head: docs, routes: served(landing, '0.62.0', '0.62.0') }).output, 'ready=true\n');
  git('checkout', '--quiet', '--detach', mixed);
  const afterNative = commit('landing/src/App.tsx', 'landing');
  assert.equal(run('plan-hosted', { head: afterNative, routes }).output, 'version=\n');
});

test('a reviewed mixed snapshot accepts only its healthy prior release and preserves recovery', t => {
  const { run, commit, cwd, prior, hostedPrior, release, mixed, version } = deliveryFixture(t);
  const snapshot = commit('src/agent/apps/web/src/login.tsx', 'login');
  const checkpoint = { productRevision: release, snapshot, previousRevision: prior };
  const head = commit('config/web-release.json', JSON.stringify(checkpoint));
  const routes = served(prior, '0.61.0');
  const env = { HOSTED_PRODUCT_VERSION: '0.62.0' };
  assert.equal(run('plan-hosted', { head, routes }).output, 'version=0.62.0\n');
  const result = run('assert-hosted', { head, routes, env });
  assert.equal(result.error, '');
  assert.deepEqual(result.requests, ['/agent/ready', '/ready']);
  assert.equal(run('verify-hosted', { head, routes: served(head, '0.62.0') }).error, '');
  for (const desktop of [undefined, '0.61.0', '0.62.0']) {
    assert.equal(run('admit-next', { head, routes: served(head, '0.62.0', desktop) }).output,
      'ready=' + (desktop === '0.62.0') + '\n');
  }
  const docs = commit('AGENTS.md', 'checkpoint');
  const later = commit('landing/src/App.tsx', 'new landing');
  const next = version('0.63.0');
  const previous = process.cwd();
  try {
    process.chdir(cwd);
    const state = revision => ({ agent: { ...routes['/agent/ready'], revision },
      coordinator: { ...routes['/ready'], revision } });
    for (const invalid of [
      state(hostedPrior), { ...state(prior), agent: { ...state(prior).agent, version: '0.62.0' } },
      { ...state(prior), coordinator: state(release).coordinator },
      { ...state(prior), coordinator: { ...state(prior).coordinator, draining: true } },
    ]) assert.equal(hostedReleaseVersion(head, head, invalid), '');
    assert.equal(hostedReleaseVersion(head, docs, state(prior)), '0.62.0', 'documentation preserves queued delivery');
    assert.equal(hostedReleaseVersion(head, later, state(prior)), '', 'new web input supersedes queued delivery');
    assert.equal(hostedReleaseVersion(head, next, state(prior)), '', 'new version supersedes queued delivery');
    assert.equal(hostedReleaseVersion(docs, docs, state(prior)), '', 'docs alone');
    const healthy = revision => ({ ...state(revision), agent: { ...state(revision).agent, version: '0.62.0' } });
    assert.equal(hostedReleaseVersion(later, later, healthy(head)), '0.62.0');
    assert.equal(hostedReleaseVersion(head, head, healthy(later)), '', 'rollback');
    for (const revision of [head, later]) assert.deepEqual(recoveryWebBaseline(next, revision),
      { revision, version: '0.62.0', productRevision: release });
    assert.throws(() => recoveryWebBaseline(next, mixed), /not a qualified/);
  } finally {
    process.chdir(previous);
  }
});

test('the checkpoint cannot authorize unrelated history or later mixed changes', t => {
  const { git, commit, cwd, prior, hostedPrior, release, mixed } = deliveryFixture(t);
  const snapshot = commit('src/agent/apps/web/src/login.tsx', 'login');
  const checkpoint = { productRevision: release, snapshot, previousRevision: prior };
  const attest = data => commit('config/web-release.json', JSON.stringify({ ...checkpoint, ...data }));
  const previous = process.cwd();
  try {
    process.chdir(cwd);
    const state = { agent: { ok: true, revision: release, version: '0.62.0' },
      coordinator: { status: 'ready', revision: release, draining: false } };
    for (const invalid of [
      { snapshot: mixed }, { snapshot: hostedPrior }, { productRevision: prior },
      { previousRevision: hostedPrior }, { previousRevision: release }, { previousRevision: 'main' },
    ]) {
      git('checkout', '--quiet', '--detach', snapshot);
      const head = attest(invalid);
      assert.equal(hostedReleaseVersion(head, head, state), '');
    }
    git('checkout', '--quiet', '--detach', snapshot);
    const reviewed = attest({});
    for (const file of [
      'src/agent/packages/contracts/src/login.ts', 'src/agent/packages/db/prisma/migrations/new/migration.sql',
      'src/agent/apps/desktop/src/index.ts', 'src/agent/apps/android/build.gradle', '.github/workflows/deploy.yml',
      'src/agent/package-lock.json', 'src/contracts/login.ts',
    ]) {
      git('checkout', '--quiet', '--detach', reviewed);
      commit(file, 'unreviewed');
      const head = commit('landing/src/App.tsx', 'landing');
      assert.equal(hostedReleaseVersion(head, head, state), '', file);
    }
  } finally {
    process.chdir(previous);
  }
});

test('hosted admission and verification ship server changes without ever reading Desktop', t => {
  const { run, release, hosted, mixed, hostedPrior } = deliveryFixture(t);
  const env = { HOSTED_PRODUCT_VERSION: '0.62.0' };
  const server = ['/agent/ready', '/ready'];
  for (const desktop of [undefined, '0.61.0']) {
    const admitted = run('assert-hosted', { head: hosted, routes: served(release, '0.62.0', desktop), env });
    assert.equal(admitted.error, '');
    assert.deepEqual(admitted.requests, server);
    const verified = run('verify-hosted', { head: hosted, routes: served(hosted, '0.62.0', desktop) });
    assert.equal(verified.error, '');
    assert.deepEqual(verified.requests, server);
    assert.match(verified.output, new RegExp(`hosted revision ${hosted}`));
    assert.doesNotMatch(verified.output, /Desktop stays on/);
  }
  // The web has not reached this version, or carries another one.
  for (const routes of [served(hostedPrior, '0.61.0', '0.62.0'), served(release, '0.61.0', '0.62.0'), {}]) {
    assert.match(run('assert-hosted', { head: hosted, routes, env }).error, /no longer matches/);
  }
  assert.match(run('assert-hosted', { head: mixed, routes: served(release, '0.62.0'), env }).error, /no longer matches/);
  for (const routes of [
    served(release, '0.62.0'),
    served(hosted, '0.61.0'),
    { ...served(hosted, '0.62.0'), '/ready': { status: 'ready', revision: hosted, draining: true } },
    { ...served(hosted, '0.62.0'), '/ready': { status: 'ready', revision: release, draining: false } },
  ]) assert.match(run('verify-hosted', { head: hosted, routes }).error, /web not verified/);
});

test('the next product version still waits for the installers after a server delivery', t => {
  const { run, hosted, mixed } = deliveryFixture(t);
  const next = (head, desktop) => run('admit-next', { head, routes: served(hosted, '0.62.0', desktop) });
  for (const desktop of [undefined, '0.61.0']) assert.match(next(mixed, desktop).output, /^ready=false$/m);
  assert.match(next(mixed, '0.62.0').output, /^ready=true$/m);
  // Server-only changes keep their notes queued for the next native release.
  assert.match(next(hosted, '0.62.0').output, /^ready=false$/m);
});

test('discard attestation requires a manual main dispatch paired with the deployment run', t => {
  const { run, mixed, release } = deliveryFixture(t);
  const env = {
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
    FAILED_DEPLOY_RUN: '52130613128', DISCARDED_INTENT: '8db6067c-d3d2-4ac5-961c-baffd0b8e887',
  };
  for (const change of [
    { FAILED_DEPLOY_RUN: '' }, { GITHUB_EVENT_NAME: 'push' }, { GITHUB_REF: 'refs/heads/other' },
  ]) {
    const result = run('admit-next', { head: mixed, routes: served(release, '0.62.0', '0.62.0'), env: { ...env, ...change } });
    assert.match(result.error, /Discard recovery requires a manual main dispatch/);
    assert.equal(result.output, '');
  }
});

test('failed installer recovery accepts verified hosted revisions only', { skip: process.platform === 'win32' }, t => {
  const { run, prior, hostedPrior, release, hosted, mixed } = deliveryFixture(t);
  const push = (id, workflow, conclusion) => ({
    id, event: 'push', path: `.github/workflows/${workflow}.yml`, head_branch: 'main',
    head_repository: { full_name: 'Mycellios/mycellios' }, head_sha: release,
    status: 'completed', run_attempt: 1, conclusion,
  });
  const github = (deployConclusion, jobs, deployJobs = []) => ({
    'actions/workflows/installer-release.yml/runs': { total_count: 1, workflow_runs: [push(123, 'installer-release', 'failure')] },
    'actions/workflows/deploy.yml/runs': { total_count: 1, workflow_runs: [push(124, 'deploy', deployConclusion)] },
    'actions/runs/123': push(123, 'installer-release', 'failure'),
    'actions/runs/123/jobs': { total_count: jobs.length, jobs },
    'actions/runs/124/jobs': { total_count: deployJobs.length, jobs: deployJobs },
    [`commits/${release}/check-runs`]: { check_runs: [{
      id: 1, name: 'CI summary', head_sha: release, app: { slug: 'github-actions' },
      status: 'completed', conclusion: 'success',
    }] },
  });
  const admitted = [{ name: 'admit', conclusion: 'success' }, { name: 'ci', conclusion: 'success' }];
  const failedPackage = github('success', [
    ...admitted, { name: 'linux / package', conclusion: 'failure' }, { name: 'publish', conclusion: 'skipped' },
  ]);
  const failedImage = github('failure', [...admitted, { name: 'publish', conclusion: 'failure', steps: [
    { name: 'Require images built from this version commit', conclusion: 'failure' },
    { name: 'Publish only the exact qualified platform set', conclusion: 'skipped' },
  ] }], [
    { name: 'Request Jarvis deployment', conclusion: 'skipped' },
    { name: 'Publish coordinator image', conclusion: 'failure',
      steps: [{ name: 'Run docker/build-push-action@sha', conclusion: 'failure' }] },
  ]);
  const routes = (revision, version, androidRevision = prior) => ({
    ...served(revision, version, '0.61.0'),
    '/downloads/android/latest.json': {
      revision: androidRevision, version: '0.61.0', versionCode: 161000, sourceSha256: 'c'.repeat(64),
    },
  });
  const env = { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', FAILED_INSTALLER_RUN: '123' };
  const recover = (command, head, evidence, state) => run(command, { head, github: evidence, routes: state, env });
  for (const command of ['admit-next', 'recheck-failed-installer']) {
    for (const [evidence, state] of [
      [failedPackage, routes(release, '0.62.0')],
      [failedPackage, routes(hosted, '0.62.0')],
      [failedImage, routes(prior, '0.61.0')],
      [failedImage, routes(hostedPrior, '0.61.0')],
    ]) assert.equal(recover(command, hosted, evidence, state).error, '');
  }
  assert.match(recover('admit-next', hosted, failedPackage, routes(hosted, '0.62.0')).output, /^ready=true$/m);
  for (const [evidence, state] of [
    [failedPackage, routes(mixed, '0.62.0')],
    [failedPackage, routes('f'.repeat(40), '0.62.0')],
    [failedPackage, routes(hosted, '0.62.0', hostedPrior)],
    [failedImage, routes(hostedPrior, '0.61.0', hostedPrior)],
    [failedImage, routes(hosted, '0.62.0')],
  ]) assert.match(recover('recheck-failed-installer', mixed, evidence, state).error, /Require a failed package or image build/);
});
