import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { eventBase, planChecks, uncoveredNativeFiles, agentAffectedTestFiles } from './ci-proportional.mjs';
import { affectsQualification } from './product-changes.mjs';
import { ARCHES, DEPLOY_COMPUTER_JOB } from './self-host-images.mjs';

test('isolated native revisions do not block newer builds and common publication stays serialized',()=>{
 const release=readFileSync('.github/workflows/installer-release.yml','utf8');
 assert.ok(release.includes('group: installer-release-${{ github.event.workflow_run.head_sha || github.sha }}'));
 assert.match(release,/publish:[\s\S]*?concurrency:\s+group: installer-publication\s+cancel-in-progress: false\s+queue: max/);
 for(const platform of ['macos','linux-release','windows-release']) {
  const workflow=readFileSync(`.github/workflows/desktop-${platform}.yml`,'utf8');
  assert.ok(workflow.includes('${{ inputs.revision || github.sha }}'));
  assert.ok(!workflow.includes('cancel-in-progress: true'));
 }
});

test('PRE identity verifies Agent and installs pinned dependencies before running only its own tests', () => {
  const files = ['src/agent/scripts/qa_pre_identity.py', 'src/agent/scripts/qa_pre_identity_test.py'];
  const other = ['src/agent/scripts/qa_pre_identity_other.py', 'scripts/qa_pre_identity.py'];
  assert.deepEqual(uncoveredNativeFiles([...files, ...other]), other);
  for (const changed of [[files[0]], [files[1]], files, [...files, 'scripts/salad-pair-receiver.py']]) {
    const plan = planChecks(changed);
    const runs = plan.filter(c => c.args.includes(files[1]));
    assert.equal(runs.length, 1);
    const verify = plan.findIndex(c => c.args[0] === 'scripts/agent-source.mjs');
    const installs = plan.filter(c => c.args.includes('scripts/salad-pair-requirements.txt'));
    assert.equal(installs.length, 1);
    assert.ok(installs[0].args.includes('--require-hashes'));
    assert.equal(runs[0].bin, installs[0].bin);
    assert.ok(verify >= 0 && verify < plan.indexOf(installs[0]) && plan.indexOf(installs[0]) < plan.indexOf(runs[0]));
  }
  assert.ok(!planChecks(other).some(c => c.args.includes(files[1])));
});

test('PRE launcher runs once after Agent verification and only covers its two Python files', () => {
  const files = ['src/agent/scripts/qa_pre_owner_launcher.py', 'src/agent/scripts/qa_pre_owner_launcher_test.py'];
  const other = ['src/agent/scripts/other.py', 'scripts/qa_pre_owner_launcher.py'];
  const script = 'scripts/check-pre-owner-launcher.sh';
  assert.deepEqual(uncoveredNativeFiles([...files, ...other]), other);
  for (const changed of [[files[0]], [files[1]], files, [script]]) {
    const plan = planChecks(changed);
    const runs = plan.filter(c => c.bin === 'bash' && c.args[0] === script);
    assert.equal(runs.length, 1);
    if (changed[0] !== script) {
      const verify = plan.findIndex(c => c.args[0] === 'scripts/agent-source.mjs');
      assert.ok(verify >= 0 && verify < plan.indexOf(runs[0]));
    }
  }
  assert.ok(!planChecks(other).some(c => c.args[0] === script));
});

test('Muse conversion requires container checks and admits only its tested Python files', () => {
  const files = ['media.py', 'check-media.py'].map(name => 'scripts/antseed-muse/' + name);
  const unknown = 'scripts/antseed-muse/other.py';
  assert.deepEqual(uncoveredNativeFiles([...files, unknown]), [unknown]);
  for (const file of [...files, 'scripts/antseed-muse/media.yaml', 'scripts/antseed-muse/trial.mjs']) {
    const plan = planChecks([file]);
    assert.ok(plan.some(c => c.bin === 'node' && c.args.includes('scripts/antseed-muse/trial.test.mjs')));
    for (const script of ['check-container.sh', 'check-media.sh'])
      assert.ok(plan.some(c => c.bin === 'bash' && c.args.includes('scripts/antseed-muse/' + script)));
  }
});

test('AntSeed Whisper runs its bridge tests for either Python file and blocks other Python files', () => {
  const files = ['scripts/antseed-whisper/bridge.py', 'scripts/antseed-whisper/test_bridge.py'];
  const unknown = 'scripts/antseed-whisper/other.py';
  assert.deepEqual(uncoveredNativeFiles([...files, unknown]), [unknown]);
  for (const file of files) {
    const plan = planChecks([file]);
    assert.deepEqual(plan.filter(c => c.bin === 'python3').map(({ cwd, args }) => ({ cwd, args })), [{
      cwd: '.',
      args: ['-I', '-B', '-m', 'unittest', 'discover', '-s', 'scripts/antseed-whisper', '-p', 'test_bridge.py'],
    }], file);
  }
});

test('AntSeed Kitten runs its bridge tests for each admitted Python file', () => {
  const files = ['bridge.py', 'engine.py', 'test_bridge.py'].map(name => 'scripts/antseed-kitten/' + name);
  const unknown = 'scripts/antseed-kitten/other.py';
  assert.deepEqual(uncoveredNativeFiles([...files, unknown]), [unknown]);
  for (const file of files) {
    const plan = planChecks([file]);
    assert.deepEqual(plan.filter(c => c.bin === 'python3').map(({ cwd, args }) => ({ cwd, args })), [{
      cwd: '.',
      args: ['-I', '-B', '-m', 'unittest', 'discover', '-s', 'scripts/antseed-kitten', '-p', 'test_bridge.py'],
    }], file);
  }
});

test('Desktop Turbo checks every helper and the installer without admitting other native scripts', () => {
  const dir = 'src/agent/apps/desktop/scripts';
  const helpers = ['turbo', 'turbo-build', 'turbo-python', 'turbo-lock.py'];
  const tests = ['turbo_test.py', 'turbo_python_test.py'];
  const files = [...helpers, ...tests, 'turbo-prerm', 'turbo-requirements.txt', 'mycellios-turbo.service',
    'linux-installer.mjs', 'linux-installer.test.mjs'].map(name => `${dir}/${name}`);
  const unknown = [`${dir}/turbo-extra.py`, `${dir}/turbo.cpp`, 'src/agent/scripts/turbo-lock.py'];
  assert.deepEqual(uncoveredNativeFiles([...files, ...unknown]), unknown);
  for (const changed of [...files.map(file => [file]), files]) {
    const plan = planChecks(changed);
    const local = plan.filter(c => c.cwd === dir);
    assert.ok(local.some(c => c.bin === 'python3' && c.args.includes('-c') && helpers.every(h => c.args.includes(h))));
    for (const test of tests) assert.ok(local.some(c => c.bin === 'python3' && c.args.at(-1) === test));
    assert.ok(local.some(c => c.bin === 'sh' && c.args.join(' ') === '-n turbo-prerm'));
    assert.equal(plan.filter(c => c.cwd === '.' && c.bin === 'node' &&
      c.args.join(' ') === `--test ${dir}/linux-installer.test.mjs`).length, 1);
  }
});

test('transcription has real Python checks without admitting unrelated native changes', () => {
  const files = ['python/distributed_runtime/transcription_engine.py', 'python/tests/test_transcription_engine.py'];
  const plan = planChecks(files);
  assert.ok(plan.some(c => c.bin === 'python3' && c.args.includes('unittest')));
  assert.ok(plan.some(c => c.bin === 'python3' && c.label.endsWith('syntax')));
  assert.deepEqual(uncoveredNativeFiles(files), []);
  assert.deepEqual(uncoveredNativeFiles([...files, 'python/distributed_runtime/decision_actor.py', 'native/unknown.cpp']),
    ['python/distributed_runtime/decision_actor.py', 'native/unknown.cpp']);
});

test('speculation changes run locked CPU engine and server tests without admitting other runtime files', () => {
  const files = ['python/distributed_runtime/speculation.py', 'python/distributed_runtime/server.py', 'python/tests/test_speculation.py'];
  const plan = planChecks(files);
  assert.ok(plan.some(c => c.args.includes('--require-hashes') && c.args.includes('scripts/wheel-locks/linux-x64-cp312.txt')));
  for (const test of ['test_speculation.py', 'test_engine.py', 'test_server.py']) assert.ok(plan.some(c => c.cwd === 'python' && c.args.includes(test)));
  assert.deepEqual(uncoveredNativeFiles(files), []);
  assert.deepEqual(uncoveredNativeFiles([...files, 'python/distributed_runtime/engine.py']), []);
  assert.deepEqual(uncoveredNativeFiles([...files, 'python/distributed_runtime/cell_stage.py']), ['python/distributed_runtime/cell_stage.py']);
  for (const test of ['test_session_reuse.py', 'test_recovery.py']) assert.ok(planChecks(['python/distributed_runtime/engine.py']).some(c => c.args.includes(test)));
  for (const name of ['lookahead', 'give_way', 'prompt_order', 'turns', 'conversations', 'recovery', 'protocol', 'sampled_words']) {
    const pair = [`python/distributed_runtime/${name}.py`, `python/tests/test_${name}.py`];
    assert.deepEqual(uncoveredNativeFiles(pair), []);
    for (const file of pair) assert.ok(planChecks([file]).some(c => c.args.includes(`test_${name}.py`)), file);
  }
  assert.ok(readFileSync('.github/workflows/ci.yml', 'utf8').includes('python-version: "3.12"'));
});

test('physical stage transport runs both the engine and the GGUF regressions', () => {
  const files = ['python/distributed_runtime/stage.py'];
  assert.deepEqual(uncoveredNativeFiles(files), []);
  const plan = planChecks(files);
  for (const name of ['test_engine.py', 'test_magnitude_lfm2.py', 'test_native_gguf.py']) {
    assert.ok(plan.some(c => c.cwd === 'python' && c.args.includes(name)));
  }
});

test('dense memory policy and its tests independently trigger the GGUF CPU checks', () => {
  for (const file of ['python/distributed_runtime/dense_tiering.py', 'python/tests/test_dense_tiering.py']) {
    assert.deepEqual(uncoveredNativeFiles([file]), []);
    const plan = planChecks([file]);
    for (const name of ['test_dense_tiering.py', 'test_native_gguf_disk_tiering.py', 'test_magnitude_moe.py']) {
      assert.ok(plan.some(c => c.cwd === 'python' && c.args.includes(name)), name);
    }
  }
});

test('a change to the native Python runtime checks the modules packaged for the nodes', () => {
  const packaged = c => c.args.includes('scripts/verify-native-python-product-source.mjs');
  for (const file of ['python/distributed_runtime/engine.py', 'python/distributed_runtime/turns.py', 'scripts/native-python-product-policy.mjs'])
    assert.equal(planChecks([file]).filter(packaged).length, 1, file);
  assert.ok(!planChecks(['python/tests/test_turns.py']).some(packaged));
});

test('distributed GGUF helpers and checkpoint control each run their own CPU tests', () => {
  const modules = ['checkpoint_control', 'llama_cpp_draft', 'llama_cpp_rebalance', 'llama_cpp_team'];
  const paths = modules.flatMap(name => {
    const suite = `test_${name}.py`;
    const pair = [`python/distributed_runtime/${name}.py`, `python/tests/${suite}`];
    for (const file of pair) {
      assert.deepEqual(uncoveredNativeFiles([file]), []);
      const plan = planChecks([file]);
      assert.ok(plan.some(c => c.cwd === 'python' && c.args.includes('unittest') && c.args.includes(suite)), file);
      assert.equal(plan.some(c => c.args.includes('--require-hashes')), name !== 'checkpoint_control');
    }
    return pair;
  });
  const combined = planChecks(paths);
  for (const name of modules) {
    assert.equal(combined.filter(c => c.args.includes(`test_${name}.py`)).length, 1);
  }
  for (const part of ['link', 'guess', 'memory', 'team_probe']) {
    const file = `python/distributed_runtime/llama_cpp_${part}.py`;
    assert.deepEqual(uncoveredNativeFiles([file]), []);
    assert.ok(planChecks([file]).some(c => c.args.includes('test_llama_cpp_team.py')), file);
  }
  for (const [command, suite] of [['native_gguf_cli', 'test_native_gguf_remote.py'], ['stage_cli', 'test_native_gguf.py']]) {
    const file = `python/distributed_runtime/${command}.py`;
    assert.deepEqual(uncoveredNativeFiles([file]), []);
    assert.ok(planChecks([file]).some(c => c.args.includes(suite)), file);
  }
  const unknown = 'python/distributed_runtime/llama_cpp_unreviewed.py';
  assert.deepEqual(uncoveredNativeFiles([...paths, unknown]), [unknown]);
});

test('LFM2 stages use the focused native GGUF checks', () => {
  const files = ['python/distributed_runtime/magnitude_lfm2.py', 'python/distributed_runtime/magnitude_profiles.py',
    'python/distributed_runtime/magnitude_disk.py', 'python/distributed_runtime/native_gguf_disk_tiering.py', 'python/tests/test_native_gguf_disk_tiering.py',
    'python/distributed_runtime/magnitude_chat.py', 'python/tests/test_magnitude_chat.py',
    'python/distributed_runtime/magnitude_moe_chat.py', 'python/tests/test_magnitude_moe_chat.py',
    'python/distributed_runtime/magnitude_peer.py', 'python/tests/test_magnitude_peer.py',
    'python/distributed_runtime/magnitude_moe.py', 'python/tests/test_magnitude_moe.py',
    'python/distributed_runtime/magnitude_route.py', 'python/distributed_runtime/magnitude_trial.py', 'python/tests/test_magnitude_route.py',
    'python/tests/benchmark_magnitude_lfm2.py', 'python/tests/test_magnitude_lfm2.py', 'python/tests/test_native_gguf.py'];
  assert.deepEqual(uncoveredNativeFiles(files), []);
  const plan = planChecks(files);
  for (const name of ['test_magnitude_chat.py', 'test_magnitude_moe_chat.py', 'test_magnitude_lfm2.py', 'test_magnitude_moe.py', 'test_magnitude_peer.py', 'test_magnitude_route.py', 'test_native_gguf_disk_tiering.py', 'test_native_gguf_remote.py']) {
    assert.ok(plan.some(c => c.cwd === 'python' && c.args.includes(name)));
  }
});

test('llama.cpp stage runtime changes run its locked tests without the speculation suites', () => {
  const files = ['python/distributed_runtime/llama_cpp_runtime.py', 'python/tests/test_llama_cpp_runtime.py'];
  const plan = planChecks(files);
  assert.ok(plan.some(c => c.args.includes('--require-hashes') && c.args.includes('scripts/wheel-locks/linux-x64-cp312.txt')));
  assert.ok(plan.some(c => c.cwd === 'python' && c.args.includes('test_llama_cpp_runtime.py')));
  for (const test of ['test_llama_cpp_stage.py', 'test_native_gguf.py', 'test_llama_cpp_install.py']) assert.ok(plan.some(c => c.cwd === 'python' && c.args.includes(test)));
  assert.deepEqual(uncoveredNativeFiles(['python/distributed_runtime/llama_cpp_install.py']), []);
  assert.deepEqual(uncoveredNativeFiles(['python/distributed_runtime/llama_cpp_stage_runner.py', 'python/distributed_runtime/native_gguf_runtime.py']), []);
  assert.ok(!plan.some(c => c.args.includes('test_engine.py')));
  assert.deepEqual(uncoveredNativeFiles(files), []);
  const both = planChecks([...files, 'python/distributed_runtime/speculation.py']);
  assert.equal(both.filter(c => c.args.includes('--require-hashes')).length, 1);
  assert.ok(both.some(c => c.args.includes('test_engine.py')) && both.some(c => c.args.includes('test_llama_cpp_runtime.py')));
});

test('installer publishing changes execute real signing, catalog and recovery boundaries', () => {
 const files=['deploy/installers/publisher.py','deploy/installers/test_publisher.py', 'deploy/installers/test_early_android.py'];
 const plan=planChecks(files);
 assert.ok(plan.some(c=>c.bin==='python3'&&c.args.includes('unittest')&&c.args.includes('deploy/installers')));
 assert.deepEqual(uncoveredNativeFiles(files),[]);
 assert.deepEqual(uncoveredNativeFiles(['deploy/installers/new-native.py']),['deploy/installers/new-native.py']);
});

test('Kokoro engine changes run its CPU unit tests', () => {
  const files = ['python/tests/test_kokoro_engine.py'];
  assert.deepEqual(uncoveredNativeFiles(files), []);
  assert.ok(planChecks(files).some(c => c.args.includes('test_kokoro_engine.py')));
});
test('model snapshot and profile changes run the bounded download regression', () => {
  const files = ['python/distributed_runtime/model.py', 'python/distributed_runtime/profile.py', 'python/tests/test_profile.py'];
  assert.deepEqual(uncoveredNativeFiles(files), []);
  for (const file of files) {
    const checks = planChecks([file]);
    assert.ok(checks.some(c => c.args.includes('scripts/wheel-locks/linux-x64-cp312.txt')));
    assert.ok(checks.some(c => c.args.includes('test_profile.py')));
  }
});
test('the unified speech service runs its loopback test', () => {
  const files = ['python/distributed_runtime/speech_service.py', 'python/tests/test_speech_service.py', 'python/distributed_runtime/kokoro_cuda_core.py'];
  assert.deepEqual(uncoveredNativeFiles(files), []);
  assert.ok(planChecks(files).some(c => c.args.includes('test_speech_service.py')));
  const zonosFiles = ['python/distributed_runtime/zonos_engine.py', 'python/distributed_runtime/replica_gpu_guard.py', 'python/tests/test_zonos_engine.py'];
  assert.deepEqual(uncoveredNativeFiles(zonosFiles), []);
  assert.ok(planChecks(zonosFiles).some(c => c.args.includes('tests.test_zonos_engine')));
});
test('the stdlib two-host link probe runs its loopback test', () => {
  const files = ['python/distributed_runtime/link_probe.py', 'python/tests/test_link_probe.py'];
  assert.deepEqual(uncoveredNativeFiles(files), []);
  assert.ok(planChecks(files).some(c => c.args.includes('test_link_probe.py') && c.args.includes('-I')));
  assert.deepEqual(uncoveredNativeFiles(['python/distributed_runtime/server_extra.py']), ['python/distributed_runtime/server_extra.py']);
});
test('stage artifact cache and seed source run their CPU tests from the locked wheels', () => {
  const files = ['python/distributed_runtime/stage_artifact_cache.py', 'python/distributed_runtime/stage_seed_source.py', 'python/tests/test_stage_seed_source.py'];
  assert.deepEqual(uncoveredNativeFiles(files), []);
  const checks = planChecks(files);
  assert.ok(checks.some(c => c.args.includes('scripts/wheel-locks/linux-x64-cp312.txt')));
  for (const test of ['test_stage_seed_source.py', 'test_stage_artifact_cache.py']) assert.ok(checks.some(c => c.args.includes(test)));
});
test('documentation requires no dependency installation', () => {
  const plan = planChecks(['docs/DEVELOPMENT.md', 'AGENTS.md']);
  assert.ok(plan.some(c => c.label === 'CI policy tests'));
  assert.ok(plan.some(c => c.label === 'private terms' && c.bin === 'node'));
  assert.ok(plan.some(c => c.args.includes('scripts/verify-ddl-locations.mjs')));
  assert.ok(!plan.some(c => c.bin === 'npm'));
});
test('CSS and translations use the presentation-only fast route', () => {
  const plan = planChecks(['landing/src/styles.css', 'src/agent/apps/web/src/styles.css', 'src/agent/apps/web/src/locales/es/messages.po']);
  assert.ok(!plan.some(c => c.bin === 'npm'));
});
test('changed tests execute directly rather than relying on import discovery', () => {
  const plan = planChecks(['src/agent/apps/web/src/example.test.tsx', 'tests/example.test.ts']);
  assert.ok(plan.some(c => c.label === 'Agent changed tests' && c.args.includes('apps/web/src/example.test.tsx')));
  assert.ok(plan.some(c => c.label === 'root changed tests' && c.args.includes('tests/example.test.ts')));
});
test('Agent web installs its imported root runtime dependencies without unrelated typechecks', () => {
  const plan = planChecks(['src/agent/apps/web/src/pages/Shell.tsx'], ['apps/web/src/pages/Shell.test.tsx']);
  assert.equal(plan.filter(c => c.args[0] === 'ci').length, 2);
  assert.ok(plan.findIndex(c => c.label === 'root locked dependencies') < plan.findIndex(c => c.label === 'Agent web types'));
  assert.ok(!plan.some(c => ['typecheck', 'landing:typecheck', 'mobile:typecheck'].includes(c.label)));
  assert.ok(plan.some(c => c.label === 'Agent web types'));
  assert.ok(!plan.some(c => c.label === 'Agent api types'));
  assert.ok(plan.some(c => c.label === 'Agent affected tests' && c.args.includes('apps/web/src/pages/Shell.test.tsx')));
});
test('shared Agent contracts check all consumers', () => {
  const plan = planChecks(['src/agent/packages/contracts/src/rpc.ts']);
  for (const app of ['web', 'api', 'worker', 'desktop']) assert.ok(plan.some(c => c.label === `Agent ${app} types`));
});

test('Web Push delivery changes run the database race suite with a real fixture', () => {
  const plan = planChecks(['src/agent/packages/adapters/src/web-push.ts', 'src/agent/packages/adapters/src/web-push.postgres.test.ts']);
  assert.ok(plan.some(command => command.args.includes('scripts/verify-web-push-db.mjs')));
  assert.ok(!plan.some(command => command.args.includes('packages/adapters/src/web-push.postgres.test.ts')));
});

test('mobile notification migration runs actual isolated database qualification', () => {
  const plan = planChecks(['src/agent/packages/db/prisma/migrations/20261112110000_mobile_push_devices/migration.sql']);
  assert.ok(plan.some(c => c.args.includes('scripts/verify-notification-devices-db.ts')));
  assert.equal(plan.filter(c => c.args[0] === 'ci').length, 2);
  assert.ok(!planChecks(['src/agent/apps/web/src/pages/Shell.tsx']).some(c => c.args.includes('scripts/verify-notification-devices-db.ts')));
  assert.ok(planChecks(['src/agent/packages/db/src/routine-run-markers.ts']).some(c => c.args.includes('scripts/verify-routine-isolation-db.ts')));
  assert.ok(!planChecks(['src/agent/apps/web/src/pages/Shell.tsx']).some(c => c.args.includes('scripts/verify-routine-isolation-db.ts')));
  assert.ok(planChecks(['src/agent/packages/db/src/conversation-surfaces.ts']).some(c => c.args.includes('scripts/verify-conversation-surfaces-db.ts')));
  assert.ok(!planChecks(['src/agent/apps/web/src/pages/Shell.tsx']).some(c => c.args.includes('scripts/verify-conversation-surfaces-db.ts')));
  assert.ok(planChecks(['src/agent/packages/db/src/message-queue.ts']).some(c => c.args.includes('scripts/verify-message-queue-db.ts')));
  assert.ok(planChecks(['src/agent/packages/db/src/mico-concurrency.ts']).some(c => c.args.includes('scripts/verify-message-queue-db.ts')));
  assert.ok(!planChecks(['src/agent/apps/web/src/pages/Shell.tsx']).some(c => c.args.includes('scripts/verify-message-queue-db.ts')));
  for (const file of ['src/agent/packages/db/src/conversation-branch.ts', 'src/agent/apps/api/src/conversation-branch.ts', 'src/agent/scripts/verify-conversation-branch-db.ts', 'src/agent/packages/db/src/thread-lifecycle.ts'])
    assert.ok(planChecks([file]).some(c => c.args.includes('scripts/verify-conversation-branch-db.ts')), file);
  assert.ok(!planChecks(['src/agent/apps/web/src/pages/Shell.tsx']).some(c => c.args.includes('scripts/verify-conversation-branch-db.ts')));
  for (const file of ['src/agent/packages/db/src/migration-history.ts', 'src/agent/apps/api/src/cli/check-migration-history.ts', 'src/agent/scripts/verify-migration-history-db.ts', 'src/agent/packages/contracts/src/self-host-images.ts'])
    assert.ok(planChecks([file]).some(c => c.args.includes('scripts/verify-migration-history-db.ts')), file);
  assert.ok(!planChecks(['src/agent/apps/web/src/pages/Shell.tsx']).some(c => c.args.includes('scripts/verify-migration-history-db.ts')));
});

test('any new or changed migration is checked against the previous release schema', () => {
  for (const file of ['src/agent/packages/db/prisma/migrations/20261128120000_example/migration.sql', 'src/agent/packages/db/src/migration-compat.ts', 'src/agent/scripts/verify-migration-compat-db.ts'])
    assert.ok(planChecks([file]).some(c => c.args.includes('scripts/verify-migration-compat-db.ts')), file);
  assert.ok(!planChecks(['src/agent/packages/db/src/messages.ts']).some(c => c.args.includes('scripts/verify-migration-compat-db.ts')));
});
test('Agent test files share the existing two-worker budget without serializing discovery', () => {
  const plan = planChecks(['src/agent/apps/web/src/pages/Shell.tsx', 'src/agent/apps/web/src/pages/shell/composer.test.tsx']);
  for (const check of plan.filter(c => c.label === 'Agent changed tests' || c.label === 'Agent affected tests')) {
    assert.equal(check.args[check.args.indexOf('--maxWorkers') + 1], '2');
    assert.ok(!check.args.includes('--no-file-parallelism'));
  }
});
test('API contract changes check renderer and execution consumers', () => {
  const plan = planChecks(['src/agent/apps/api/src/router.ts']);
  for (const app of ['web', 'api', 'worker', 'desktop']) assert.ok(plan.some(c => c.label === `Agent ${app} types`));
});

test('release cover tests load the root image codec after the locked install', () => {
  const file = 'scripts/refill-release-prints.test.mjs';
  const plan = planChecks([file]);
  const install = plan.findIndex(c => c.label === 'root locked dependencies');
  const tests = plan.filter(c => c.label === `test: ${file}`);
  assert.equal(tests.length, 1);
  assert.ok(install >= 0 && plan.indexOf(tests[0]) > install);
});
test('weekly review scripts resolve TypeScript through the locked Agent tsx dependency', () => {
  const files = ['card', 'team'].map(name => `src/agent/scripts/rrhh/${name}.test.mjs`);
  const plan = planChecks(files);
  const install = plan.findIndex(c => c.label === 'Agent locked dependencies');
  const generate = plan.findIndex(c => c.label === 'Prisma client generation (no database connection)');
  assert.ok(install >= 0 && generate > install);
  for (const file of files) {
    const matches = plan.filter(c => c.label === `test: ${file}`);
    assert.equal(matches.length, 1);
    assert.ok(plan.indexOf(matches[0]) > generate);
    assert.deepEqual(matches[0].args, ['src/agent/node_modules/tsx/dist/cli.mjs', '--test', file]);
  }
});

test('Agent script tests run after their locked workspace dependencies', () => {
  const file='src/agent/apps/desktop/scripts/compact-resources.test.mjs';
  const plan=planChecks([file]);
  const installed=plan.findIndex(c=>c.label==='Agent locked dependencies');
  const tested=plan.findIndex(c=>c.label===`test: ${file}`);
  assert.ok(installed>=0 && tested>installed);
  assert.ok(plan.findIndex(c=>c.label===`syntax: ${file}`)<installed);
});
test('root and Agent dependency graphs remain isolated', () => {
  const plan = planChecks(['src/coordinator/main.ts', 'landing/src/App.tsx']);
  assert.ok(plan.some(c => c.label === 'typecheck'));
  assert.ok(plan.some(c => c.label === 'landing:typecheck'));
  assert.ok(!plan.some(c => c.cwd === 'src/agent'));
});

test('managed billing and referral changes qualify actual isolated PostgreSQL accounting', () => {
  for (const file of ['src/economy/managed-purchases.ts', 'src/coordinator/managed-antseed-text.ts', 'src/economy/referrals.ts']) {
    const plan = planChecks([file]);
    const check = plan.find(c => c.label === 'isolated managed wallet and referral PostgreSQL');
    assert.deepEqual(check?.args, ['scripts/test-referrals-postgres.mjs', 'tests/managed-purchases.postgres.test.ts', 'tests/referrals.postgres.test.ts']);
    assert.ok(plan.findIndex(c => c.label === 'root locked dependencies') < plan.indexOf(check));
  }
  assert.ok(!planChecks(['src/agent/apps/web/src/components/AskCard.tsx']).some(c => c.label === 'isolated managed wallet and referral PostgreSQL'));
});
test('related checks do not invoke full suites, build or deployment', () => {
  const plan = planChecks(['src/coordinator/main.ts', 'src/agent/packages/contracts/src/rpc.ts']);
  assert.ok(plan.filter(c => c.label === 'root affected tests').every(c => c.args.includes('related')));
  assert.ok(plan.filter(c => c.label === 'Agent affected tests').every(c => c.args[1] === 'run' && c.args.slice(2, -2).every(f => /\.test\.[jt]sx?$/.test(f))));
  assert.ok(!plan.some(c => c.args.includes('build') || c.args.includes('deploy')));
});
test('each event uses its actual comparison revision', () => {
  const a = 'a'.repeat(40), b = 'b'.repeat(40);
  const never = () => { throw new Error('unexpected fallback'); };
  assert.equal(eventBase('pull_request', { pull_request: { base: { sha: a } } }, b, never), a);
  assert.equal(eventBase('merge_group', { merge_group: { base_sha: a } }, b, never), a);
  assert.equal(eventBase('push', { before: a }, b, never), a);
  assert.equal(eventBase('workflow_dispatch', {}, b, () => a), a);
  assert.throws(() => eventBase('push', { before: 'invalid' }, b, never), /Invalid/);
});
test('Agent image inputs build and boot the image once before the workspace installs', () => {
  const boot = c => c.bin === 'bash' && c.args.includes('src/agent/infra/compose/check-image-boot.sh');
  for (const file of ['src/agent/infra/compose/Dockerfile', 'src/agent/infra/compose/docker-compose.images.yml', '.dockerignore', 'src/agent/.dockerignore', 'package-lock.json', 'src/agent/package-lock.json', 'src/agent/infra/compose/image-manifests.mjs']) {
    const plan = planChecks([file], []);
    assert.equal(plan.filter(boot).length, 1, file);
    const install = plan.findIndex(c => c.args.includes('ci'));
    assert.ok(install === -1 || plan.findIndex(boot) < install, file);
  }
  for (const file of ['src/agent/apps/web/src/pages/Shell.tsx', 'src/agent/apps/api/package.json', 'src/agent/infra/compose/docker-compose.yml', 'docs/DEVELOPMENT.md'])
    assert.ok(!planChecks([file], []).some(boot), file);
  // Building the image is read-only: CI never logs in to or pushes to a registry.
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.doesNotMatch(workflow, /docker\/login-action|packages: write|self-hosted/);
  assert.match(workflow, /node scripts\/agent-source\.mjs --prepare/);
});

test('the assembled Agent image boot check cannot publish', {
  skip: !existsSync('src/agent/package-lock.json') && !process.env.CI,
}, () => {
  assert.doesNotMatch(readFileSync('src/agent/infra/compose/check-image-boot.sh', 'utf8'), /docker (?:push|login)|--push/);
});

test('only the hosted Agent target sets the shared Boat reserve', {
  skip: !existsSync('src/agent/package-lock.json') && !process.env.CI,
}, () => {
  const instructions = readFileSync('src/agent/infra/compose/Dockerfile', 'utf8')
    .split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  // A default Docker build uses the final stage. Even an empty policy would opt in.
  assert.deepEqual(instructions.slice(-3), [
    'FROM runtime AS hosted-boat',
    'ENV BOAT_BUDGET_POLICY=box_20',
    'FROM runtime AS self-host',
  ]);
  assert.ok(!instructions.slice(0, -3).some(line => line.includes('BOAT_BUDGET_POLICY')));
});

test('Agent changes verify the exact upstream tree before builds, including release overlays', () => {
  const verifies = check => check.args[0] === 'scripts/agent-source.mjs';
  for (const file of ['src/agent/CHANGELOG.md', 'src/agent/apps/web/src/App.tsx', 'src/agent/package-lock.json',
    'scripts/agent-source.mjs', 'config/agent-source.json', 'config/agent-release.json']) {
    const plan = planChecks([file], []);
    assert.equal(plan.filter(verifies).length, 1, file);
    const build = plan.findIndex(check => check.bin === 'npm' || check.args.includes('src/agent/infra/compose/check-image-boot.sh'));
    assert.ok(build === -1 || plan.findIndex(verifies) < build, file);
  }
  assert.equal(planChecks(['docs/DEVELOPMENT.md'], []).some(verifies), false);
});

test('workflow validates merge candidates read-only and preserves evidence', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(workflow, /pull_request:/);
  assert.match(workflow, /merge_group:/);
  assert.match(workflow, /name: CI summary/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /node scripts\/ci-proportional.mjs/);
  assert.match(workflow, /if: always\(\)/);
  assert.doesNotMatch(workflow, /pull_request_target|secrets\.|contents: write|checks: write/);
});

test('chat activity runs its focused Chromium fixture on the candidate', () => {
  const browser = c => c.bin === 'node' && c.args.includes('natural-replies.spec.ts');
  for (const file of ['src/agent/apps/web/src/components/TurnActivity.tsx', 'src/agent/apps/web/e2e/natural-replies.spec.ts']) {
    const plan = planChecks([file], []);
    assert.equal(plan.filter(browser).length, 1, file);
    assert.ok(plan.findIndex(c => c.label === 'Chat activity Chromium') < plan.findIndex(browser));
  }
  assert.ok(!planChecks(['src/agent/apps/web/src/lib/web-push.ts'], []).some(browser));
});

test('shared barrels stay scoped while executor regression siblings are included', () => {
 const available=['packages/contracts/src/rpc.test.ts','packages/adapters/src/executor.test.ts','packages/adapters/src/executor-readonly-approval.test.ts','packages/adapters/src/unrelated.test.ts'];
 assert.deepEqual(agentAffectedTestFiles(['packages/contracts/src/index.ts'],available),[]);
 assert.deepEqual(agentAffectedTestFiles(['packages/adapters/src/executor.ts'],available),['packages/adapters/src/executor-readonly-approval.test.ts','packages/adapters/src/executor.test.ts']);
});

test('tool registries keep wire and exposure checks without selecting the whole adapter suite',()=>{
 const files=['executor.test.ts','pi-runtime-field-descriptions.test.ts','pi-runtime.test.ts','index.test.ts','slack-messaging.test.ts'].map(name=>'packages/adapters/src/'+name);
 const selected=agentAffectedTestFiles(['packages/adapters/src/builtin-tools.ts'],files);
 assert.equal(selected.length,4);assert.ok(selected.includes('packages/adapters/src/pi-runtime-field-descriptions.test.ts'));
 assert.ok(!selected.includes('packages/adapters/src/slack-messaging.test.ts'));
});
test('changed Agent tests are not repeated in the affected batch', () => {
 const plan=planChecks(['src/agent/packages/adapters/src/executor.ts','src/agent/packages/adapters/src/executor-readonly-approval.test.ts'],['packages/adapters/src/executor.test.ts','packages/adapters/src/executor-readonly-approval.test.ts']);
 const affected=plan.find(c=>c.label==='Agent affected tests');
 assert.ok(affected.args.includes('packages/adapters/src/executor.test.ts'));
 assert.ok(!affected.args.includes('packages/adapters/src/executor-readonly-approval.test.ts'));
});

test("browser inference settlement changes require isolated real PostgreSQL", () => {
  for (const file of ["src/economy/browser-inference.ts", "src/economy/contribution-credit-wallet.ts", "tests/browser-inference.postgres.test.ts"]) {
    const check = planChecks([file]).find(c => c.label === "isolated browser inference PostgreSQL settlement");
    assert.deepEqual(check?.args, ["scripts/test-referrals-postgres.mjs", "tests/browser-inference.postgres.test.ts"]);
  }
});

test('conversation follow-up retains an isolated real database and delivery gate',()=>{
 const plan=planChecks(['src/agent/packages/db/prisma/migrations/20261115100000_task_followup/migration.sql','src/agent/packages/adapters/src/task-reminders.ts'],[]);
 assert.ok(plan.some(c=>c.args.includes('scripts/verify-task-conversations-route-db.ts')));
 assert.ok(!planChecks(['src/agent/apps/web/src/pages/tasks/tasks.css'],[]).some(c=>c.args.includes('scripts/verify-task-conversations-route-db.ts')));
});

test('conversation lifecycle changes qualify their migration, archive and delete on a real isolated database',()=>{
 for (const file of ['src/agent/packages/db/src/thread-lifecycle.ts','src/agent/apps/api/src/side-threads.ts','src/agent/packages/adapters/src/thread-deletion.ts','src/agent/packages/db/prisma/migrations/20261122120000_thread_lifecycle/migration.sql']) {
  assert.ok(planChecks([file],[]).some(c=>c.args.includes('scripts/verify-thread-lifecycle-db.ts')), file);
 }
 assert.ok(!planChecks(['src/agent/apps/web/src/pages/tasks/tasks.css'],[]).some(c=>c.args.includes('scripts/verify-thread-lifecycle-db.ts')));
});

test('Space members qualify invitations, roles, shared Micos and member isolation on a real isolated database',()=>{
 for (const file of ['src/agent/packages/db/src/space-members.ts','src/agent/apps/api/src/routes/space-members.ts','src/agent/apps/api/src/routes/spaces.ts','src/agent/packages/db/src/scope.ts','src/agent/scripts/verify-space-members-db.ts','src/agent/packages/db/prisma/migrations/20261125100000_space_members/migration.sql','src/agent/packages/db/src/space-members-sharing.ts','src/agent/apps/api/src/routes/shared-micos.ts','src/agent/packages/adapters/src/model-credit-observer.ts','src/agent/packages/db/prisma/migrations/20261125120000_space_member_sharing/migration.sql']) {
  const check=planChecks([file],[]).find(c=>c.args.includes('scripts/verify-space-members-db.ts'));
  assert.deepEqual(check?.args,['node_modules/tsx/dist/cli.mjs','scripts/verify-space-members-db.ts'], file);
 }
 assert.ok(!planChecks(['src/agent/apps/web/src/pages/tasks/tasks.css'],[]).some(c=>c.args.includes('scripts/verify-space-members-db.ts')));
});

test('the routine browser qualifies real Chromium and the supervisor',()=>{
 const file='src/agent/infra/sandboxes/computer/test_page_browser.py';
 const checks=planChecks([file],[]);
 assert.ok(checks.some(check=>check.args.includes('isolated_browser_real')));
 assert.ok(checks.some(check=>check.args.includes('chromium')));
 assert.ok(checks.some(check=>check.args.includes('@mycellios/sandbox-supervisor')));
});

test('workflow version and webhook changes run their isolated database qualification',()=>{
 for (const file of ['src/agent/apps/api/src/workflow-webhooks.ts','src/agent/packages/db/prisma/migrations/20261125210000_workflow_signed_webhooks/migration.sql','src/agent/packages/db/prisma/migrations/20261125200000_workflow_revision_history/migration.sql']) {
  assert.ok(planChecks([file],[]).some(check=>check.args.includes('scripts/verify-workflow-thread-db.ts')),file);
 }
});

test('event waits qualify the deployed CHECK upgrade and automatic return on a real isolated database',()=>{
 for (const file of ['src/agent/packages/db/src/event-waits.ts','src/agent/packages/db/src/work-delegation.ts','src/agent/scripts/verify-autonomy-waits-db.ts','src/agent/packages/db/prisma/migrations/20261116150000_event_wait_delegation_state/migration.sql']) {
  const check=planChecks([file],[]).find(c=>c.args.includes('scripts/verify-autonomy-waits-db.ts'));
  assert.deepEqual(check?.args,['node_modules/tsx/dist/cli.mjs','scripts/verify-autonomy-waits-db.ts']);
 }
 assert.ok(!planChecks(['src/agent/apps/web/src/pages/tasks/tasks.css'],[]).some(c=>c.args.includes('scripts/verify-autonomy-waits-db.ts')));
});

test('resilient work qualifies delegation, reconciliation and task controls on a real isolated database',()=>{
 for (const file of ['src/agent/packages/db/src/work-delegation.ts','src/agent/packages/db/src/work-controls.ts','src/agent/apps/api/src/task-controls.ts','src/agent/apps/api/src/work-controls.ts','src/agent/packages/adapters/src/work-stop-reconciler.ts','src/agent/packages/core/src/work-resources.ts','src/agent/scripts/verify-resilient-work-db.ts','src/agent/packages/db/prisma/migrations/20261104180000_durable_work_delegation/migration.sql']) {
  const check=planChecks([file],[]).find(c=>c.args.includes('scripts/verify-resilient-work-db.ts'));
  assert.deepEqual(check?.args,['node_modules/tsx/dist/cli.mjs','scripts/verify-resilient-work-db.ts'], file);
 }
 for (const file of ['src/agent/apps/mobile/components/task-controls.tsx','src/agent/packages/adapters/src/work-stop-reconciler.test.ts','src/agent/apps/web/src/pages/tasks/tasks.css'])
  assert.ok(!planChecks([file],[]).some(c=>c.args.includes('scripts/verify-resilient-work-db.ts')),file);
});

test('Mico-opened conversations qualify their reports and report recovery on a real isolated database',()=>{
 for (const file of ['src/agent/packages/db/src/agent-tasks.ts','src/agent/packages/core/src/agent-tasks.ts','src/agent/scripts/verify-agent-tasks-db.ts']) {
  const check=planChecks([file],[]).find(c=>c.args.includes('scripts/verify-agent-tasks-db.ts'));
  assert.deepEqual(check?.args,['node_modules/tsx/dist/cli.mjs','scripts/verify-agent-tasks-db.ts'], file);
 }
 assert.ok(!planChecks(['src/agent/packages/adapters/src/executor-agent-tasks.test.ts'],[]).some(c=>c.args.includes('scripts/verify-agent-tasks-db.ts')));
});

test('deployments are requested only from main pushes after the exact commit passes CI, with OIDC and no stored secret', () => {
  const deploy = readFileSync('.github/workflows/deploy.yml', 'utf8');
  assert.match(deploy, /^on:\n {2}push:\n {4}branches: \[main\]\n/m);
  assert.ok(deploy.includes("if: github.event_name == 'push'"), 'manual runs publish images but never request a deployment');
  assert.ok(!deploy.includes('pull_request'));
  assert.ok(!deploy.includes('secrets.'));
  assert.ok(!deploy.includes('self-hosted'));
  const images = deploy.slice(deploy.indexOf('  publish-images:'), deploy.indexOf('  request-deployment:'));
  assert.match(deploy, /release-plan:\s+if: github.repository == 'Mycellios\/mycellios' && github.ref == 'refs\/heads\/main'/);
  assert.ok(images.includes("vars.JARVIS_DEPLOY_URL != ''") && images.includes("needs.release-plan.outputs.version != ''"));
  assert.ok(images.includes('runs-on: ubuntu-latest') && images.includes('packages: write'));
  assert.ok(images.includes(':sha-${{ github.sha }}'));
  assert.ok(images.includes('org.opencontainers.image.revision=${{ github.sha }}'));
  // A commit's published image is reused, never rebuilt with a new digest (ci_evidence_image_conflict).
  assert.ok(images.indexOf('docker buildx imagetools inspect') < images.indexOf('docker/build-push-action'));
  assert.ok(images.includes("if: steps.existing.outputs.published != 'true'\n        uses: docker/build-push-action"));
  for (const image of ['coordinator', 'agent', 'computer']) assert.ok(images.includes(`- image: ${image}\n`), image);
  assert.ok(images.includes('context: src/agent/infra/sandboxes/computer'));
  const request = deploy.slice(deploy.indexOf('  request-deployment:'));
  assert.ok(request.includes('needs: [release-plan, publish-images]') && request.includes('id-token: write'));
  assert.ok(request.indexOf('check_name=CI%20summary') < request.indexOf('/api/v1/deployments/github'));
  assert.ok(request.includes('"completed success"'));
  assert.ok(!readFileSync('.github/workflows/ci.yml', 'utf8').includes('deployments/github'));
});

test('the coordinated release uses the version push for images, installers and public verification', () => {
  const deploy = readFileSync('.github/workflows/deploy.yml', 'utf8');
  const installers = readFileSync('.github/workflows/installer-release.yml', 'utf8');
  const bot = readFileSync('.github/workflows/desktop-auto-release.yml', 'utf8');
  for (const workflow of [deploy, installers, bot]) {
    assert.ok(workflow.includes('vars.JARVIS_DEPLOY_URL'));
    assert.doesNotMatch(workflow, /vars\.NUCLEUS_(DEPLOY|AGENT)_/);
  }
  assert.ok(deploy.includes('vars.JARVIS_AGENT_OTLP_ENDPOINT'));
  assert.ok(deploy.includes("matrix.image == 'agent' && 'MYCELLIOS_PROACTIVE_COMPACTION=muse' || ''"));
  assert.ok(deploy.includes("matrix.image == 'agent' && 'MYCELLIOS_DEV_PAIRING_ENABLED=true' || ''"));
  assert.deepEqual(deploy.match(/^ +target: .*$/gm), [
    "          target: ${{ matrix.image == 'agent' && github.repository == 'Mycellios/mycellios' && github.ref == 'refs/heads/main' && 'hosted-boat' || '' }}",
  ]);
  assert.doesNotMatch(readFileSync('.github/workflows/self-host-images.yml', 'utf8'), /hosted-boat|BOAT_BUDGET_POLICY/);
  assert.doesNotMatch(readFileSync('.github/workflows/self-host-images.yml', 'utf8'), /MYCELLIOS_PROACTIVE_COMPACTION/);
  assert.doesNotMatch(readFileSync('.github/workflows/self-host-images.yml', 'utf8'), /MYCELLIOS_DEV_PAIRING_ENABLED/);
  assert.ok(deploy.includes("vars.JARVIS_DEPLOY_AUDIENCE || 'nucleus-deployments'"));
  assert.ok(deploy.includes('${JARVIS_DEPLOY_URL%/}/api/v1/deployments/github'));
  assert.ok(deploy.includes('node scripts/product-release.mjs plan'));
  assert.ok(deploy.includes('MYCELLIOS_RELEASE_VERSION={0}'));
  assert.ok(!deploy.includes('installer-release.yml/runs?head_sha=$GITHUB_SHA&branch=main&event=push'));
  assert.ok(!deploy.includes('node scripts/product-release.mjs assert-current'));
  assert.ok(deploy.indexOf('/api/v1/deployments/github') < deploy.indexOf('node scripts/product-release.mjs verify-web'));
  assert.ok(installers.includes("github.event_name == 'push' && github.sha || 'main'"));
  assert.ok(installers.includes('deploy.yml/runs?head_sha=$GITHUB_SHA&branch=main&event=push'));
  assert.ok(installers.indexOf('Require images built from this version commit') < installers.indexOf('node scripts/publish-installer-release.mjs'));
  assert.ok(bot.includes('actions/create-github-app-token@'));
  assert.ok(bot.includes('git merge-base --is-ancestor origin/main "$head"'));
  assert.ok(bot.includes('gh pr update-branch "$branch"'));
  assert.ok(bot.includes("steps.prepare.outputs.version != '' && vars.MYCELLIOS_UNIFIED_RELEASE != 'enabled'"));
});

test('installer builds can overlap CI while publication requires CI on the same revision', () => {
  const installers = readFileSync('.github/workflows/installer-release.yml', 'utf8');
  const admit = installers.slice(installers.indexOf('  admit:'), installers.indexOf('  ci:'));
  const ci = installers.slice(installers.indexOf('  ci:'), installers.indexOf('  windows:'));
  const publish = installers.slice(installers.indexOf('  publish:'), installers.indexOf('  verify-promotion:'));
  assert.ok(admit.includes('node scripts/installer-release-admission.mjs'));
  assert.ok(!admit.includes('check-runs'));
  for (const platform of ['linux', 'macos', 'android']) {
    assert.match(installers, new RegExp(`^  ${platform}:\\n    needs: admit$`, 'm'));
  }
  assert.match(installers, /^  windows:\n    needs: \[admit, ci\]$/m);
  assert.match(installers, /^  self-host-images:\n    needs: \[admit, ci\]$/m);
  assert.ok(publish.includes('needs: [admit, ci, windows, linux, macos, android]'));
  assert.ok(publish.includes('node scripts/publish-installer-release.mjs'));
  assert.ok(ci.includes('test "$REVISION" = "$GITHUB_SHA"'));
  assert.ok(ci.includes('commits/$REVISION/check-runs?check_name=CI%20summary'));
  assert.ok(ci.includes('"completed success") exit 0') && ci.includes('completed*)'));
});

test('all releases retain the common CI and Jarvis gates without waiting for installers', () => {
  const deploy = readFileSync('.github/workflows/deploy.yml', 'utf8');
  const request = deploy.slice(deploy.indexOf('  request-deployment:'));
  assert.match(deploy, /hosted_version: \$\{\{ steps\.hosted\.outputs\.version \}\}/);
  assert.match(deploy, /github.event_name == 'push'.+steps.plan.outputs.version == ''\n\s+id: hosted/);
  assert.ok(!request.includes("Wait for this commit's public installers"));
  assert.match(request, /name: Assert hosted release eligibility\n\s+if: needs.release-plan.outputs.hosted_version != ''\n/);
  const ci = request.indexOf('check_name=CI%20summary');
  const assertHosted = request.indexOf('node scripts/product-release.mjs assert-hosted');
  const call = request.indexOf('/api/v1/deployments/github');
  const deployed = request.indexOf('2??:deployed)');
  const verifyWeb = request.indexOf('node scripts/product-release.mjs verify-web');
  const verifyHosted = request.indexOf('node scripts/product-release.mjs verify-hosted');
  assert.ok(ci >= 0 && ci < assertHosted && assertHosted < call && call < deployed);
  assert.ok(deployed < verifyWeb && deployed < verifyHosted, 'Readiness must start after Jarvis has finished its restore and promotion');
  const poll = request.slice(request.indexOf('case "$code:$status" in'), request.indexOf('sleep 30', deployed));
  assert.match(poll, /2\?\?:needs_human\)\s+echo "[^"]*"\s+exit 1 ;;/);
  assert.match(poll, /2\?\?:deployed\).*break ;;/);
  assert.match(request, /2\?\?:failed\|2\?\?:rolled_back\|2\?\?:superseded\).*exit 1/);
  assert.match(request, /\.sha == \$sha/);
  assert.match(request, /group: jarvis-production-deployment\s+cancel-in-progress: false\s+queue: max/);
});

test('the deployment budget covers a full database restore, promotion and public checks', () => {
  const deploy = readFileSync('.github/workflows/deploy.yml', 'utf8');
  const request = deploy.slice(deploy.indexOf('  request-deployment:'));
  const jobMinutes = Number(request.match(/timeout-minutes: (\d+)/)?.[1]);
  const jarvisMinutes = Number(request.match(/deadline=.*\+ (\d+) \* 60/)?.[1]);
  assert.ok(jarvisMinutes >= 120 + 60, 'Jarvis can spend two hours preparing and one hour promoting');
  assert.ok(jobMinutes >= 40 + 30 + jarvisMinutes + 30, 'CI, hosted admission and readiness each need their own time');
  assert.doesNotMatch(readFileSync('scripts/product-release.mjs', 'utf8'), /installers verified/i);
});

test('only unified releases use the fine-grained secret or the release App', () => {
  const bot = readFileSync('.github/workflows/desktop-auto-release.yml', 'utf8');
  assert.match(bot, /if: vars\.MYCELLIOS_UNIFIED_RELEASE == 'enabled' && steps\.prepare\.outputs\.version != ''\n\s+id: release-auth/);
  assert.match(bot, /RELEASE_PAT: \$\{\{ secrets\.MYCELLIOS_RELEASE_GITHUB_TOKEN \}\}/);
  assert.match(bot, /github_pat_\?\*\) echo 'method=pat' >> "\$GITHUB_OUTPUT"/);
  assert.match(bot, /if: steps\.release-auth\.outputs\.method == 'app'\n\s+id: release-app/);
  const credential = "${{ steps.release-app.outputs.token || (steps.release-auth.outputs.method == 'pat' && secrets.MYCELLIOS_RELEASE_GITHUB_TOKEN) || github.token }}";
  assert.ok(bot.includes(`GH_TOKEN: ${credential}`));
  assert.ok(bot.includes('persist-credentials: false'));
  assert.ok(bot.includes("credential.helper=!gh auth git-credential' push"));
  assert.ok(bot.includes('GH_TOKEN="$CI_READ_TOKEN" gh pr checks'));
});

test('main pushes and completed deployments promptly process the waiting notes', () => {
  const bot = readFileSync('.github/workflows/desktop-auto-release.yml', 'utf8');
  assert.match(bot, /^on:\n  push:\n    branches: \[main\]\n  workflow_run:\n    workflows: \[Deploy through Jarvis]\n    types: \[completed\]\n    branches: \[main\]/m);
  assert.match(bot, /github.event.workflow_run.event == 'push'/);
  assert.match(bot, /github.event.workflow_run.head_repository.full_name == github.repository/);
  assert.match(bot, /github.event.workflow_run.conclusion == 'success'/);
  assert.match(bot, /ref: main\n\s+persist-credentials: false/);
  assert.match(bot, /cancel-in-progress: false/);
  assert.match(bot, /run: node scripts\/product-release.mjs admit-next/);
  assert.match(bot, /if: vars\.MYCELLIOS_UNIFIED_RELEASE != 'enabled' \|\| steps\.admit\.outputs\.ready == 'true'\n\s+id: prepare/);
});

test('the public status page probes from GitHub-hosted runners and may only read issues and deploy Pages', () => {
  const workflow = readFileSync('.github/workflows/public-status.yml', 'utf8');
  assert.match(workflow, /^on:\n {2}schedule:\n {4}- cron: '\*\/5 \* \* \* \*'\n {2}workflow_dispatch:\n/m);
  for (const forbidden of ['pull_request', 'secrets.', 'self-hosted', 'write-all', 'contents: write', 'issues: write', 'packages:', 'actions:', 'git push', 'git commit', 'deployments/github']) {
    assert.ok(!workflow.includes(forbidden), forbidden);
  }
  assert.ok(workflow.includes('\npermissions: {}\n'));
  assert.deepEqual([...new Set(workflow.match(/runs-on: .+/g))], ['runs-on: ubuntu-latest']);
  for (const [, action] of workflow.matchAll(/uses:\s+([^\s#]+)/g)) assert.match(action, /@[0-9a-f]{40}$/, action);
  assert.match(workflow, /concurrency:\n {2}group: public-status\n {2}cancel-in-progress: false\n/);
  const build = workflow.slice(workflow.indexOf('\n  build:\n'), workflow.indexOf('\n  deploy:\n'));
  assert.match(build, /permissions:\n {6}contents: read\n {6}issues: read\n {6}pages: read\n {4}outputs:/);
  assert.ok(build.includes("if: github.repository == 'Mycellios/mycellios'"));
  assert.ok(build.includes('run: node scripts/public-status.mjs pages') && build.includes('run: node scripts/public-status.mjs build _site'));
  const deploy = workflow.slice(workflow.indexOf('\n  deploy:\n'));
  assert.match(deploy, /permissions:\n {6}pages: write\n {6}id-token: write\n {4}environment:/);
  assert.ok(deploy.includes("if: needs.build.outputs.deploy == 'true' && github.ref == 'refs/heads/main'"));
  assert.equal((workflow.match(/^\s+run: /gm) ?? []).length, 2, 'the workflow only calls the tested script');
});

test('self-host images come only from main on GitHub-hosted runners and never replace the Jarvis deploy images', () => {
  const workflow = readFileSync('.github/workflows/self-host-images.yml', 'utf8');
  assert.match(workflow, /^on:\n {2}push:\n {4}branches: \[main\]\n/m);
  assert.ok(workflow.includes("if: github.ref == 'refs/heads/main'"));
  for (const forbidden of ['pull_request', 'secrets.', 'id-token', 'contents: write', 'deployments/github', 'APP_BASE_PATH', 'setup-qemu']) {
    assert.ok(!workflow.includes(forbidden), forbidden);
  }
  assert.deepEqual([...new Set(workflow.match(/runs-on: .+/g))].sort(), ['runs-on: ${{ matrix.runner }}', 'runs-on: ubuntu-latest']);
  assert.deepEqual(Object.values(ARCHES), ['ubuntu-24.04', 'ubuntu-24.04-arm']);
  assert.ok(workflow.includes('platforms: linux/${{ matrix.arch }}') && workflow.includes('push-by-digest=true'));
  assert.ok(workflow.includes('org.opencontainers.image.revision=${{ needs.plan.outputs.revision }}'));
  for (const [, action] of workflow.matchAll(/uses:\s+([^\s#]+)/g)) assert.match(action, /@[0-9a-f]{40}$/, action);
  assert.match(workflow, /edge:[\s\S]*?concurrency:\s+group: self-host-edge\s+cancel-in-progress: false\s+queue: max/);
  // publish adds arm64 to the amd64 computer that deploy.yml builds for Jarvis, never replacing it.
  const deploy = readFileSync('.github/workflows/deploy.yml', 'utf8');
  assert.ok(deploy.includes('name: Publish ${{ matrix.image }} image') && deploy.includes('- image: computer\n'));
  assert.equal(DEPLOY_COMPUTER_JOB, 'Publish computer image');
  assert.ok(!deploy.includes('self-host'));
  // A Desktop release builds its revision's images, and adds v<version> only once it is public.
  const release = readFileSync('.github/workflows/installer-release.yml', 'utf8');
  const images = release.slice(release.indexOf('  self-host-images:'), release.indexOf('  publish:'));
  assert.ok(images.includes('uses: ./.github/workflows/self-host-images.yml'));
  assert.ok(images.includes('revision: ${{ needs.admit.outputs.revision }}'));
  const tagging = release.slice(release.indexOf('  self-host-release:'), release.indexOf('  node-components:'));
  assert.ok(tagging.includes('needs: [admit, publish, self-host-images]'));
  assert.ok(tagging.includes("needs.publish.result == 'success'") && tagging.includes("needs.self-host-images.result == 'success'"));
  assert.ok(tagging.includes('node scripts/self-host-images.mjs release') && !tagging.includes('secrets.'));

  const recovery = readFileSync('.github/workflows/self-host-release-recovery.yml', 'utf8');
  assert.match(recovery, /^on:\n  workflow_dispatch:\n/m);
  assert.ok(recovery.includes("github.repository == 'Mycellios/mycellios' && github.ref == 'refs/heads/main'"));
  assert.doesNotMatch(recovery, /pull_request|\bpush:|secrets\.|id-token|deployments\/github/);
  assert.match(recovery, /run: node scripts\/self-host-images\.mjs recover-release/);
});

test('the headless server package never waits for the node-components approval', () => {
  const release = readFileSync('.github/workflows/installer-release.yml', 'utf8');
  const server = release.slice(release.indexOf('  server-package:'));
  assert.ok(release.indexOf('  server-package:') > release.indexOf('  node-components:'));
  assert.ok(server.includes('needs: [admit, publish, verify-promotion, self-host-release]'));
  assert.ok(!server.includes('node-components'.concat('.result')) && !/needs:[^\n]*node-components/.test(server));
  for (const result of ['publish', 'verify-promotion', 'self-host-release'])
    assert.ok(server.includes(`needs.${result}.result == 'success'`));
  assert.ok(server.includes('actions: write') && !server.includes('secrets.'));
  assert.ok(server.includes('gh workflow run headless-server-release.yml --ref main -f revision="$REVISION"'));
  const packageWorkflow = readFileSync('.github/workflows/headless-server-release.yml', 'utf8');
  assert.match(packageWorkflow, /workflow_dispatch:[\s\S]*revision:[\s\S]*required: true/);
  assert.ok(packageWorkflow.includes('gh release view "server-v$version"'));
});

test('hosted asset session changes run focused host credential tests', () => {
  const source = 'deploy/linux/renew-hosted-assets-session.py';
  const testFile = 'deploy/linux/test_renew_hosted_assets_session.py';
  const timer = 'deploy/systemd/mycellios-hosted-assets-session.timer';
  for (const file of [source, testFile, timer])
    assert.ok(planChecks([file]).some(c => c.bin === 'python3' && c.args.includes(testFile)));
  assert.deepEqual(uncoveredNativeFiles([source, testFile, 'deploy/linux/unrelated.py']),
    ['deploy/linux/unrelated.py']);
});

test("primary account SQL changes retain the isolated identity migration gate", () => {
  for (const migration of ["beta", "public-signup", "email-code"]) {
    const checks = planChecks(["deploy/primary-account-" + migration + ".sql"], []);
    assert.ok(checks.some((check) => check.args.includes("scripts/verify-signup-invite-db.ts")));
  }
});

test('the demo-video recorder sidecar runs its own tests on its own lockfile', () => {
  const plan = planChecks(['sidecars/demo-video/src/service/server.mjs', 'sidecars/demo-video/test/service.test.mjs']);
  const labels = plan.map(c => c.label);
  assert.ok(labels.includes('demo-video recorder locked dependencies'));
  assert.ok(labels.includes('demo-video recorder tests'));
  assert.ok(plan.filter(c => c.label === 'demo-video recorder tests').every(c => c.cwd === 'sidecars/demo-video'));
  assert.ok(!labels.includes('test: sidecars/demo-video/test/service.test.mjs'));
});

test('a change to either Dev profile formula runs the promo CLI identity guard', () => {
  for (const file of ['sidecars/demo-video/cli/dev-stack.mjs', 'src/agent/scripts/desktop-dev-state.mjs'])
    assert.ok(planChecks([file]).some(c => c.args.includes('scripts/demo-video/dev-identity.test.mjs')), file);
});

test('build jobs assemble the pinned app after checkout and before any workspace use', () => {
  for (const name of ['ci', 'agent-release-artifact', 'changelog', 'desktop-auto-release', 'desktop-windows-release',
    'desktop-macos', 'desktop-linux-release', 'android-release', 'deploy', 'self-host-images', 'agent-workspace-acceptance',
    'agent-quality', 'ios-testflight', 'event-demo-paid-canary', 'node-build', 'public-quality',
    'desktop-windows-store']) {
    const body = readFileSync('.github/workflows/' + name + '.yml', 'utf8');
    const jobs = body.split(/^  [a-z0-9_-]+:\s*$/m).filter(job => job.includes('actions/checkout@') && job.includes('src/agent'));
    const prepare = 'node scripts/agent-source.mjs --prepare';
    assert.ok(body.includes(prepare), name);
    for (const job of jobs) {
      assert.ok(job.indexOf(prepare) > job.indexOf('actions/checkout@'), name);
      if (job.includes('actions/setup-node@')) assert.ok(job.indexOf(prepare) < job.indexOf('actions/setup-node@'), name);
    }
  }
  const tests = planChecks(['config/agent-source.json'], []).find(check => check.label === 'root changed tests');
  for (const file of ['tests/memory-embedding-phone.test.ts', 'landing/src/rebrand/mico-avatar.test.tsx',
    'landing/src/rebrand/forest-bootstrap.test.ts']) assert.ok(tests.args.includes(file));
});

test('the bot stages only release metadata and successful cover batches and both publishers use the same combined archive', () => {
  const bot = readFileSync('.github/workflows/desktop-auto-release.yml', 'utf8');
  assert.ok(bot.indexOf('prepare-release.mjs auto') < bot.indexOf('agent-source.mjs --seal'));
  assert.ok(bot.indexOf('agent-source.mjs --seal') < bot.indexOf('git add -A'));
  assert.deepEqual(bot.match(/git add .+/g), [
    'git add -A -- config/agent-release.json src/agent/CHANGELOG.md src/agent/changelog.d',
    "git add -- landing/src/rebrand/release-prints.json 'landing/public/assets/landing/prints/0[0-9][0-9][0-9][0-9].webp'",
  ]);
  assert.ok(bot.includes("steps.replenish.outcome == 'success'"));
  assert.ok(bot.includes('if [ "$COVERS_READY" = true ]; then\n            git add -- landing/'));
  assert.match(readFileSync('.github/workflows/desktop-linux-release.yml', 'utf8'), /agent-source\.mjs --archive/);
  assert.match(readFileSync('scripts/publish-installer-release.mjs', 'utf8'), /agentSource\(process.cwd\(\),'--archive'/);
});

test('platform qualification follows the Agent paths behind a pin and fails closed on unknown filters', () => {
  const examples = {
    'agent-isolated-computers': 'infra/sandboxes/computer/Dockerfile',
    'android-push-qualification': 'apps/android/app/build.gradle',
    'event-demo-qualification': 'apps/api/src/event-demo-agent.ts',
    'native-engine-canary': 'packages/adapters/src/native-engines.blocklist.json',
    'settings-release-qualification': 'packages/db/prisma/migrations/1_hosted_web_change/migration.sql',
    'tailscale-gateway': 'infra/tailscale/README.md',
    'unsigned-windows-installer-qualification': 'apps/desktop/src/manual-update.ts',
  };
  const pin = 'config/agent-source.json';
  for (const [name, example] of Object.entries(examples)) {
    const path = '.github/workflows/' + name + '.yml';
    const source = readFileSync(path, 'utf8');
    assert.ok(source.includes(pin) && source.includes('agent-qualification-scope.yml'), name);
    assert.ok(source.includes('node scripts/agent-source.mjs --prepare'), name);
    assert.ok(affectsQualification(source, [pin, path]), name);
    assert.ok(affectsQualification(source, [pin, 'src/agent/' + example]), name);
    assert.equal(affectsQualification(source, [pin, 'src/agent/apps/web/src/unrelated.ts']), false, name);
  }
  assert.ok(affectsQualification('unexpected syntax', []));
});

test('failed installer recovery is explicit and rechecked on the current main before merging', () => {
  const bot = readFileSync('.github/workflows/desktop-auto-release.yml', 'utf8');
  assert.match(bot, /workflow_dispatch:[\s\S]*failed_installer_run:/);
  assert.equal(bot.split('FAILED_INSTALLER_RUN: ${{ inputs.failed_installer_run }}').length, 3);
  const ancestry = bot.indexOf('git merge-base --is-ancestor origin/main "$head"');
  const recheck = bot.indexOf('GH_TOKEN="$CI_READ_TOKEN" node scripts/product-release.mjs recheck-failed-installer');
  const merge = bot.indexOf('gh pr merge "$branch" --squash --delete-branch --match-head-commit "$head"');
  assert.ok(ancestry > 0 && recheck > ancestry && merge > recheck);
});

test('only an exact coordinated main build can request Windows signing and idle qualification', () => {
  const windows = readFileSync('.github/workflows/desktop-windows-release.yml', 'utf8');
  const installers = readFileSync('.github/workflows/installer-release.yml', 'utf8');
  const legacy = readFileSync('.github/workflows/desktop-windows-promote.yml', 'utf8');
  assert.doesNotMatch(windows.split('  workflow_call:')[0], /coordinated:/);
  assert.match(windows, /workflow_call:[\s\S]*?coordinated:\s+type: boolean\s+required: true/);
  const gate = windows.match(/\n  package:\n(?: +#.*\n)* +if: (.+)/)?.[1] ?? '';
  for (const term of ["vars.WINDOWS_SIGNING_ENABLED != 'true'", "inputs.coordinated == true",
    "github.repository == 'Mycellios/mycellios'", "github.ref == 'refs/heads/main'",
    "inputs.revision == github.sha", "inputs.expedited != true"]) assert.ok(gate.includes(term), term);
  assert.match(installers, /windows:\s+needs: \[admit, ci\][\s\S]*?coordinated: true/);
  assert.match(installers, /CI summary\n +if: github.event_name == 'push' \|\| vars.WINDOWS_SIGNING_ENABLED == 'true'/);
  for (const source of [windows,installers]) assert.ok(source.includes('vars.WINDOWS_SIGNING_IDLE_UPDATES_ENABLED'));
  assert.ok(windows.includes('windows-update-policy.test.ts') && windows.includes('windows-signed-helpers.test.mjs'));
  assert.ok(windows.includes('windows-sign*.test.mjs') && windows.includes('windows-publisher.ps1'));
  assert.match(windows, /\n  publish:\s+if: .*vars.WINDOWS_SIGNING_ENABLED != 'true'/);
  assert.match(legacy, /\[ "\$SIGNING_ENABLED" = true \]/);
});

test('the coordinator image alone receives the Dev free switch at runtime', () => {
  const deploy = readFileSync('.github/workflows/deploy.yml', 'utf8');
  const buildArgs = deploy.slice(deploy.indexOf('          build-args: |'), deploy.indexOf('          labels: |'));
  assert.equal(deploy.split('MYCELLIOS_DEV_FREE_ENABLED').length - 1, 1);
  assert.ok(buildArgs.includes("${{ matrix.image == 'coordinator' && 'MYCELLIOS_DEV_FREE_ENABLED=true' || '' }}"));
  assert.doesNotMatch(buildArgs, /matrix\.image == '(agent|computer|supervisor)'[^'\n]*MYCELLIOS_DEV_FREE_ENABLED/);
  const dockerfile = readFileSync('Dockerfile.coordinator', 'utf8');
  const runtime = dockerfile.slice(dockerfile.indexOf('FROM coordinator-python-runtime AS runtime'));
  const build = dockerfile.slice(0, dockerfile.indexOf('FROM coordinator-python-runtime AS runtime'));
  assert.doesNotMatch(build, /MYCELLIOS_DEV_FREE_ENABLED/);
  assert.ok(runtime.indexOf('ARG MYCELLIOS_DEV_FREE_ENABLED=false') >= 0);
  assert.ok(runtime.indexOf('ARG MYCELLIOS_DEV_FREE_ENABLED=false') < runtime.indexOf('ENV NODE_ENV=production'));
  assert.ok(runtime.includes('MYCELLIOS_DEV_FREE_ENABLED=${MYCELLIOS_DEV_FREE_ENABLED}'));
  assert.ok(readFileSync('src/core/config.ts', 'utf8').includes('environment.MYCELLIOS_DEV_FREE_ENABLED === "true"'));
});

test('Muse deploy checks cover only the two operator modules', () => {
  for (const file of ['deploy/muse-router/router.py', 'deploy/muse-router/downloads.py']) {
    const unknown = 'deploy/muse-router/other.py';
    assert.deepEqual(uncoveredNativeFiles([file, unknown]), [unknown]);
    assert.ok(planChecks([file]).some(c => c.cwd === 'deploy/muse-router' && c.bin === 'python3'
      && c.args.includes('-I') && c.args.at(-1).includes('eligible(node')));
  }
});

test('Shared media requires its own offline Python check and does not admit adjacent files', () => {
  const file = 'deploy/muse-router/media-worker.py';
  const unknown = 'deploy/muse-router/other.py';
  assert.deepEqual(uncoveredNativeFiles([file, unknown]), [unknown]);
  for (const changed of [file, 'scripts/ci-proportional.mjs']) {
    assert.ok(planChecks([changed]).some(c => c.cwd === 'deploy/muse-router' && c.bin === 'python3'
      && c.args.includes('-I') && c.args.at(-1).includes("Path('media-worker.py')")));
  }
});

test('Salad pairing changes exercise both sides without admitting untested native files', () => {
  const python = ['scripts/salad-pair-receiver.py', 'scripts/salad-pair-receiver.test.py'];
  const other = 'scripts/salad-pair-other.py';
  assert.deepEqual(uncoveredNativeFiles([...python,other]), [other]);
  for (const file of [...python, 'scripts/salad-pair-requirements.txt', 'scripts/salad-pair.mjs',
    'scripts/salad-pair-transport.mjs', 'scripts/salad-node-preflight.mjs', 'scripts/salad-pair.test.mjs',
    'scripts/salad-pair-group.mjs', 'scripts/salad-pair-group.test.mjs', 'src/contracts/salad-group.ts']) {
    const plan = planChecks([file]);
    assert.ok(plan.some(c => c.args.includes('--require-hashes') && c.args.includes('scripts/salad-pair-requirements.txt')));
    const install = plan.findIndex(c => c.label === 'root locked dependencies');
    assert.ok(install >= 0 && plan.findIndex(c => c.args.includes('--test') && c.args.includes('scripts/salad-pair-group.test.mjs')) > install);
    for (const test of [python[1], 'scripts/salad-node-preflight.test.mjs', 'scripts/salad-pair.test.mjs', 'scripts/salad-pair-group.test.mjs']) {
      // Changing a JS test also schedules a separate syntax check.
      assert.equal(plan.filter(c => c.args.includes(test) && !c.args.includes('--check')).length, 1, file);
    }
  }
});

test('the mobile store test needs its prepared package and is only syntax checked', () => {
  const file = 'src/agent/infra/store/store.test.mjs';
  const args = planChecks([file]).map(command => command.args.join(' '));
  assert(args.some(line => line.includes('--check') && line.includes(file)));
  assert(!args.some(line => line.includes('--test') && line.includes('infra/store')));
});
