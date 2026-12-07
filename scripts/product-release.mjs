import { execFileSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { assertMainStillAdmits } from './release-publication.mjs';
import { platformVersions } from './installer-version.mjs';

const packagePath = 'src/agent/apps/desktop/package.json';
const shaPattern = /^[a-f0-9]{40}$/;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

export function nextProductVersion(version, previous) {
  const current = platformVersions(version).desktop.split('.').map(Number);
  const old = platformVersions(previous).desktop.split('.').map(Number);
  const change = current.findIndex((part, index) => part !== old[index]);
  if (change === -1) return '';
  if (current[change] < old[change]) throw Error('The product version cannot go backwards');
  return version;
}

const versionAt = ref => JSON.parse(git('show', `${ref}:${packagePath}`)).version;

export function productReleaseAt(revision) {
  if (!shaPattern.test(revision)) throw Error('Exact product release revision required');
  return nextProductVersion(versionAt(revision), versionAt(`${revision}^1`));
}

export function currentProductRelease(main) {
  const changes = git('log', '--first-parent', '--format=%H', main, '--', packagePath);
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
  const version = productReleaseAt(servedRevision);
  if (!version) throw Error('The serving revision did not introduce a product version');
  return { revision: servedRevision, version };
}

export function canReplaceBlockedProductRelease({ publicState, android, run, job }, release, baseline) {
  const versions = platformVersions(release.version);
  const stepConclusion = name => job?.steps?.find(step => step.name === name)?.conclusion;
  return run.path === '.github/workflows/deploy.yml' && run.event === 'push' &&
    run.head_branch === 'main' && run.head_repository?.full_name.toLowerCase() === 'mycellios/mycellios' &&
    run.head_sha === release.revision && run.status === 'completed' && run.conclusion === 'failure' &&
    job?.conclusion === 'failure' &&
    stepConclusion("Wait for this commit's public installers") === 'success' &&
    stepConclusion('Request the deployment of this revision') === 'success' &&
    stepConclusion('Verify the public web and coordinator revision') === 'failure' &&
    publicProductMatches(publicState, baseline) && publicState.desktop?.version === release.version &&
    android?.revision === release.revision && android.version === versions.android &&
    android.versionCode === versions.androidVersionCode;
}

async function readPublic(path) {
  const response = await fetch('https://www.mycellios.com' + path, {
    cache: 'no-store', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw Error(`Public readiness ${path}: HTTP ${response.status}`);
  return response.json();
}

async function verifyBlockedProductRelease(runId, release, publicState) {
  if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || !/^[1-9][0-9]{0,15}$/.test(runId)) {
    throw Error('Recovery requires a manual dispatch with a GitHub deployment run ID');
  }
  const endpoint = `repos/Mycellios/mycellios/actions/runs/${runId}`;
  const readRun = resource => JSON.parse(execFileSync('gh', ['api', resource], { encoding: 'utf8' }));
  const run = readRun(endpoint);
  if (!Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) throw Error('Invalid deployment run attempt');
  // Runs from before the rename still carry the old job name.
  const requestJob = attempt => readRun(`${endpoint}/attempts/${attempt}/jobs`).jobs
    .find(candidate => ['Request Jarvis deployment', 'Request Nucleus deployment'].includes(candidate.name));
  const android = await readPublic('/downloads/android/latest.json');
  const baseline = recoveryWebBaseline(release.revision, publicState.agent?.revision);
  // A rerun of a rolled-back release gets the same terminal intent back and fails at the
  // request, so the attempt that sent the deployment is the one showing the failed verification.
  let eligible = false;
  for (let attempt = run.run_attempt; attempt >= 1 && !eligible; attempt -= 1) {
    eligible = canReplaceBlockedProductRelease({ publicState, android, run, job: requestJob(attempt) }, release, baseline);
  }
  if (!eligible) {
    throw Error('Recovery requires a failed public web verification for the installed version and healthy web on an earlier main release');
  }
  const receipt = `Replacing blocked product release ${release.version} (${release.revision}) after failed deploy run ${runId}. Web is healthy on ${baseline.version} (${baseline.revision}). The new version must pass normal release gates.\n`;
  console.log(receipt.trim());
  await appendFile(process.env.GITHUB_STEP_SUMMARY, receipt);
}

async function admitNextProductRelease(main) {
  const release = currentProductRelease(main);
  const [agent, coordinator, desktop] = await Promise.all([
    readPublic('/agent/ready').catch(() => null),
    readPublic('/ready').catch(() => null),
    readPublic('/public/v1/desktop-downloads').catch(() => null),
  ]);
  const publicState = { agent, coordinator, desktop };
  const failedRun = process.env.FAILED_DEPLOY_RUN;
  let ready = canStartNextProductRelease(publicState, release);
  if (failedRun) {
    await verifyBlockedProductRelease(failedRun, release, publicState);
    ready = true;
  } else {
    console.log(ready
      ? `Current product version ${release.version} (${release.revision}) is public.`
      : `Deferring release notes until ${release.version} (${release.revision}) is public across web and Desktop.`);
  }
  await appendFile(process.env.GITHUB_OUTPUT, `ready=${ready}\n`);
}

async function verifyPublicProduct(revision, version) {
  let agent, coordinator;
  for (let attempt = 0; attempt < 90; attempt++) {
    [agent, coordinator] = await Promise.all([
      readPublic('/agent/ready').catch(() => null),
      readPublic('/ready').catch(() => null),
    ]);
    if (publicProductMatches({ agent, coordinator }, { revision, version })) {
      const receipt = `Mycellios ${version} (${revision}): web and coordinator ready; installers verified.\n`;
      console.log(receipt.trim());
      await appendFile(process.env.GITHUB_STEP_SUMMARY, receipt);
      return;
    }
    await sleep(20_000);
  }
  throw Error(`Installers verified for ${version} (${revision}); web not verified. Agent: ${agent?.revision ?? 'unavailable'}, coordinator: ${coordinator?.revision ?? 'unavailable'}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const command = process.argv[2];
  const revision = process.env.GITHUB_SHA;
  const head = git('rev-parse', 'HEAD');
  if (command !== 'admit-next' && (!shaPattern.test(revision) || head !== revision)) {
    throw Error('Release checkout differs from Actions revision');
  }
  switch (command) {
    case 'admit-next':
      // Push and completion events may be older than the latest main checkout.
      await admitNextProductRelease(head);
      break;
    case 'plan': {
      const version = productReleaseAt(revision);
      await appendFile(process.env.GITHUB_OUTPUT, `version=${version}\n`);
      if (!version) console.log('This commit does not introduce a product version');
      break;
    }
    case 'assert-current':
      git('fetch', 'origin', 'main:refs/remotes/origin/main', '--no-tags');
      assertProductReleaseOnMain(revision, process.env.PRODUCT_VERSION, git('rev-parse', 'origin/main'));
      break;
    case 'verify-web':
      await verifyPublicProduct(revision, productReleaseAt(revision));
      break;
    default:
      throw Error('Unknown product release operation');
  }
}
