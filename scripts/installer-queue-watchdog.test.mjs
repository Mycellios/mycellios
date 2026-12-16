import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {plan, notify, LIMITS} from './installer-queue-watchdog.mjs';

const now = Date.parse('2026-12-16T10:00:00Z');
const ago = min => new Date(now - min * 60e3).toISOString();
const run = (extra = {}) => ({id: 1, status: 'in_progress', head_sha: 'c40abf4f58f78755dfe69d7674c7666c531e0b2f', display_title: 'Release Desktop 0.110.0', run_attempt: 1, ...extra});
const mac = (min, extra = {}) => ({name: 'macos / package (arm64, macos-15, arm64, mac-arm64)', status: 'queued', runner_name: '', created_at: ago(min), ...extra});
const done = name => ({name, status: 'completed', conclusion: 'success'});
const idle = [done('admit'), done('ci'), done('linux / package'), done('macos / package (x64, macos-26-intel, x86_64, mac)'), {name: 'publish', status: 'queued', created_at: ago(30)}];

test('a platform job that got a runner or has queued briefly is left alone', () => {
  assert.equal(plan({run: run(), jobs: [...idle, mac(14)], now}).action, 'none');
  assert.equal(plan({run: run(), jobs: [...idle, mac(40, {status: 'in_progress', runner_name: 'GitHub Actions 1', started_at: ago(10)})], now}).action, 'none');
});

test('a job queued without a runner for the limit is retried once nothing else runs', () => {
  const d = plan({run: run(), jobs: [...idle, mac(16)], now});
  assert.equal(d.action, 'rerun');
  assert.match(d.text, /intento 2 de 4/);
  assert.equal(plan({run: run(), jobs: [...idle, mac(16), {name: 'windows / package', status: 'in_progress', started_at: ago(5)}], now}).action, 'wait');
});

test('it never touches a run whose publication started or finished', () => {
  for (const publish of [{name: 'publish', status: 'in_progress'}, {name: 'publish', status: 'completed', conclusion: 'success'}])
    assert.equal(plan({run: run(), jobs: [done('admit'), publish, mac(30)], now}).action, 'none');
});

test('retries are bounded and exhaustion alerts about once an hour', () => {
  const spent = run({run_attempt: LIMITS.maxAttempts});
  assert.equal(plan({run: spent, jobs: [...idle, mac(16)], now}).action, 'alert');
  assert.equal(plan({run: spent, jobs: [...idle, mac(30)], now}).action, 'none');
  assert.equal(plan({run: spent, jobs: [...idle, mac(76)], now}).action, 'alert');
  assert.equal(plan({run: run({run_attempt: 3}), jobs: [...idle, mac(16)], now}).action, 'rerun');
});

test('a job running for more than an hour only alerts', () => {
  const hung = {name: 'macos / package (x64, macos-26-intel, x86_64, mac)', status: 'in_progress', runner_name: 'GitHub Actions 2', started_at: ago(61)};
  assert.equal(plan({run: run(), jobs: [done('admit'), hung], now}).action, 'alert');
  assert.equal(plan({run: run(), jobs: [done('admit'), {...hung, started_at: ago(30)}], now}).action, 'none');
});

test('inactive runs are ignored and alerts need a local alert command', async () => {
  assert.equal(plan({run: run({status: 'completed'}), jobs: [mac(60)], now}).action, 'none');
  assert.equal(await notify('x', {}), false);
  assert.equal(await notify('x', {ALERT_COMMAND: '/nonexistent/alert'}), false);
  assert.equal(await notify('x', {ALERT_COMMAND: '/bin/true'}), true);
});

test('the watchdog workflow can only retry runs, with narrow permissions and no secrets in its script', () => {
  const workflow = readFileSync('.github/workflows/installer-queue-watchdog.yml', 'utf8');
  assert.match(workflow, /^permissions: \{\}$/m);
  assert.match(workflow, /permissions:\n      actions: write\n      contents: read/);
  assert.ok(workflow.includes("github.repository == 'Mycellios/mycellios'"));
  assert.match(workflow, /concurrency:\n  group: installer-queue-watchdog\n  cancel-in-progress: false/);
  assert.doesNotMatch(workflow, /id-token|packages: write|contents: write|pull_request/);
  const script = readFileSync('scripts/installer-queue-watchdog.mjs', 'utf8');
  assert.ok(script.includes('rerun-failed-jobs') && !script.includes('/rerun`') && !script.includes('releases'));
  assert.doesNotMatch(script + workflow, /TELEGRAM|secrets\./);
  assert.doesNotMatch(workflow, /schedule:|cron:/);
});
