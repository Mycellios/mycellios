import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { findReusableValidation } from './ci-reuse-pr-validation.mjs';

const sha = 'a'.repeat(40);
const head = 'b'.repeat(40);
const pull = { number: 7, merged_at: '2026-12-15T07:00:00Z', merge_commit_sha: sha, base: { ref: 'main' }, head: { sha: head, repo: { full_name: 'o/r' } } };
const run = (id, conclusion, created, status = 'completed') => ({ id, head_sha: head, status, conclusion, created_at: created, html_url: `https://example.test/${id}` });

function scenario({ pulls = [pull], runs = [run(1, 'success', '2026-12-15T06:00:00Z')], trees = {}, fetched = head } = {}) {
  const calls = [];
  const api = path => { calls.push(path); return path.includes('/commits/') ? pulls : { workflow_runs: runs }; };
  const git = args => {
    calls.push(args.join(' '));
    if (args[0] === 'fetch') return '';
    if (args[1] === 'FETCH_HEAD') return fetched + '\n';
    return (trees[args[1]] ?? 'tree-1') + '\n';
  };
  return { result: () => findReusableValidation({ repo: 'o/r', sha, api, git }), calls };
}

test('an identical tree whose pull request run succeeded is reused', () => {
  const found = scenario().result();
  assert.equal(found.reuse, true);
  assert.deepEqual([found.pull, found.head, found.run], [7, head, 1]);
});

test('a different tree, even by one file, runs the complete validation', () => {
  const found = scenario({ trees: { [`${sha}^{tree}`]: 'tree-merged', [`${head}^{tree}`]: 'tree-head' } }).result();
  assert.equal(found.reuse, false);
  assert.match(found.reason, /differs/);
});

test('only the latest pull request run counts, and it must be complete and successful', () => {
  const older = run(1, 'success', '2026-12-15T05:00:00Z');
  assert.equal(scenario({ runs: [older, run(2, 'failure', '2026-12-15T06:00:00Z')] }).result().reuse, false);
  assert.equal(scenario({ runs: [older, run(2, null, '2026-12-15T06:00:00Z', 'in_progress')] }).result().reuse, false);
  assert.equal(scenario({ runs: [older, run(2, 'cancelled', '2026-12-15T06:00:00Z')] }).result().reuse, false);
  assert.equal(scenario({ runs: [] }).result().reuse, false);
  assert.equal(scenario({ runs: [{ ...run(3, 'success', '2026-12-15T06:00:00Z'), head_sha: 'c'.repeat(40) }] }).result().reuse, false);
});

test('the commit must come from exactly one merged pull request of this repository', () => {
  assert.equal(scenario({ pulls: [] }).result().reuse, false);
  assert.equal(scenario({ pulls: [pull, { ...pull, number: 8 }] }).result().reuse, false);
  assert.equal(scenario({ pulls: [{ ...pull, merged_at: null }] }).result().reuse, false);
  assert.equal(scenario({ pulls: [{ ...pull, merge_commit_sha: 'd'.repeat(40) }] }).result().reuse, false);
  assert.equal(scenario({ pulls: [{ ...pull, base: { ref: 'other' } }] }).result().reuse, false);
  assert.equal(scenario({ pulls: [{ ...pull, head: { sha: head, repo: { full_name: 'fork/r' } } }] }).result().reuse, false);
});

test('a pull request head that moved while fetching is not trusted', () => {
  assert.equal(scenario({ fetched: 'e'.repeat(40) }).result().reuse, false);
});

test('the workflow runs the reuse step only on main pushes and skips only the validation steps', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(workflow, /id: reuse\n\s+if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'\n\s+continue-on-error: true/);
  const skipped = workflow.match(/if: steps\.reuse\.outputs\.reused != 'true'/g) ?? [];
  assert.equal(skipped.length, 4);
  assert.match(workflow, /Validate changed surfaces remotely\n\s+if: steps\.reuse\.outputs\.reused != 'true'/);
  assert.match(workflow, /Preserve exact-revision validation receipt\n\s+if: always\(\)/);
});
