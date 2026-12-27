import { execFileSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { assertMainStillAdmits } from './release-publication.mjs';
import { platformVersions } from './installer-version.mjs';

import { productChanges } from './product-changes.mjs';

const releasePath = 'config/agent-release.json';
const packagePath = 'src/agent/apps/desktop/package.json';
const shaPattern = /^[a-f0-9]{40}$/;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const repository = 'Mycellios/mycellios';
const readGitHub = resource =>
  JSON.parse(execFileSync('gh', ['api', `repos/${repository}/${resource}`], { encoding: 'utf8' }));

export function nextProductVersion(version, previous) {
  const current = platformVersions(version).desktop.split('.').map(Number);
  const old = platformVersions(previous).desktop.split('.').map(Number);
  const change = current.findIndex((part, index) => part !== old[index]);
  if (change === -1) return '';
  if (current[change] < old[change]) throw Error('The product version cannot go backwards');
  return version;
}

export function versionAt(ref) {
  const path = git('ls-tree', ref, '--', releasePath) ? releasePath : packagePath;
  const version = JSON.parse(git('show', `${ref}:${path}`)).version;
  return platformVersions(version).desktop;
}

export function productReleaseAt(revision) {
  if (!shaPattern.test(revision)) throw Error('Exact product release revision required');
  return nextProductVersion(versionAt(revision), versionAt(`${revision}^1`));
}

export function currentProductRelease(main) {
  const changes = git('log', '--first-parent', '--format=%H', main, '--', releasePath, packagePath);
  for (const revision of changes.split('\n')) {
    if (!revision) break;
    const version = productReleaseAt(revision);
    if (version) return { revision, version };
  }
  throw Error('Cannot find the commit that introduced the current product version');
}

export function assertProductReleaseOnMain(revision, version, main) {
  if (productReleaseAt(revision) !== version || !version) throw Error('Revision did not introduce this product version');
  let mainContainsRevision = true;
  try {
    git('merge-base', '--is-ancestor', revision, main);
  } catch {
    mainContainsRevision = false;
  }
  assertMainStillAdmits({ revision, version, main, mainContainsRevision, mainVersion: versionAt(main) });
}

export function publicProductMatches({ agent, coordinator }, { revision, version }) {
  return agent?.ok === true && agent.revision === revision && agent.version === version &&
    coordinator?.status === 'ready' && coordinator.revision === revision && coordinator.draining === false;
}

function contains(ancestor, revision) {
  if (!shaPattern.test(ancestor) || !shaPattern.test(revision)) return false;
  try {
    git('merge-base', '--is-ancestor', ancestor, revision);
    return true;
  } catch {
    return false;
  }
}

const serverSource = path => /^src\/agent\/apps\/(api|worker)\/src\/[A-Za-z0-9._/-]+$/.test(path) ||
  path === 'src/agent/packages/adapters/src/executor.ts';

// Exact files that may travel with a server change; none of them justifies a deploy on its own.
const serverCompanions = new Set([
  'AGENTS.md', 'src/agent/AGENTS.md', 'specs/coordinated-product-release/spec.md',
  'scripts/product-release.mjs', 'scripts/product-release.test.mjs', 'scripts/agent-source.test.mjs',
]);
const accompaniesServer = path => serverCompanions.has(path) ||
  /^src\/agent\/changelog\.d\/[A-Za-z0-9._-]+\.md$/.test(path) ||
  /^src\/agent\/packages\/adapters\/src\/[A-Za-z0-9._/-]+\.test\.ts$/.test(path);

export function isHostedOnlyChange(paths) {
  return paths.some(serverSource) && paths.every(path => serverSource(path) || accompaniesServer(path));
}

function changedPaths(base, revision) {
  return productChanges(process.cwd(), base, revision, { includeMetadata: false });
}

const webReleasePath = 'config/web-release.json';
const webSource = path => /^(src\/agent\/apps\/web|landing)\/src\/[A-Za-z0-9._/-]+$/.test(path);
const hostedSource = path => serverSource(path) || webSource(path);
const hostedPath = path => hostedSource(path) || accompaniesServer(path) ||
  path === webReleasePath || path === 'docs/DEVELOPMENT.md';

// A merged side branch can be an ancestor without ever having been a main release.
function onMainLine(ancestor, revision) {
  return typeof ancestor === 'string' && contains(ancestor, revision) &&
    git('rev-list', '--first-parent', revision, '^' + ancestor + '^1').split('\n').includes(ancestor);
}

// Read the attestation from the exact candidate, including during historical recovery.
// It covers only the named snapshot. All subsequent product changes remain subject
// to the ordinary hosted allowlist. A new product version retires the attestation.
function hostedDelta(release, revision) {
  if (!contains(release.revision, revision) || versionAt(revision) !== release.version) return null;
  if (git('ls-tree', revision, '--', webReleasePath)) {
    const { productRevision, snapshot, previousRevision } = JSON.parse(git('show', revision + ':' + webReleasePath));
    if (productRevision === release.revision) {
      if (!onMainLine(snapshot, revision) || !contains(productRevision, snapshot) ||
          versionAt(snapshot) !== release.version || !onMainLine(previousRevision, productRevision) ||
          previousRevision === productRevision || productReleaseAt(productRevision) !== release.version) return null;
      const previousVersion = productReleaseAt(previousRevision);
      if (!previousVersion || !nextProductVersion(release.version, previousVersion) ||
          !changedPaths(snapshot, revision).every(hostedPath) ||
          !changedPaths(productRevision, snapshot).some(webSource)) return null;
      return { previous: { revision: previousRevision, version: previousVersion } };
    }
  }
  const paths = changedPaths(release.revision, revision);
  return paths.some(hostedSource) && paths.every(hostedPath) ? {} : null;
}

export function hostedBaseline(publicState, release, main) {
  const revision = publicState.agent?.revision;
  if (revision === release.revision) return release;
  if (!contains(revision, main) || !hostedDelta(release, revision)) return release;
  return { ...release, revision, productRevision: release.revision };
}

export function canStartNextProductRelease({ agent, coordinator, desktop }, release) {
  return publicProductMatches({ agent, coordinator }, release) && desktop?.version === release.version;
}

export function recoveryWebBaseline(blockedRevision, servedRevision) {
  if (!shaPattern.test(blockedRevision) || !shaPattern.test(servedRevision)) {
    throw Error('Recovery requires exact blocked and serving revisions');
  }
  try {
    git('merge-base', '--is-ancestor', servedRevision, `${blockedRevision}^1`);
  } catch {
    throw Error('The serving revision must precede the blocked release on main');
  }
  const release = currentProductRelease(servedRevision);
  const baseline = hostedBaseline({ agent: { revision: servedRevision } }, release, servedRevision);
  if (baseline.revision !== servedRevision) throw Error('The serving revision is not a qualified product or hosted release');
  return baseline;
}

// Jarvis refused or ended the deployment, the public web never verified it, or Jarvis rolled it
// back after the web briefly served it. The public checks below still require an earlier web release.
function blockedDeployment(stepConclusion) {
  const request = stepConclusion('Request the deployment of this revision');
  return request === 'failure' || (request === 'success' &&
    (stepConclusion('Verify the public web and coordinator revision') === 'failure' ||
      stepConclusion('Wait for Jarvis to finish the deployment') === 'failure'));
}

function isProductDeployRun(run, release) {
  return run?.path === '.github/workflows/deploy.yml' && run.event === 'push' &&
    run.head_branch === 'main' && run.head_repository?.full_name?.toLowerCase() === repository.toLowerCase() &&
    run.head_sha === release.revision;
}

function hasSplitPublicRelease(publicState, android, release, baseline) {
  const versions = platformVersions(release.version);
  return publicProductMatches(publicState, baseline) && publicState.desktop?.version === release.version &&
    android?.revision === release.revision && android.version === versions.android &&
    android.versionCode === versions.androidVersionCode;
}

export function canReplaceBlockedProductRelease({ publicState, android, run, job }, release, baseline) {
  const stepConclusion = name => job?.steps?.find(step => step.name === name)?.conclusion;
  return isProductDeployRun(run, release) && run.status === 'completed' && run.conclusion === 'failure' &&
    job?.conclusion === 'failure' && blockedDeployment(stepConclusion) &&
    hasSplitPublicRelease(publicState, android, release, baseline);
}

// One-off operator attestation for an acknowledged discard while Actions is still polling Jarvis.
export function canReplaceDiscardedProductRelease({ discardedIntent, publicState, android, run, job }, release, baseline) {
  const stepMatches = (name, status, conclusion) => {
    const step = job.steps?.find(candidate => candidate.name === name);
    return step?.status === status && step.conclusion === conclusion;
  };
  return discardedIntent === '8db6067c-d3d2-4ac5-961c-baffd0b8e887' &&
    release.version === '0.157.1' && release.revision === 'b6ce3f1295f5f5db803e6c8360d3eca0f4ea312d' &&
    baseline.version === '0.157.0' && baseline.revision === 'b1c516cc8efbcfbd60504b210f58d1626c7436db' &&
    isProductDeployRun(run, release) && run.id === 52130613128 && run.run_attempt === 1 &&
    run.status === 'in_progress' && run.conclusion === null &&
    job?.id === 161197960373 && job.name === 'Request Jarvis deployment' &&
    job.status === 'in_progress' && job.conclusion === null &&
    stepMatches("Wait for this commit's CI summary", 'completed', 'success') &&
    stepMatches('Request the deployment of this revision', 'completed', 'success') &&
    stepMatches('Wait for Jarvis to finish the deployment', 'in_progress', null) &&
    stepMatches('Verify the public web and coordinator revision', 'pending', null) &&
    hasSplitPublicRelease(publicState, android, release, baseline);
}

// The coordinator, agent or computer image failed to build, so Jarvis was never asked and
// nothing was published: web, catalogs and Android still serve the preceding release. The
// version is not public anywhere, so a fresh one is safe. Never retry the same tree.
export function canReplaceUnbuiltProductRelease({ publicState, android, run, jobs, windowsTag }, release, baseline) {
  const baselineAndroid = platformVersions(baseline.version);
  const job = name => jobs?.find(item => item.name === name)?.conclusion;
  const imageFailed = jobs?.some(item => /^Publish .+ image$/.test(item.name) && item.conclusion === 'failure');
  return run?.path === '.github/workflows/deploy.yml' && run.event === 'push' &&
    run.head_branch === 'main' && run.head_repository?.full_name?.toLowerCase() === repository.toLowerCase() &&
    run.head_sha === release.revision && run.status === 'completed' && run.conclusion === 'failure' &&
    imageFailed === true && ['skipped', undefined].includes(job('Request Jarvis deployment')) &&
    !windowsTag && canStartNextProductRelease(publicState, baseline) &&
    android?.revision === (baseline.productRevision ?? baseline.revision) &&
    android.version === baselineAndroid.android && android.versionCode === baselineAndroid.androidVersionCode;
}

export function canReplaceStalledProductRelease(
  { publicState, android, run, jobCount, deployCount, installerRunIds, check, windowsTag, now }, release, baseline,
) {
  const baselineAndroid = platformVersions(baseline.version);
  const stale = now - Date.parse(run?.updated_at) >= 60 * 60 * 1000;
  return run?.path === '.github/workflows/installer-release.yml' && run.event === 'push' &&
    run.head_branch === 'main' && run.head_repository?.full_name?.toLowerCase() === repository.toLowerCase() &&
    run.head_sha === release.revision && run.status === 'queued' && run.run_attempt === 1 && stale &&
    jobCount === 0 && deployCount === 0 && installerRunIds.length === 1 && installerRunIds[0] === run.id &&
    check?.name === 'CI summary' && check.head_sha === release.revision && check.app?.slug === 'github-actions' &&
    check.status === 'completed' && check.conclusion === 'success' && !windowsTag &&
    canStartNextProductRelease(publicState, baseline) && android?.revision === (baseline.productRevision ?? baseline.revision) &&
    android.version === baselineAndroid.android && android.versionCode === baselineAndroid.androidVersionCode;
}

// Packaging can fail after Jarvis has already promoted the same release. A fresh
// version is safe only while the old public artifacts are intact and the failed
// workflow never entered publication. Never retry against a different tree.
// `baseline` is what served before the failed release, and `served` is the failed release as
// serving now. Either may be a verified server revision of its own product commit.
export function canReplaceFailedInstallerRelease(
  { run, jobs, deploy, deployJobs = [], check, publicState, android, installerRunIds, publishedRef, draft }, release, baseline,
  served = release,
) {
  const completedPush = (item, workflow) => item?.event === 'push' && item.head_branch === 'main' &&
    item.head_repository?.full_name?.toLowerCase() === repository.toLowerCase() &&
    item.path === '.github/workflows/' + workflow + '.yml' && item.head_sha === release.revision &&
    item.status === 'completed';
  const job = name => jobs.find(item => item.name === name)?.conclusion;
  const desktop = publicState.desktop;
  const installed = platformVersions(baseline.version);
  const failedPackage = deploy?.conclusion === 'success' &&
    (served.productRevision ?? served.revision) === release.revision && served.version === release.version &&
    publicProductMatches(publicState, served) &&
    job('publish') === 'skipped' &&
    jobs.some(item => /^(linux|windows|android|macos) \/ package(?: |$)/.test(item.name) && item.conclusion === 'failure');
  // Image failure precedes both Jarvis and installer publication. Require explicit
  // skipped steps on the original runs and the previous release still serving.
  const publish = jobs.find(item => item.name === 'publish');
  const step = name => publish?.steps?.find(item => item.name === name)?.conclusion;
  const failedImage = deploy?.conclusion === 'failure' && deploy.run_attempt === 1 &&
    deployJobs.some(item => item.name === 'Request Jarvis deployment' && item.conclusion === 'skipped') &&
    deployJobs.some(item => /^Publish (coordinator|agent|computer|supervisor) image$/.test(item.name) &&
      item.conclusion === 'failure' && item.steps?.some(build =>
        build.name.startsWith('Run docker/build-push-action@') && build.conclusion === 'failure')) &&
    publish?.conclusion === 'failure' && step('Require images built from this version commit') === 'failure' &&
    step('Publish only the exact qualified platform set') === 'skipped' && publicProductMatches(publicState, baseline);
  return completedPush(run, 'installer-release') && Number.isSafeInteger(run.id) && run.id > 0 &&
    run.conclusion === 'failure' && run.run_attempt === 1 &&
    installerRunIds.length === 1 && installerRunIds[0] === run.id &&
    job('admit') === 'success' && job('ci') === 'success' &&
    publishedRef === '' && draft === false && completedPush(deploy, 'deploy') && (failedPackage || failedImage) &&
    check?.name === 'CI summary' && check.head_sha === release.revision && check.app?.slug === 'github-actions' &&
    check.status === 'completed' && check.conclusion === 'success' &&
    desktop?.version === baseline.version &&
    android?.revision === (baseline.productRevision ?? baseline.revision) && android.version === installed.android &&
    android.versionCode === installed.androidVersionCode && /^[a-f0-9]{64}$/.test(android.sourceSha256) &&
    desktop.source?.sha256 === android.sourceSha256;
}

async function verifyFailedInstallerRelease(runId, release, publicState, main) {
  if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || process.env.GITHUB_REF !== 'refs/heads/main' ||
      !/^[1-9][0-9]{0,15}$/.test(runId)) {
    throw Error('Installer build recovery requires a manual main dispatch with the original installer run ID');
  }
  const served = hostedBaseline(publicState, release, main);
  const prior = hostedBaseline(
    publicState, currentProductRelease(`${release.revision}^1`), git('rev-parse', `${release.revision}^1`),
  );
  const android = await readPublic('/downloads/android/latest.json');
  const query = `head_sha=${release.revision}&branch=main&event=push`;
  const installers = readGitHub(`actions/workflows/installer-release.yml/runs?${query}`);
  const deploys = readGitHub(`actions/workflows/deploy.yml/runs?${query}`);
  const run = readGitHub(`actions/runs/${runId}`);
  const jobs = readGitHub(`actions/runs/${runId}/jobs?filter=all&per_page=100`);
  const deploy = deploys.workflow_runs[0];
  const deployJobs = deploy?.conclusion === 'failure'
    ? readGitHub(`actions/runs/${deploy.id}/jobs?filter=all&per_page=100`) : null;
  const checks = readGitHub(`commits/${release.revision}/check-runs?check_name=CI%20summary&per_page=100`);
  const check = checks.check_runs.filter(item => item.app?.slug === 'github-actions').sort((a, b) => b.id - a.id)[0];
  const tag = `desktop-v${release.version}-windows-preview`;
  const publishedRef = git('ls-remote', '--tags', '--refs', 'origin', 'refs/tags/' + tag, 'refs/tags/v' + release.version);
  // The release API by tag can hide drafts. Read all pages with the release workflow's token.
  const drafts = execFileSync('gh', ['api', '--paginate', `repos/${repository}/releases?per_page=100`,
    '--jq', '.[] | select(.draft) | .tag_name'], { encoding: 'utf8' }).split(/\r?\n/);
  if (String(run.id) !== runId || installers.total_count !== 1 || deploys.total_count !== 1 ||
      (deployJobs && deployJobs.total_count !== deployJobs.jobs.length) ||
      jobs.total_count !== jobs.jobs.length || !canReplaceFailedInstallerRelease({
        run, jobs: jobs.jobs, deploy, deployJobs: deployJobs?.jobs, check, publicState, android,
        installerRunIds: installers.workflow_runs.map(item => item.id), publishedRef, draft: drafts.includes(tag),
      }, release, prior, served)) {
    throw Error('Require a failed package or image build before publication, successful CI, matching web and installer evidence, and no tag or draft');
  }
  const receipt = `Installer run ${runId} failed before publishing ${release.version}. Jarvis serves ${publicState.agent.revision} and the public installers remain on ${prior.version}. A new version must pass all release gates.\n`;
  console.log(receipt.trim());
  await appendFile(process.env.GITHUB_STEP_SUMMARY, receipt);
}

async function readPublic(path) {
  const response = await fetch('https://www.mycellios.com' + path, {
    cache: 'no-store', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw Error(`Public readiness ${path}: HTTP ${response.status}`);
  return response.json();
}

async function verifyBlockedProductRelease(runId, release, publicState, discardedIntent) {
  if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || !/^[1-9][0-9]{0,15}$/.test(runId)) {
    throw Error('Recovery requires a manual dispatch with a GitHub deployment run ID');
  }
  const endpoint = `actions/runs/${runId}`;
  const run = readGitHub(endpoint);
  if (!Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) throw Error('Invalid deployment run attempt');
  // Runs from before the rename still carry the old job name.
  const requestJob = attempt => readGitHub(`${endpoint}/attempts/${attempt}/jobs`).jobs
    .find(candidate => ['Request Jarvis deployment', 'Request Nucleus deployment'].includes(candidate.name));
  const android = await readPublic('/downloads/android/latest.json');
  const baseline = recoveryWebBaseline(release.revision, publicState.agent?.revision);
  if (discardedIntent) {
    if (String(run.id) !== runId || !canReplaceDiscardedProductRelease({
      discardedIntent, publicState, android, run, job: requestJob(1),
    }, release, baseline)) {
      throw Error('Discard recovery requires the attested Jarvis intent, exact release, active deployment evidence and verified public web and installers');
    }
    const receipt = `Replacing product release ${release.version} (${release.revision}). The operator attested that Jarvis discarded the candidate for intent ${discardedIntent}. GitHub deploy run ${runId} is still polling Jarvis. Web is healthy on ${baseline.version} (${baseline.revision}), and Desktop and Android publish ${release.version}. The replacement must pass normal release gates.\n`;
    console.log(receipt.trim());
    await appendFile(process.env.GITHUB_STEP_SUMMARY, receipt);
    return;
  }
  // A rerun of a rolled-back release gets the same terminal intent back and fails at the
  // request, so the attempt that sent the deployment is the one showing the failed verification.
  let eligible = false;
  for (let attempt = run.run_attempt; attempt >= 1 && !eligible; attempt -= 1) {
    eligible = canReplaceBlockedProductRelease({ publicState, android, run, job: requestJob(attempt) }, release, baseline);
  }
  let unbuilt = false;
  if (!eligible) {
    const windowsTag = git('ls-remote', '--tags', '--refs', 'origin', `refs/tags/desktop-v${release.version}-windows-preview`);
    const jobs = readGitHub(`${endpoint}/attempts/${run.run_attempt}/jobs?per_page=100`);
    unbuilt = jobs.total_count === jobs.jobs.length &&
      canReplaceUnbuiltProductRelease({ publicState, android, run, jobs: jobs.jobs, windowsTag }, release, baseline);
  }
  if (!eligible && !unbuilt) {
    throw Error('Recovery requires a failed public web verification for the installed version, or a failed image build with nothing published, and healthy web on an earlier main release');
  }
  const receipt = `Replacing blocked product release ${release.version} (${release.revision}) after failed deploy run ${runId}. Web is healthy on ${baseline.version} (${baseline.revision}). The new version must pass normal release gates.\n`;
  console.log(receipt.trim());
  await appendFile(process.env.GITHUB_STEP_SUMMARY, receipt);
}

async function verifyStalledProductRelease(runId, release, publicState) {
  if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || !/^[1-9][0-9]{0,15}$/.test(runId)) {
    throw Error('Stalled release recovery requires a manual dispatch with the original installer run ID');
  }
  const baseline = hostedBaseline(publicState, currentProductRelease(`${release.revision}^1`), git('rev-parse', `${release.revision}^1`));
  const android = await readPublic('/downloads/android/latest.json');
  const push = `head_sha=${release.revision}&branch=main&event=push`;
  const run = readGitHub(`actions/runs/${runId}`);
  const jobs = readGitHub(`actions/runs/${runId}/jobs?filter=all&per_page=1`);
  const deploy = readGitHub(`actions/workflows/deploy.yml/runs?${push}`);
  const installers = readGitHub(`actions/workflows/installer-release.yml/runs?${push}`);
  const checks = readGitHub(`commits/${release.revision}/check-runs?check_name=CI%20summary&per_page=100`);
  const check = checks.check_runs.filter(item => item.app?.slug === 'github-actions').sort((a, b) => b.id - a.id)[0];
  const windowsTag = git('ls-remote', '--tags', '--refs', 'origin', `refs/tags/desktop-v${release.version}-windows-preview`);
  if (!canReplaceStalledProductRelease({
    publicState, android, run, jobCount: jobs.total_count, deployCount: deploy.total_count,
    installerRunIds: installers.workflow_runs.map(item => item.id), check, windowsTag, now: Date.now(),
  }, release, baseline)) {
    throw Error('Stalled recovery requires a verified release commit, an hour-old queued installer with no jobs, no Jarvis deploy run or Windows tag, and the preceding version healthy across all public surfaces');
  }
  const receipt = `Installer run ${runId} for ${release.version} (${release.revision}) never started. Jarvis and the catalogs still serve ${baseline.version} (${baseline.revision}). The replacement must pass the normal release gates.\n`;
  console.log(receipt.trim());
  await appendFile(process.env.GITHUB_STEP_SUMMARY, receipt);
}

async function readServerState() {
  const [agent, coordinator] = await Promise.all([
    readPublic('/agent/ready').catch(() => null),
    readPublic('/ready').catch(() => null),
  ]);
  return { agent, coordinator };
}

async function readPublicState() {
  const [server, desktop] = await Promise.all([
    readServerState(),
    readPublic('/public/v1/desktop-downloads').catch(() => null),
  ]);
  return { ...server, desktop };
}

async function admitNextProductRelease(main) {
  const release = currentProductRelease(main);
  const publicState = await readPublicState();
  const failedRun = process.env.FAILED_DEPLOY_RUN;
  const discardedIntent = process.env.DISCARDED_INTENT;
  const stalledRun = process.env.STALLED_INSTALLER_RUN;
  const failedInstaller = process.env.FAILED_INSTALLER_RUN;
  const baseline = hostedBaseline(publicState, release, main);
  let ready = canStartNextProductRelease(publicState, baseline);
  if ([failedRun, stalledRun, failedInstaller].filter(Boolean).length > 1) throw Error('Choose a single release recovery mode');
  if (discardedIntent && (!failedRun || process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
      process.env.GITHUB_REF !== 'refs/heads/main')) {
    throw Error('Discard recovery requires a manual main dispatch with failed_deploy_run and discarded_intent');
  }
  if (failedRun) {
    await verifyBlockedProductRelease(failedRun, release, publicState, discardedIntent);
    ready = true;
  } else if (failedInstaller) {
    await verifyFailedInstallerRelease(failedInstaller, release, publicState, main);
    ready = true;
  } else if (stalledRun) {
    await verifyStalledProductRelease(stalledRun, release, publicState);
    ready = true;
  } else {
    if (ready && isHostedOnlyChange(changedPaths(release.revision, main))) {
      console.log('Only server changes are waiting; retaining notes for the next native release.');
      await appendFile(process.env.GITHUB_OUTPUT, 'ready=false\n');
      return;
    }
    console.log(ready
      ? `Current product version ${release.version} (${release.revision}) is public.`
      : `Deferring release notes until ${release.version} (${release.revision}) is public across web and Desktop.`);
  }
  await appendFile(process.env.GITHUB_OUTPUT, `ready=${ready}\n`);
}

// A documentation push does not start another delivery. Keep the queued candidate
// only while it is on main's first-parent line and no release input has changed.
function admitsQueuedRevision(revision, main) {
  if (!shaPattern.test(revision) || !shaPattern.test(main)) return false;
  if (revision === main) return true;
  return onMainLine(revision, main) && git('diff', '--name-only', '--no-renames', '-z', revision, main, '--')
    .split('\0').filter(Boolean).every(file => file === 'AGENTS.md' || file === 'README.md' ||
      /^(docs|specs)\/[A-Za-z0-9._/-]+\.md$/.test(file));
}

function hostedCandidate(revision, main) {
  if (!admitsQueuedRevision(revision, main) || productReleaseAt(revision)) return null;
  const release = currentProductRelease(main);
  const changes = changedPaths(git('rev-parse', revision + '^1'), revision);
  // A cumulative web diff must not retrigger deployment on every documentation push.
  const sourceChanged = changes.some(hostedSource);
  if (!sourceChanged && !changes.includes(webReleasePath)) return null;
  const delta = hostedDelta(release, revision);
  if (!delta || (!sourceChanged && !delta.previous)) return null;
  return { ...release, ...delta };
}

function matchesHostedBaseline(revision, candidate, publicState) {
  if (candidate.previous && publicProductMatches(publicState, candidate.previous)) return true;
  const baseline = hostedBaseline(publicState, candidate, revision);
  return publicProductMatches(publicState, baseline) && contains(baseline.revision, revision);
}

export function hostedReleaseVersion(revision, main, publicState) {
  const candidate = hostedCandidate(revision, main);
  return candidate && matchesHostedBaseline(revision, candidate, publicState) ? candidate.version : '';
}

async function assertHostedRelease(revision, expected) {
  let candidate;
  for (let attempt = 0; attempt < 90; attempt++) {
    git('fetch', 'origin', 'main:refs/remotes/origin/main', '--no-tags');
    const main = git('rev-parse', 'origin/main');
    if (!expected || !admitsQueuedRevision(revision, main)) break;
    candidate ??= hostedCandidate(revision, main);
    if (candidate?.version !== expected) break;
    const publicState = await readServerState();
    if (matchesHostedBaseline(revision, candidate, publicState)) return;
    const served = publicState.agent?.revision;
    if (served !== revision && contains(revision, served)) break;
    await sleep(20_000);
  }
  throw Error('Hosted release no longer matches the protected branch and healthy published version');
}

async function verifyPublicProduct(revision, version, hosted = false) {
  let agent, coordinator;
  for (let attempt = 0; attempt < 90; attempt++) {
    ({ agent, coordinator } = await readServerState());
    if (publicProductMatches({ agent, coordinator }, { revision, version })) {
      const receipt = hosted
        ? `Mycellios hosted revision ${revision} (${version}): web and coordinator ready.\n`
        : `Mycellios ${version} (${revision}): web and coordinator ready.\n`;
      console.log(receipt.trim());
      await appendFile(process.env.GITHUB_STEP_SUMMARY, receipt);
      return;
    }
    await sleep(20_000);
  }
  const prefix = hosted ? 'Hosted release' : 'Product release';
  throw Error(`${prefix} ${version} (${revision}); web not verified. Agent: ${agent?.revision ?? 'unavailable'}, coordinator: ${coordinator?.revision ?? 'unavailable'}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const command = process.argv[2];
  const revision = process.env.GITHUB_SHA;
  const head = git('rev-parse', 'HEAD');
  if (!['admit-next', 'recheck-stalled', 'recheck-failed-installer'].includes(command) && (!shaPattern.test(revision) || head !== revision)) {
    throw Error('Release checkout differs from Actions revision');
  }
  switch (command) {
    case 'admit-next':
      // Push and completion events may be older than the latest main checkout.
      await admitNextProductRelease(head);
      break;
    case 'recheck-failed-installer':
      await verifyFailedInstallerRelease(
        process.env.FAILED_INSTALLER_RUN, currentProductRelease('origin/main'), await readPublicState(),
        git('rev-parse', 'origin/main'),
      );
      break;
    case 'recheck-stalled':
      await verifyStalledProductRelease(
        process.env.STALLED_INSTALLER_RUN, currentProductRelease('origin/main'), await readPublicState(),
      );
      break;
    case 'plan': {
      const version = productReleaseAt(revision);
      await appendFile(process.env.GITHUB_OUTPUT, `version=${version}\n`);
      if (!version) console.log('This commit does not introduce a product version');
      break;
    }
    case 'plan-hosted': {
      git('fetch', 'origin', 'main:refs/remotes/origin/main', '--no-tags');
      const candidate = hostedCandidate(revision, git('rev-parse', 'origin/main'));
      await appendFile(process.env.GITHUB_OUTPUT, `version=${candidate?.version ?? ''}\n`);
      break;
    }
    case 'assert-hosted':
      await assertHostedRelease(revision, process.env.HOSTED_PRODUCT_VERSION);
      break;
    case 'assert-current':
      git('fetch', 'origin', 'main:refs/remotes/origin/main', '--no-tags');
      assertProductReleaseOnMain(revision, process.env.PRODUCT_VERSION, git('rev-parse', 'origin/main'));
      break;
    case 'verify-web':
      await verifyPublicProduct(revision, productReleaseAt(revision));
      break;
    case 'verify-hosted':
      await verifyPublicProduct(revision, versionAt(revision), true);
      break;
    default:
      throw Error('Unknown product release operation');
  }
}
