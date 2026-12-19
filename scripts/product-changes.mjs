import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { delivery, withAgent } from './agent-source.mjs';

const source = 'config/agent-source.json';
const release = 'config/agent-release.json';
const diff = (git, from, to) => git(['diff', '--no-renames', '--name-only', '-z', from, to, '--'])
  .toString().split('\0').filter(Boolean);
const has = (git, ref, file) => git(['ls-tree', ref, '--', file]).length > 0;

// Compare the actual product trees. Switching from the old monorepo to a pin
// must neither report 5,000 deletions nor hide changes behind two JSON files.
export function productChanges(root, base, head, { origin, check = false, includeMetadata = true } = {}) {
  const local = args => execFileSync('git', args, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
  const paths = diff(local, base, head);
  if (!has(local, head, release) || !paths.some(file => file === release || file === source || file.startsWith('src/agent/')))
    return paths;
  return withAgent(root, origin, context => {
    const { git } = context;
    const after = delivery(context, head);
    const before = has(local, base, release) ? delivery(context, base).tree
      : local(['rev-parse', base + ':src/agent']).toString().trim();
    if (has(local, base, source)) {
      const oldPin = JSON.parse(local(['show', base + ':' + source]));
      git(['merge-base', '--is-ancestor', oldPin.commit, after.pin.commit]);
    }
    if (check) git(['diff', '--check', before, after.tree, '--']);
    const changes = paths.filter(file => {
      if (file === source || file === release) return includeMetadata;
      return !file.startsWith('src/agent/') || file === 'src/agent/README' ||
        (file.startsWith('src/agent/changelog.d/') && file !== 'src/agent/changelog.d/README.md');
    });
    for (const file of diff(git, before, after.tree)) changes.push('src/agent/' + file);
    return [...new Set(changes)].sort();
  });
}

const migrations = 'src/agent/packages/db/prisma/migrations';

// The history import moved packages/ under src/agent/ in one commit. Until
// Agent adds its first migration there, replay the actual last SQL addition
// from Engine only if its complete migration tree is identical to the pin.
function replayHistory({ git, local }, commit) {
  const lastAddition = (repo, ref) => repo(['log', '-1', '--diff-filter=A', '--format=%H', ref, '--',
    migrations + '/*/migration.sql']).toString().trim();
  const latest = lastAddition(git, commit);
  if (!latest) throw Error('Missing Agent migration history');
  if (git(['ls-tree', latest + '^1', '--', migrations]).length) return commit;
  const original = lastAddition(local, 'HEAD');
  if (!original || !git(['rev-parse', commit + ':' + migrations]).equals(local(['rev-parse', original + ':' + migrations])))
    throw Error('Cannot establish the original migration history for this Agent tree');
  return original;
}

// The migration check reads old SQL from Git and compares it to the workspace.
// Use Agent history in an isolated index, leaving the Engine checkout untouched.
// Fetch blobs up front here. Git can otherwise fetch one file per request during diff and SQL replay.
export function withMigrationHistory(root, base, run, { origin, replayLatest = false } = {}) {
  return withAgent(root, origin, context => {
    const { git, local, env, scratch } = context;
    const { pin } = delivery(context, 'HEAD');
    const previous = JSON.parse(local(['show', base + ':' + source])).commit;
    git(['merge-base', '--is-ancestor', previous, pin.commit]);
    git(['read-tree', pin.commit]);
    git(['update-ref', '--no-deref', 'HEAD', replayLatest ? replayHistory(context, pin.commit) : pin.commit]);
    return run({ ...env, GIT_DIR: scratch, GIT_WORK_TREE: root, CI_BASE_SHA: previous });
  }, { fullHistory: true });
}

// GitHub sees the pin change, but the expensive platform checks still use
// their original path filters. Unknown filter syntax runs the check in full.
export function affectsQualification(workflow, files) {
  const paths = workflow.split('\n    paths:\n')[1]?.split(/\n(?= {0,4}\S)/)[0];
  if (!paths) return true;
  const patterns = [];
  for (const line of paths.trimEnd().split('\n')) {
    const match = /^      - (['"]?)([A-Za-z0-9_.*\/-]+)\1$/.exec(line);
    if (!match) return true;
    if (match[2] !== source) patterns.push(match[2]);
  }
  return patterns.length === 0 || files.some(file => patterns.some(pattern => posix.matchesGlob(file, pattern)));
}
