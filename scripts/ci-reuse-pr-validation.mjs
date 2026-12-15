// A squash-merged pull request lands on main with the same file tree its head had.
// When that is provably the case and the head's own CI run already succeeded, running
// the identical validation again on main only delays the deployment. Any doubt (no single
// merged pull request, a different tree, a missing, running or failed run) falls back to
// the complete validation: this script can skip work, never approve anything new.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const workflow = 'ci.yml';

export function findReusableValidation({ repo, sha, api, git }) {
  const no = reason => ({ reuse: false, reason });
  const pulls = api(`repos/${repo}/commits/${sha}/pulls?per_page=10`)
    .filter(pull => pull.merged_at && pull.merge_commit_sha === sha && pull.base?.ref === 'main');
  if (pulls.length !== 1) return no(`${pulls.length} merged pull requests produced this commit`);
  const [pull] = pulls;
  const head = pull.head?.sha;
  if (!/^[a-f0-9]{40}$/.test(head ?? '')) return no('the pull request head is unknown');
  if (pull.head.repo?.full_name !== repo) return no('the pull request head lives in another repository');
  git(['fetch', '--no-tags', '--depth=1', 'origin', `refs/pull/${pull.number}/head`]);
  if (git(['rev-parse', 'FETCH_HEAD']).trim() !== head) return no('the pull request head moved while fetching it');
  const merged = git(['rev-parse', `${sha}^{tree}`]).trim();
  const tested = git(['rev-parse', `${head}^{tree}`]).trim();
  if (merged !== tested) return no(`the merged tree ${merged} differs from the validated head tree ${tested}`);
  const runs = api(`repos/${repo}/actions/workflows/${workflow}/runs?head_sha=${head}&event=pull_request&per_page=30`)
    .workflow_runs.filter(run => run.head_sha === head);
  const latest = runs.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  if (!latest) return no('the pull request head has no validation run');
  if (latest.status !== 'completed' || latest.conclusion !== 'success')
    return no(`the latest validation run ${latest.id} is ${latest.status}/${latest.conclusion}`);
  return { reuse: true, reason: 'identical tree already validated', pull: pull.number, head, tree: merged, run: latest.id, url: latest.html_url };
}

function main() {
  const env = process.env;
  const out = line => env.GITHUB_OUTPUT && appendFileSync(env.GITHUB_OUTPUT, line + '\n');
  const summary = text => env.GITHUB_STEP_SUMMARY && appendFileSync(env.GITHUB_STEP_SUMMARY, text + '\n');
  out('reused=false');
  try {
    if (env.GITHUB_EVENT_NAME !== 'push' || env.GITHUB_REF !== 'refs/heads/main') return;
    const api = path => JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
    const git = args => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    const found = findReusableValidation({ repo: env.GITHUB_REPOSITORY, sha: env.GITHUB_SHA, api, git });
    if (!found.reuse) {
      console.log(`Running the complete validation: ${found.reason}.`);
      summary(`Complete validation runs on this commit: ${found.reason}.`);
      return;
    }
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
    mkdirSync('.ci', { recursive: true });
    writeFileSync('.ci/proportional-receipt.json', JSON.stringify({
      head: env.GITHUB_SHA, base: event.before, files: [], agent: JSON.parse(readFileSync('config/agent-release.json')), status: 'passed',
      reused: { pullRequest: found.pull, head: found.head, tree: found.tree, run: found.run, url: found.url },
      checks: [{ label: `validation reused from pull request #${found.pull} (run ${found.run}): identical file tree`, status: 'passed' }],
      omitted: ['validation re-run on the merged commit (the identical tree passed on the pull request head)', 'full suites and global transitive Agent test discovery',
        'security scans', 'cross-platform packaging', 'physical device tests', 'live provider/database qualification', 'release build', 'deployment', 'production health verification'],
    }, null, 2) + '\n');
    summary(`## Proportional validation: reused\n\nTree \`${found.tree}\` is identical to the head of #${found.pull}, whose validation [run ${found.run}](${found.url}) succeeded. Nothing was re-run on this commit; release builds, Jarvis restore, QA and health checks still run.`);
    console.log(`Reusing run ${found.run} of #${found.pull}: identical tree ${found.tree}.`);
    out('reused=true');
  } catch (error) {
    console.log(`Running the complete validation: ${error.message}`);
    summary(`Complete validation runs on this commit: ${error.message}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
