import {pathToFileURL} from 'node:url';

// Watches the coordinated installer release for platform jobs that never get a runner (GitHub's
// hosted macOS pool is sometimes saturated) or that run far longer than their own timeout.
// A job that has waited for a runner too long is retried once the run has nothing else in
// progress: cancel the run, wait until it is completed, then re-run only its failed jobs. That
// keeps the same run and commit, so the installer-publication group, the version order and the
// single `publish` job are untouched, and finished platform builds are reused. Retries are
// bounded; afterwards (and for hung jobs) it only alerts.
export const LIMITS = {queueMs: 15 * 60e3, runMs: 60 * 60e3, maxAttempts: 4, repeatMs: 60 * 60e3, windowMs: 10 * 60e3};
// Only the platform package builders wait for a hosted runner; other jobs queue behind their needs or gates.
const PLATFORM_BUILD = /^(windows|linux|macos|android) \/ package/;
const minutes = ms => Math.round(ms / 60e3);
const age = (now, iso) => (iso ? now - Date.parse(iso) : 0);
// Repeats an alert about the same situation about once an hour without keeping any state.
const due = (ms, limit, l) => ms >= limit && (ms - limit) % l.repeatMs < l.windowMs;

export function plan({run, jobs, now = Date.now(), limits = LIMITS}) {
  const where = `${run.display_title ?? 'installer release'} (${String(run.head_sha).slice(0, 8)}, run ${run.id}, intento ${run.run_attempt})`;
  if (!['queued', 'in_progress'].includes(run.status)) return {action: 'none', reason: 'run not active'};
  const waiting = jobs.filter(j => PLATFORM_BUILD.test(j.name) && j.status === 'queued' && !j.runner_name && age(now, j.created_at) >= limits.queueMs)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const running = jobs.filter(j => j.status === 'in_progress');
  if (waiting.length) {
    const job = waiting[0], waited = age(now, job.created_at);
    if (jobs.some(j => j.name === 'publish' && (j.status === 'in_progress' || j.conclusion === 'success')))
      return {action: 'none', reason: 'publication already started'};
    if (running.length) return {action: 'wait', reason: `${running.length} job(s) still running`, job};
    if (run.run_attempt >= limits.maxAttempts)
      return due(waited, limits.queueMs, limits)
        ? {action: 'alert', kind: 'exhausted', job, text: `🔴 ${job.name} lleva ${minutes(waited)} min en cola sin runner y ya se agotaron los reintentos (${run.run_attempt} intentos). Release ${where}. Hace falta intervenir.`}
        : {action: 'none', reason: 'retries exhausted, alert not due'};
    return {action: 'rerun', job, text: `🟠 ${job.name} llevaba ${minutes(waited)} min en cola sin runner. Se relanza solo ese trabajo (intento ${run.run_attempt + 1} de ${limits.maxAttempts}). Release ${where}.`};
  }
  const hung = running.filter(j => age(now, j.started_at) >= limits.runMs).sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at))[0];
  if (hung && due(age(now, hung.started_at), limits.runMs, limits))
    return {action: 'alert', kind: 'hung', job: hung, text: `🔴 ${hung.name} lleva ${minutes(age(now, hung.started_at))} min en ejecución, más de lo normal. No se toca: revisar. Release ${where}.`};
  return {action: 'none', reason: 'nothing stuck'};
}

const api = async (path, {method = 'GET', token = process.env.GH_TOKEN} = {}) => {
  const r = await fetch(`https://api.github.com/repos/Mycellios/mycellios/${path}`, {method, redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: {authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28'}});
  if (!r.ok) throw Error(`GitHub ${method} ${path.split('?')[0]} answered ${r.status}`);
  return r.status === 204 || r.status === 202 ? null : r.json();
};

// Telegram goes through the repository secrets TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID. Never log them.
export async function notify(text, env = process.env) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return false;
  try {
    const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {method: 'POST', signal: AbortSignal.timeout(20000),
      headers: {'content-type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({chat_id: env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: 'true'})});
    return r.ok;
  } catch { return false; }
}

async function waitCompleted(id) {
  for (let i = 0; i < 30; i++) {
    const run = await api(`actions/runs/${id}`);
    if (run.status === 'completed') return run;
    await new Promise(r => setTimeout(r, 10000));
  }
  throw Error(`Run ${id} did not complete after cancellation`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dry = process.env.DRY_RUN === 'true';
  const runs = [];
  for (const status of ['queued', 'in_progress'])
    runs.push(...(await api(`actions/workflows/installer-release.yml/runs?event=push&branch=main&status=${status}&per_page=20`)).workflow_runs);
  let failed = false;
  for (const run of runs) {
    const {jobs} = await api(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
    const decision = plan({run, jobs});
    console.log(`run ${run.id} attempt ${run.run_attempt}: ${decision.action}${decision.reason ? ` (${decision.reason})` : ''}`);
    if (decision.action === 'alert') {
      if (dry) console.log(decision.text);
      else if (!(await notify(decision.text))) { console.log(`::error::${decision.text}`); failed = true; }
    } else if (decision.action === 'rerun' && dry) console.log(`[dry run] would cancel and re-run failed jobs: ${decision.text}`);
    else if (decision.action === 'rerun') {
      // Re-check just before acting: the run must be unchanged and still have nothing in progress.
      const current = await api(`actions/runs/${run.id}`);
      const again = plan({run: current, jobs: (await api(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`)).jobs});
      if (current.run_attempt !== run.run_attempt || again.action !== 'rerun') { console.log('Run changed; nothing done.'); continue; }
      await api(`actions/runs/${run.id}/cancel`, {method: 'POST'});
      const done = await waitCompleted(run.id);
      if (done.run_attempt !== run.run_attempt) { console.log('A newer attempt already exists; nothing more done.'); continue; }
      await api(`actions/runs/${run.id}/rerun-failed-jobs`, {method: 'POST'});
      if (!(await notify(decision.text))) console.log(`::notice::${decision.text}`);
    }
  }
  if (failed) process.exitCode = 1;
}
