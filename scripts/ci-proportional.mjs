import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { preparedAgentFiles } from './agent-source.mjs';
import { productChanges, withMigrationHistory } from './product-changes.mjs';

// This optional replica's boundary tests need only Python's standard library.
// Every other Python/native surface still requires its own focused admission.
const transcriptionPython = new Set(['python/distributed_runtime/transcription_engine.py',
  'python/distributed_runtime/replica_gpu_guard.py', 'python/tests/test_transcription_engine.py',
  'python/tests/test_transcription_gpu_guard.py', 'scripts/qualify-transcription-gpu.py', 'scripts/qualify-nano-transcription-gpu.py',
  'python/distributed_runtime/nano_transcription_engine.py', 'python/distributed_runtime/nano_transcription_service.py']);
const desktopScripts = 'src/agent/apps/desktop/scripts';
const turboPython = ['turbo', 'turbo-build', 'turbo-python', 'turbo-lock.py'];
const turboTests = ['turbo_test.py', 'turbo_python_test.py'];
const linuxInstallerTest = `${desktopScripts}/linux-installer.test.mjs`;
const turboFiles = new Set([...turboPython, ...turboTests, 'turbo-prerm', 'turbo-requirements.txt',
  'mycellios-turbo.service', 'linux-installer.mjs', 'linux-installer.test.mjs'].map(name => `${desktopScripts}/${name}`));
const saladPython = new Set(['scripts/salad-pair-receiver.py', 'scripts/salad-pair-receiver.test.py']);
const installerPython = new Set(['deploy/installers/publisher.py', 'deploy/installers/test_publisher.py', 'deploy/installers/test_early_android.py']);
// The private memory-embedding replica and forwarder tests use only the standard library.
const memoryEmbeddingPython = new Set(['python/distributed_runtime/qwen06_embedding_service.py',
  'python/distributed_runtime/qwen06_embedding_forwarder.py', 'python/tests/test_qwen06_embedding_service.py',
  'python/tests/test_qwen06_embedding_forwarder.py', 'deploy/transcription-openai-bridge/bridge.py',
  'deploy/transcription-openai-bridge/test_bridge.py']);
// Linear speculative drafting runs the real engine/server tests on CPU torch
// from the hash-locked cp312 wheel set; no model download or GPU.
const speculationPython = new Set(['python/distributed_runtime/speculation.py',
  'python/distributed_runtime/server.py', 'python/distributed_runtime/draft_quality_runtime_benchmark.py',
  'python/tests/test_speculation.py', 'python/tests/test_server.py', 'python/tests/test_draft_quality_runtime_benchmark.py',
  'python/distributed_runtime/macro_wave_adapter.py', 'python/tests/test_macro_wave_adapter.py',
  'python/distributed_runtime/draft_model.py', 'python/tests/test_draft_model.py',
  'python/distributed_runtime/engine.py', 'python/distributed_runtime/stage.py', 'python/tests/test_engine.py',
  'python/distributed_runtime/lookahead.py', 'python/distributed_runtime/lookahead_options.py', 'python/tests/test_lookahead.py',
  'python/distributed_runtime/give_way.py', 'python/tests/test_give_way.py',
  'python/distributed_runtime/prompt_order.py', 'python/tests/test_prompt_order.py',
  'python/distributed_runtime/turns.py', 'python/tests/test_turns.py',
  'python/distributed_runtime/conversations.py', 'python/tests/test_conversations.py',
  'python/distributed_runtime/local_engine.py', 'python/distributed_runtime/prefill.py', 'python/tests/test_local_prefill_pure.py',
  'python/distributed_runtime/recovery.py', 'python/tests/test_recovery.py', 'python/tests/test_session_reuse.py',
  'python/distributed_runtime/protocol.py', 'python/tests/test_protocol.py', 'python/tests/test_model.py',
  'python/distributed_runtime/sampled_words.py', 'python/tests/test_sampled_words.py', 'python/tests/test_tree_capacity_protocol.py']);
// Native GGUF stage runtimes use the same locked dependencies.
// Physical checks require separate binaries, weights or remote hosts.
const ggufStagePython = new Set([
  'python/distributed_runtime/muse_stage.py', 'python/distributed_runtime/muse_probe.py',
  'python/tests/test_muse_stage.py', 'python/tests/test_muse_residual.py',
  'python/distributed_runtime/llama_cpp_draft.py', 'python/tests/test_llama_cpp_draft.py',
  'python/distributed_runtime/llama_cpp_rebalance.py', 'python/tests/test_llama_cpp_rebalance.py',
  'python/distributed_runtime/llama_cpp_team.py', 'python/distributed_runtime/llama_cpp_link.py',
  'python/distributed_runtime/llama_cpp_guess.py', 'python/distributed_runtime/llama_cpp_memory.py',
  'python/distributed_runtime/llama_cpp_team_probe.py',
  'python/tests/test_llama_cpp_team.py',
  'python/distributed_runtime/llama_cpp_runtime.py', 'python/tests/test_llama_cpp_runtime.py',
  'python/distributed_runtime/dense_tiering.py', 'python/tests/test_dense_tiering.py',
  'python/distributed_runtime/llama_cpp_view.py', 'python/distributed_runtime/llama_cpp_executor.py',
  'python/distributed_runtime/llama_cpp_stage_runner.py', 'python/distributed_runtime/native_gguf_runtime.py',
  'python/tests/test_llama_cpp_stage.py', 'python/tests/test_waiting_requests.py', 'python/distributed_runtime/llama_cpp_profile.py', 'python/tests/test_llama_cpp_profile.py',
  'python/distributed_runtime/magnitude_lfm2.py', 'python/distributed_runtime/magnitude_profiles.py',
  'python/distributed_runtime/magnitude_disk.py', 'python/distributed_runtime/native_gguf_disk_tiering.py', 'python/tests/test_native_gguf_disk_tiering.py',
  'python/distributed_runtime/magnitude_chat.py', 'python/tests/test_magnitude_chat.py',
  'python/distributed_runtime/magnitude_moe_chat.py', 'python/tests/test_magnitude_moe_chat.py',
  'python/distributed_runtime/magnitude_peer.py', 'python/tests/test_magnitude_peer.py',
  'python/distributed_runtime/magnitude_moe.py', 'python/tests/test_magnitude_moe.py',
  'python/distributed_runtime/magnitude_route.py', 'python/distributed_runtime/magnitude_trial.py', 'python/tests/test_magnitude_route.py',
  'python/tests/benchmark_magnitude_lfm2.py', 'python/tests/test_magnitude_lfm2.py', 'python/tests/test_native_gguf.py',
  'python/distributed_runtime/native_gguf.py', 'python/distributed_runtime/native_gguf_remote.py', 'python/tests/test_native_gguf_remote.py',
  'python/distributed_runtime/native_gguf_cli.py', 'python/distributed_runtime/stage_cli.py',
  'python/distributed_runtime/llama_cpp_install.py', 'python/tests/test_llama_cpp_install.py']);
const ggufStageTests = ['test_muse_stage.py', 'test_muse_residual.py', 'test_llama_cpp_draft.py', 'test_llama_cpp_rebalance.py', 'test_llama_cpp_team.py', 'test_dense_tiering.py', 'test_magnitude_chat.py', 'test_magnitude_moe_chat.py', 'test_magnitude_lfm2.py', 'test_magnitude_moe.py', 'test_magnitude_peer.py', 'test_magnitude_route.py', 'test_native_gguf_disk_tiering.py', 'test_llama_cpp_runtime.py', 'test_llama_cpp_stage.py', 'test_waiting_requests.py', 'test_give_way.py', 'test_llama_cpp_profile.py', 'test_native_gguf.py', 'test_native_gguf_remote.py', 'test_llama_cpp_install.py'];
// The Kokoro speech engine's unit tests use fake pipelines on CPU torch from the same lock.
const kokoroPython = new Set(['python/distributed_runtime/kokoro_engine.py', 'python/tests/test_kokoro_engine.py']);
const speculationTests = ['test_speculation.py', 'test_macro_wave_adapter.py', 'test_engine.py', 'test_draft_model.py', 'test_server.py', 'test_draft_quality_runtime_benchmark.py', 'test_session_reuse.py', 'test_recovery.py', 'test_lookahead.py', 'test_give_way.py', 'test_prompt_order.py', 'test_turns.py', 'test_conversations.py', 'test_local_prefill_pure.py', 'test_protocol.py', 'test_model.py', 'test_sampled_words.py', 'test_tree_capacity_protocol.py'];
// Workspace checkpoint control uses only the standard library and local sockets.
const checkpointControlPython = new Set(['python/distributed_runtime/checkpoint_control.py', 'python/tests/test_checkpoint_control.py']);
// The two-host TCP link probe and its test use only Python's standard library.
const linkProbePython = new Set(['python/distributed_runtime/link_probe.py', 'python/tests/test_link_probe.py']);
// The unified speech service routes to the existing engines; its test uses fake engines and the standard library.
// The qualified CUDA Kokoro core is hosted byte-identically; the same test pins its hash.
const speechServicePython = new Set(['python/distributed_runtime/speech_service.py', 'python/tests/test_speech_service.py',
  'python/distributed_runtime/kokoro_cuda_core.py']);
// Stage artifact cache and its loopback seed source: CPU tests from the hash-locked runtime wheels.
const stageSeedPython = new Set(['python/distributed_runtime/stage_artifact_cache.py', 'python/distributed_runtime/stage_seed_source.py',
  'python/tests/test_stage_artifact_cache.py', 'python/tests/test_stage_seed_source.py']);
const stageSeedTests = ['test_stage_seed_source.py', 'test_stage_artifact_cache.py'];
const modelProfilePython = new Set(['python/distributed_runtime/model.py', 'python/distributed_runtime/profile.py',
  'python/tests/test_profile.py']);
const hostedAssetRotationPython = new Set(['deploy/linux/renew-hosted-assets-session.py',
  'deploy/linux/test_renew_hosted_assets_session.py']);
const hostedAssetRotationUnit = /^deploy\/systemd\/mycellios-hosted-assets-session\.(?:service|timer)$/;
const pageBrowserFile = file => /^src\/agent\/infra\/sandboxes\/computer\/(?:[^/]+-page-browser|test_page_browser\.py)$/.test(file);
// The Agent production image's inputs: its Dockerfile and helpers, contexts' ignore files, lockfiles
// and the server bundler. Changing one builds the image (never pushed) and boots it.
export const agentImageInputs = files => files.some(f => /^(?:\.dockerignore|package-lock\.json|src\/agent\/(?:\.dockerignore|package-lock\.json|scripts\/build-server\.mjs|infra\/compose\/(?:Dockerfile|docker-compose\.images\.yml|image-manifests\.mjs|check-runtime-externals\.mjs|check-image-boot\.sh|check-image\.sh|check-image-archive\.py)))$/.test(f));
const zonosPython = new Set(['python/distributed_runtime/zonos_engine.py', 'python/distributed_runtime/replica_gpu_guard.py', 'python/tests/test_zonos_engine.py']);
const mediaWorker = "deploy/muse-router/media-worker.py";
const museRouterPython = new Set(['deploy/muse-router/router.py', 'deploy/muse-router/downloads.py']);
const museMediaPython = new Set(['scripts/antseed-muse/media.py', 'scripts/antseed-muse/check-media.py']);
const antseedWhisperPython = new Set(['scripts/antseed-whisper/bridge.py', 'scripts/antseed-whisper/test_bridge.py']);
const antseedKittenPython = new Set(['scripts/antseed-kitten/bridge.py', 'scripts/antseed-kitten/engine.py',
  'scripts/antseed-kitten/test_bridge.py']);
const preIdentityTest = 'src/agent/scripts/qa_pre_identity_test.py';
const preIdentityFiles = new Set(['src/agent/scripts/qa_pre_identity.py', preIdentityTest]);
const preOwnerLauncher = new Set([
  'src/agent/scripts/qa_pre_owner_launcher.py', 'src/agent/scripts/qa_pre_owner_launcher_test.py',
]);
// The operator CLI for the private Salad nodes: stdlib only, tested against loopback fakes.
const saladDispatchPython = new Set(['python/distributed_runtime/salad_dispatch.py', 'python/tests/test_salad_dispatch.py']);
export const uncoveredNativeFiles = files => files.filter(f => /\.(py|cpp|cc|c|h|hpp|rs)$/.test(f) && f !== mediaWorker && !museRouterPython.has(f) && !museMediaPython.has(f) && !antseedWhisperPython.has(f) && !preOwnerLauncher.has(f) && !preIdentityFiles.has(f) && !antseedKittenPython.has(f) && !transcriptionPython.has(f) && !turboFiles.has(f) && !saladPython.has(f) && !installerPython.has(f) && !memoryEmbeddingPython.has(f) && !speculationPython.has(f) && !ggufStagePython.has(f) && !kokoroPython.has(f) && !checkpointControlPython.has(f) && !linkProbePython.has(f) && !speechServicePython.has(f) && !zonosPython.has(f) && !saladDispatchPython.has(f) && !stageSeedPython.has(f) && !modelProfilePython.has(f) && !hostedAssetRotationPython.has(f) && !pageBrowserFile(f));

// Shared barrels must not expand a focused change into the complete Agent suite.
// Keep executable tests in the source directory, including named regression siblings.
export function agentAffectedTestFiles(sources, available) {
  const selected = new Set();
  for (const source of sources) {
    const directory = path.posix.dirname(source);
    const stem = path.posix.basename(source).replace(/\.[jt]sx?$/, '');
    const owned = available.filter(file => path.posix.dirname(file) === directory);
    const named = owned.filter(file => { const name = path.posix.basename(file); return name.startsWith(stem + '.test.') || name.startsWith(stem + '-') || name.startsWith(stem + '.'); });
    // A registry has cross-cutting consumers, not every adapter implementation.
    // Retain its wire-schema, exposure and executor regressions explicitly.
    const registry = source === 'packages/adapters/src/builtin-tools.ts'
      ? owned.filter(file => ['pi-runtime-field-descriptions.test.ts','pi-runtime.test.ts','executor.test.ts','index.test.ts'].includes(path.posix.basename(file))) : null;
    for (const file of registry ?? (named.length ? named : stem === 'index' ? [] : owned)) selected.add(file);
  }
  return [...selected].sort();
}
export function planChecks(files, availableAgentTests) {
  const code = files.filter(f => /\.[cm]?[jt]sx?$/.test(f) && !f.endsWith('.d.ts'));
  const saladPairing = files.some(f => f.startsWith('scripts/salad-pair') || f === 'scripts/salad-node-preflight.mjs'
    || f === 'src/contracts/salad-group.ts' || f.startsWith('src/coordinator/salad-group-'));
  const visual = f => /\.(md|png|svg|jpg|webp|css|po)$/.test(f);
  const parity = files.some(f => ['config/agent-source.json', 'scripts/agent-source.mjs',
    'src/agent/packages/core/src/compact-mico-avatar.ts', 'src/agent/apps/web/public/mycellios/loader.svg',
    'src/agent/apps/android/app/src/main/java/com/mycellios/android/embedding/MemoryEmbeddingPins.java'].includes(f));
  const root = parity || files.some(f => !visual(f) && /^(src\/(?!agent\/)|landing\/|mobile\/|tests\/|scripts\/.*\.ts$|tsconfig|vite\.|vitest\.|package(?:-lock)?\.json$)/.test(f))
    || files.some(f => /^scripts\/.*\.test\.[cm]?js$/.test(f) && f !== 'scripts/ci-fast-delivery.test.mjs');
  const primaryAccountMigration = /^deploy\/primary-account-(?:beta|public-signup|email-code)\.sql$/;
  const agent = files.some(f => primaryAccountMigration.test(f) || (f.startsWith('src/agent/') && !visual(f)));
  const agentShared = files.some(f => f.startsWith('src/agent/') && (!f.startsWith('src/agent/apps/') || f.startsWith('src/agent/apps/api/')));
  const agentWeb = agent && (agentShared || files.some(f => f.startsWith('src/agent/apps/web/')));
  const desktopDownloadBrowserTest = 'scripts/desktop-macos/download-page.test.mjs';
  const desktopDownloads = files.some(f => ['landing/src/DesktopDownloads.tsx', 'src/contracts/desktop-downloads.ts', desktopDownloadBrowserTest].includes(f));
  const commands = [];
  const rootScriptTests = [];
  const agentScriptTests = [];
  const add = (cwd, bin, args, label) => commands.push({ cwd, bin, args, label });
  add('.', 'node', ['--test', 'scripts/ci-fast-delivery.test.mjs'], 'CI policy tests');
  if (files.includes(mediaWorker) || files.includes('scripts/ci-proportional.mjs')) {
    add('deploy/muse-router', 'python3', ['-I', '-B', '-c', `
import io, json, os, tempfile, threading, uuid
from pathlib import Path
from unittest.mock import Mock

class Legacy:
    def do_GET(self):
        return 'legacy'

def render(prompt, motion, size, seed, image):
    assert size == 'landscape'
    Path('dog.png' if image else 'clip.mp4').write_bytes(prompt.encode() * 20)

def trim(*args, **opts):
    assert args[0] == 'ffmpeg' and args[args.index('-t') + 1] == '5'
    Path('result.mp4').write_bytes(Path('clip.mp4').read_bytes())

lock = threading.Lock()
scope = dict(Handler=Legacy, render=render, run=trim, state={}, setphase=Mock(),
             graph={'5': {'inputs': {}}}, default='fixture', lock=lock)
source = Path('media-worker.py')
exec(compile(source.read_bytes(), str(source), 'exec'), scope)
handler = scope['Handler']()
handler.shared_reply = Mock()
with tempfile.TemporaryDirectory() as tmp:
    root = Path.cwd()
    os.chdir(tmp)
    try:
        jobs = [(str(uuid.uuid4()), 'image', 'sky'), (str(uuid.uuid4()), 'video', 'waves')]
        for key, kind, prompt in jobs:
            assert lock.acquire(False)
            scope['shared_job'](key, kind, prompt)
            assert not lock.locked()
        for key, kind, prompt in jobs:
            handler.path = '/jobs/' + key
            handler.do_GET()
            mime = 'image/png' if kind == 'image' else 'video/mp4'
            handler.shared_reply.assert_called_with(200, prompt.encode() * 20, mime, key)
        handler.path = '/jobs/' + str(uuid.uuid4())
        handler.do_GET()
        handler.shared_reply.assert_called_with(404)
        handler.path = '/legacy'
        assert handler.do_GET() == 'legacy'
        handler.path = '/jobs'
        payload = json.dumps(dict(id=str(uuid.uuid4()), kind='image', prompt='busy')).encode()
        handler.rfile = io.BytesIO(payload)
        handler.headers = {'Content-Length': str(len(payload))}
        with lock:
            handler.do_POST()
            handler.shared_reply.assert_called_with(409)
        assert len(scope['results']) == 2
    finally:
        os.chdir(root)
`], 'Shared media worker isolation and admission (offline)');
  }
  if (files.some(file => file.startsWith('deploy/muse-router/') || file === 'scripts/ci-proportional.mjs')) {
    // Exercise both modules in isolation without provider credentials, GPU access or network calls.
    add('deploy/muse-router', 'python3', ['-I', '-B', '-c', `
import asyncio, json, os, runpy, sys, tempfile
from pathlib import Path
from unittest.mock import Mock

root = Path.cwd()
sys.modules.update(aiohttp=Mock(), requests=Mock())
os.environ.update(PILOT_ROOT='https://api.salad.com/api/public/organizations/example',
                  PILOT_GROUP='/projects/test/containers/test', PILOT_GROUP_ID='test',
                  PILOT_SALAD='https://test.salad.cloud/v1', SALAD_DEADLINE='2000000000',
                  SALAD_SAMPLES='samples')
with tempfile.TemporaryDirectory() as tmp:
    os.chdir(tmp)
    try:
        Path('operator.key').write_text('x' * 48)
        d = runpy.run_path(str(root / 'downloads.py'))
        r = runpy.run_path(str(root / 'router.py'))
        node = dict(id='a', machine_id='m', version=3, state='running', started=True,
                    ready=False, update_time='2026-12-26T17:00:00Z')
        start = d['stamp'](node['update_time'])
        now = start + 910
        slow = d['measure'](node, [], now)
        previous = [dict(slow, t=now-60)]
        eligible = d['eligible']
        assert not d['measure'](node, [], start + 800)['slow']
        assert eligible(node, slow, previous, now)
        assert not eligible(node, slow, [], now)
        assert not eligible(dict(node, ready=True), slow, previous, now)
        assert not eligible(node, slow, previous + [dict(event='intent', id='a', t=now-80)], now)
        assert not eligible(node, slow, [dict(slow, t=d['END']-90)], d['END']-30)
        sample = dict(t=now, status='running', instances=[['a','running',True,'m',3],['b','running',False,'n',3]])
        Path('samples').write_text(json.dumps(sample))
        assert r['capacity'](now) == 4 and r['capacity'](now+100) == 0
        assert r['choose'](dict(vast=1, salad=0), now) == 'vast'
        r['blocked']['vast'] = now + 60
        assert r['choose'](dict(vast=1, salad=4), now) == 'salad'
        req = Mock(headers={'Authorization':'Bearer ' + 'x'*48})
        req.path = '/status'
        from unittest.mock import AsyncMock, patch
        with patch.dict(r['serve'].__globals__, DEADLINE=0, engine_ready=AsyncMock(return_value=True)):
            asyncio.run(r['serve'](req))
            assert r['web'].json_response.call_args.args[0]['limits'] == dict(vast=1, salad=0)
    finally:
        os.chdir(root)
`], 'Muse private routing, expiry and slow download safeguards');
  }
  if (files.some(file => file.startsWith('scripts/antseed-muse/'))) {
    if (!code.includes('scripts/antseed-muse/trial.test.mjs')) add('.', 'node', ['--test', 'scripts/antseed-muse/trial.test.mjs'], 'Muse free request bounds and daily quota');
    if (!code.includes('scripts/antseed-muse/bridge.test.mjs')) add('.', 'node', ['--test', 'scripts/antseed-muse/bridge.test.mjs'], 'Muse request validation and streaming');
    add('.', 'bash', ['scripts/antseed-muse/check-container.sh'], 'Muse isolated bridge');
    add('.', 'bash', ['scripts/antseed-muse/check-media.sh'], 'Muse PDF, speech and video conversion on CPU');
  }
  if (files.some(file => antseedWhisperPython.has(file))) {
    add('.', 'python3', ['-I', '-B', '-m', 'unittest', 'discover', '-s', 'scripts/antseed-whisper', '-p', 'test_bridge.py'],
      'AntSeed Whisper audio validation and HTTP routing (loopback only)');
  }
  if (files.some(file => antseedKittenPython.has(file))) {
    add('.', 'python3', ['-I', '-B', '-m', 'unittest', 'discover', '-s', 'scripts/antseed-kitten', '-p', 'test_bridge.py'],
      'AntSeed Kitten speech validation and HTTP routing (mocked engine)');
  }
  if (files.some(file => hostedAssetRotationPython.has(file) || hostedAssetRotationUnit.test(file))) {
    add('.', 'python3', ['-I', '-B', 'deploy/linux/test_renew_hosted_assets_session.py'],
      'hosted assets credential replacement and failed-probe rollback (simulated storage)');
  }
  // Verify the pinned release copy before running any build scripts from it.
  if (files.some(f => f.startsWith('src/agent/') || f === 'config/agent-source.json' || f === 'config/agent-release.json' || f === 'scripts/agent-source.mjs'))
    add('.', 'node', ['scripts/agent-source.mjs'], 'Agent source matches reviewed main revision');
  if (files.some(f => preOwnerLauncher.has(f) || f === 'scripts/check-pre-owner-launcher.sh'))
    add('.', 'bash', ['scripts/check-pre-owner-launcher.sh'], 'PRE owner launcher in an offline container');
  // Private names (people, companies, retired products) never return; see the script.
  add('.', 'node', ['scripts/verify-private-terms.mjs'], 'private terms');
  // Nucleus skips the pre-deploy database copy unless these paths change; DDL elsewhere would bypass it.
  add('.', 'node', ['scripts/verify-ddl-locations.mjs'], 'coordinator schema only in declared paths');
  // Before the workspace installs, while the runner still has the disk for a full image build.
  if (agentImageInputs(files)) add('.', 'bash', ['src/agent/infra/compose/check-image-boot.sh'], 'Agent image build, layer sizes and boot (migrations, API, worker, web, self-host supervisor)');
  if (files.some(pageBrowserFile)) {
    add('.', 'python3', ['-B', '-m', 'unittest', 'discover', '-s', 'src/agent/infra/sandboxes/computer', '-p', 'test_page_browser.py'], 'conversation browser tab protocol');
  }
  if (files.some(f => turboFiles.has(f))) {
    add(desktopScripts, 'python3', ['-I', '-B', '-c',
      'import pathlib,sys; [compile(pathlib.Path(p).read_bytes(), p, "exec") for p in sys.argv[1:]]',
      ...turboPython], 'Desktop Turbo Python syntax');
    for (const test of turboTests) add(desktopScripts, 'python3', ['-I', '-B', test], `Desktop Turbo ${test}`);
    add(desktopScripts, 'sh', ['-n', 'turbo-prerm'], 'Desktop Turbo removal script syntax');
    add('.', 'node', ['--test', linuxInstallerTest], 'Desktop Turbo Linux installer');
  }
  // Both identity suites use the same hash-locked cryptography wheels.
  const preIdentity = files.some(f => preIdentityFiles.has(f));
  if (saladPairing || preIdentity) {
    const venv = '.ci/salad-pair-venv';
    add('.', 'python3', ['-m', 'venv', venv], 'Identity test environment');
    add('.', `${venv}/bin/python`, ['-m', 'pip', 'install', '--no-index', '--require-hashes', '--no-deps', '--only-binary=:all:', '-r', 'scripts/salad-pair-requirements.txt'], 'Pinned identity test dependencies');
    if (preIdentity) add('.', `${venv}/bin/python`, ['-E', '-s', '-B', preIdentityTest], 'PRE identity with disposable keys');
    if (saladPairing) add('.', `${venv}/bin/python`, ['-I', '-B', 'scripts/salad-pair-receiver.test.py'], 'Salad identity, isolation and signing');
  }
  if (saladPairing) {
    for (const test of ['scripts/salad-pair.test.mjs', 'scripts/salad-node-preflight.test.mjs']) {
      if (!code.includes(test)) add('.', 'node', ['--test', test], 'Salad placement and ownership');
    }
  }
  if (files.some(f => installerPython.has(f))) {
    add('.', 'python3', ['-B', '-m', 'unittest', 'discover', '-s', 'deploy/installers', '-p', 'test_*.py'], 'installer promotion ownership, signing and recovery boundaries');
    add('.', 'python3', ['-c', 'import ast,pathlib,sys; [ast.parse(pathlib.Path(p).read_text(encoding="utf8"),filename=p) for p in sys.argv[1:]]', ...installerPython], 'installer publisher Python syntax');
  }
  // The nodes only receive the modules of this list. Without a new one, the release cannot be built.
  if (files.some(f => /^(?:python\/distributed_runtime\/|scripts\/(?:verify-)?native-python-)/.test(f))) {
    add('.', 'node', ['scripts/verify-native-python-product-source.mjs'], 'Python modules packaged for the nodes');
  }
  if (files.some(f => checkpointControlPython.has(f))) {
    add('python', 'python3', ['-I', '-B', '-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-p', 'test_checkpoint_control.py'], 'workspace checkpoint control (local sockets only)');
  }
  if (files.some(f => saladDispatchPython.has(f))) {
    add('python', 'python3', ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-p', 'test_salad_dispatch.py'], 'private Salad dispatch (loopback fakes, no model or GPU)');
  }
  if (files.some(f => linkProbePython.has(f))) {
    add('python', 'python3', ['-I', '-B', '-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-p', 'test_link_probe.py'], 'two-host TCP link probe (loopback only)');
  }
  if (files.some(f => speechServicePython.has(f))) {
    add('python', 'python3', ['-I', '-B', '-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-p', 'test_speech_service.py'], 'unified speech service routing (fake engines, loopback only)');
  }
  if (files.some(f => zonosPython.has(f))) {
    add('python', 'python3', ['-B', '-m', 'unittest', 'tests.test_zonos_engine', 'tests.test_speech_service'], 'ZONOS bounded stream and deployed speech compatibility (no model or GPU)');
  }
  if (files.some(f => memoryEmbeddingPython.has(f))) {
    add('python', 'python3', ['-I', '-B', '-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-p', 'test_qwen06_*.py'], 'memory-embedding replica and forwarder boundaries (no model or GPU)');
    add('.', 'python3', ['-I', '-B', '-m', 'unittest', 'discover', '-s', 'deploy/transcription-openai-bridge', '-p', 'test_*.py'], 'OpenAI transcription bridge boundaries (no ffmpeg or network)');
  }
  if (files.some(f => transcriptionPython.has(f) || f === 'python/transcription-artifacts.json')) {
    add('.', 'python3', ['-I', '-B', '-m', 'unittest', 'discover', '-s', 'python/tests', '-p', 'test_transcription_*.py'], 'native transcription Python boundaries (no model or GPU)');
    add('.', 'python3', ['-c', 'import ast,pathlib,sys; [ast.parse(pathlib.Path(p).read_text(encoding="utf8"),filename=p) for p in sys.argv[1:]]', ...[...transcriptionPython].filter(f => existsSync(f))], 'native transcription Python syntax');
  }
  if (root || agent) add('.', 'npm', ['install', '--global', 'npm@10.9.8', '--no-audit', '--no-fund'], 'pinned npm toolchain');
  const speculationChanged = files.some(f => speculationPython.has(f));
  const ggufStageChanged = files.some(f => ggufStagePython.has(f) || f === 'python/distributed_runtime/stage.py');
  const kokoroChanged = files.some(f => kokoroPython.has(f));
  const stageSeedChanged = files.some(f => stageSeedPython.has(f));
  const modelProfileChanged = files.some(f => modelProfilePython.has(f));
  if (speculationChanged || ggufStageChanged || kokoroChanged || stageSeedChanged || modelProfileChanged) {
    const venv = '.ci/speculation-venv';
    add('.', 'python3', ['-c', 'import sys; assert sys.version_info[:2] == (3, 12), sys.version'], 'speculation runtime interpreter is CPython 3.12');
    add('.', 'python3', ['-m', 'venv', venv], 'speculation runtime virtual environment');
    add('.', `${venv}/bin/python`, ['-m', 'pip', 'install', '--require-hashes', '--only-binary=:all:', '--no-deps', '-r', 'scripts/wheel-locks/linux-x64-cp312.txt'], 'hash-locked CPU runtime wheels');
    if (speculationChanged) for (const test of speculationTests) add('python', `../${venv}/bin/python`, ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-p', test], `speculation runtime ${test} (CPU, no model or GPU)`);
    if (ggufStageChanged) for (const test of ggufStageTests.filter(t => !speculationChanged || !speculationTests.includes(t))) add('python', `../${venv}/bin/python`, ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-p', test], `native GGUF stage ${test} (no binary, model or GPU)`);
    if (kokoroChanged) add('python', `../${venv}/bin/python`, ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-p', 'test_kokoro_engine.py'], 'Kokoro speech engine (fake pipelines, no model or GPU)');
    if (stageSeedChanged) for (const test of stageSeedTests) add('python', `../${venv}/bin/python`, ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-p', test], `stage artifact cache ${test} (CPU, loopback only)`);
    if (modelProfileChanged) add('python', `../${venv}/bin/python`, ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-p', 'test_profile.py'], 'checkpoint profiling and bounded download (CPU, no network)');
  }
  for (const file of code.filter(f => /\.[cm]?js$/.test(f))) {
    add('.', 'node', ['--check', file], `syntax: ${file}`);
    // The store test inspects a prepared Capacitor package (out/), which this runner never builds.
    if (/\.test\.[cm]js$/.test(file) && file !== 'scripts/ci-fast-delivery.test.mjs' && file !== desktopDownloadBrowserTest && file !== linuxInstallerTest && file !== 'src/agent/infra/store/store.test.mjs') {
      if (file.startsWith('src/agent/')) agentScriptTests.push(file);
      else if (!file.startsWith('sidecars/demo-video/')) rootScriptTests.push(file);
    }
  }
  // The demo-video recorder is an isolated sidecar with its own lockfile. Its
  // end-to-end tests render a real video, so CI installs the pinned Chromium
  // and the system ffmpeg its container image also uses.
  // The promo CLI's dev mode recomputes Desktop Dev's profile id; keep the two formulas in step.
  const devIdentityTest = 'scripts/demo-video/dev-identity.test.mjs';
  if (!code.includes(devIdentityTest) && files.some(f => f === 'sidecars/demo-video/cli/dev-stack.mjs' || f === 'src/agent/scripts/desktop-dev-state.mjs'))
    add('.', 'node', ['--test', devIdentityTest], `test: ${devIdentityTest}`);
  if (files.some(f => f.startsWith('sidecars/demo-video/'))) {
    add('sidecars/demo-video', 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], 'demo-video recorder locked dependencies');
    if (process.env.CI === 'true') {
      add('sidecars/demo-video', 'npm', ['exec', '--', 'playwright', 'install', '--with-deps', 'chromium'], 'demo-video recorder Chromium');
      add('.', 'sudo', ['apt-get', 'install', '-y', '--no-install-recommends', 'ffmpeg'], 'demo-video recorder ffmpeg');
    }
    // GitHub's Ubuntu runners forbid the unprivileged user namespaces Chromium's
    // own sandbox needs; the production container keeps it, behind its seccomp profile.
    add('sidecars/demo-video', 'env', [...(process.env.CI === 'true' ? ['DEMO_VIDEO_CHROMIUM_SANDBOX=0'] : []), 'npm', 'test'], 'demo-video recorder tests');
  }
  // Agent's browser contribution imports the root-owned mobile runtime and its WebGPU types.
  if (root || agentWeb || saladPairing) add('.', 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], 'root locked dependencies');
  if (saladPairing && !rootScriptTests.includes('scripts/salad-pair-group.test.mjs')) rootScriptTests.push('scripts/salad-pair-group.test.mjs');
  for (const file of rootScriptTests) add('.', 'node', ['--test', file], `test: ${file}`);
  if (root) {
    for (const script of ['verify:structure', 'verify:architecture', 'verify:component-boundaries']) add('.', 'npm', ['run', script], script);
    const config = files.some(f => /^(package|tsconfig|vitest\.|vite\.)/.test(f));
    for (const [prefix, script] of [['src/', 'typecheck'], ['landing/', 'landing:typecheck'], ['mobile/', 'mobile:typecheck']]) {
      if (config || files.some(f => f.startsWith(prefix) && !f.startsWith('src/agent/'))) add('.', 'npm', ['run', script, '--', '--incremental', '--tsBuildInfoFile', `.ci/${script.replaceAll(':', '-')}.tsbuildinfo`], script);
    }
    const related = code.filter(f => /^(src\/(?!agent\/)|landing\/|tests\/)/.test(f) && !/\.test\.[jt]sx?$/.test(f));
    const tests = code.filter(f => /^(tests\/|landing\/)/.test(f) && /\.test\.[jt]sx?$/.test(f));
    if (parity) for (const file of ['tests/memory-embedding-phone.test.ts', 'landing/src/rebrand/mico-avatar.test.tsx',
      'landing/src/rebrand/forest-bootstrap.test.ts']) if (!tests.includes(file)) tests.push(file);
    if (tests.length) add('.', 'node', ['node_modules/vitest/vitest.mjs', 'run', ...tests, '--maxWorkers', '2', '--no-file-parallelism'], 'root changed tests');
    if (related.length) add('.', 'node', ['node_modules/vitest/vitest.mjs', 'related', ...related, '--run', '--passWithNoTests', '--maxWorkers', '2', '--no-file-parallelism'], 'root affected tests');
    if (files.some(f => /^(src\/(coordinator|contracts)\/salad-group|tests\/(fixtures\/)?salad-group)/.test(f))) {
      add('.', 'node', ['scripts/test-referrals-postgres.mjs', 'tests/salad-group.postgres.test.ts'], 'isolated PostgreSQL group authorization and replacements');
    }
    if (files.some(f => /^(src\/economy\/(managed-|promotional-credits|referrals|wallet-topups|contribution-credit-wallet)|src\/coordinator\/(managed-|referral-routes|wallet-topup-routes)|src\/core\/managed-provider-config|tests\/(managed-|referrals\.)|scripts\/test-referrals-postgres)/.test(f))) {
      add('.', 'node', ['scripts/test-referrals-postgres.mjs', 'tests/managed-purchases.postgres.test.ts', 'tests/referrals.postgres.test.ts'], 'isolated managed wallet and referral PostgreSQL');
    }
    if (files.some(f => /^(src\/economy\/(guest-chat|managed-purchases)|src\/coordinator\/(guest-chat|managed-gateway|managed-free-offers|managed-antseed-)|src\/core\/guest-chat-config|tests\/(guest-chat|fixtures\/guest-chat))/.test(f))) {
      add('.', 'node', ['scripts/test-referrals-postgres.mjs', 'tests/guest-chat.postgres.test.ts'], 'isolated guest chat PostgreSQL limits');
    }
    if (files.some(f => /^(src\/coordinator\/(coordinator-|mesh-service|server|main|worker-hub|mobile-compute-hub|native-replica-placement)|src\/storage\/|tests\/(coordinator-overlap|fixtures\/coordinator-postgres))/.test(f))) {
      add('.', 'node', ['scripts/test-referrals-postgres.mjs', 'tests/coordinator-overlap.postgres.test.ts'], 'isolated PostgreSQL overlapping coordinators');
    }
    if (files.some(f => /^(src\/economy\/(browser-inference|contribution-credit-wallet)|src\/coordinator\/browser-inference|tests\/browser-inference)/.test(f))) {
      add('.', 'node', ['scripts/test-referrals-postgres.mjs', 'tests/browser-inference.postgres.test.ts'], 'isolated browser inference PostgreSQL settlement');
    }
    if (desktopDownloads) {
      add('.', 'node', ['scripts/build-desktop-downloads.mjs'], 'Desktop downloads page build');
      add('.', 'npm', ['ci', '--prefix', 'scripts/desktop-macos', '--ignore-scripts', '--no-audit', '--no-fund'], 'Desktop browser fixture dependencies');
      add('.', 'node', ['scripts/desktop-macos/node_modules/@playwright/test/cli.js', 'install', 'chromium', '--only-shell'], 'Desktop browser fixture Chromium');
      add('.', 'node', ['--test', desktopDownloadBrowserTest], 'Desktop downloads browser fixture');
    }
  }
  if (agent) {
    add('src/agent', 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], 'Agent locked dependencies');
    if (files.some(pageBrowserFile)) {
      add('src/agent', 'npm', ['run', 'check', '--workspace', '@mycellios/sandbox-supervisor'], 'sandbox supervisor types');
      add('src/agent', 'npm', ['exec', '--', 'playwright', 'install', 'chromium', '--no-shell'], 'Managed routine browser Chromium');
      add('src/agent', 'env', ['MYCELLIOS_REQUIRE_CHROMIUM=1', 'python3', '-B', '-m', 'unittest', 'discover', '-s', 'infra/sandboxes/computer', '-p', 'test_page_browser.py', '-k', 'isolated_browser_real', '-k', 'test_routine_'], 'real Chromium routine cookies, storage and cleanup');
    }
    add('src/agent', 'npm', ['run', 'generate', '--workspace', '@mycellios/db'], 'Prisma client generation (no database connection)');
    for (const file of agentScriptTests) {
      // The weekly review tests import Agent TypeScript with .js specifiers.
      const runner = file.startsWith('src/agent/scripts/rrhh/') ? ['src/agent/node_modules/tsx/dist/cli.mjs'] : [];
      add('.', 'node', [...runner, '--test', file], `test: ${file}`);
    }
    const shared = agentShared;
    for (const app of ['web', 'api', 'worker', 'desktop']) {
      if (shared || files.some(f => f.startsWith(`src/agent/apps/${app}/`))) add('src/agent', 'node', ['node_modules/typescript/bin/tsc', '--noEmit', '--incremental', '--tsBuildInfoFile', `../../.ci/agent-${app}.tsbuildinfo`, '-p', `apps/${app}/tsconfig.json`], `Agent ${app} types`);
    }
    const webPushPostgres = 'packages/adapters/src/web-push.postgres.test.ts';
    if (files.some(file => /^src\/agent\/(?:packages\/adapters\/src\/web-push(?:\.postgres\.test)?\.ts|packages\/contracts\/src\/notification-settings\.ts|scripts\/verify-web-push-db\.mjs)$/.test(file)))
      add('src/agent', 'node', ['scripts/verify-web-push-db.mjs'], 'durable Web Push and dismissal races on isolated PostgreSQL');
    const tests = code.filter(f => f.startsWith('src/agent/') && /\.test\.[jt]sx?$/.test(f)).map(f => f.slice('src/agent/'.length)).filter(file => file !== webPushPostgres);
    if (tests.length) add('src/agent', 'node', ['node_modules/vitest/vitest.mjs', 'run', ...tests, '--maxWorkers', '2'], 'Agent changed tests');
    const related = code.filter(f => f.startsWith('src/agent/') && !/\.[cm]?js$/.test(f) && !/\.test\.[jt]sx?$/.test(f) && !f.includes('.config.')).map(f => f.slice('src/agent/'.length));
    const available = availableAgentTests ?? preparedAgentFiles().filter(f => /\.test\.[jt]sx?$/.test(f)).map(f => f.slice('src/agent/'.length));
    const affected = agentAffectedTestFiles(related, available).filter(file => file !== webPushPostgres && !tests.includes(file));
    if (affected.length) add('src/agent', 'node', ['node_modules/vitest/vitest.mjs', 'run', ...affected, '--maxWorkers', '2'], 'Agent affected tests');
    if (files.some(file => /^src\/agent\/(?:apps\/web\/(?:src\/components\/(?:MicoTaskTabs|ThreadMenu)\.tsx|e2e\/fixtures\/mico-task-preview\.tsx)|scripts\/verify-mico-tasks-ui\.mjs)$/.test(file))) {
      add('src/agent', 'npm', ['exec', '--', 'playwright', 'install', 'chromium'], 'Mobile conversation menu Chromium');
      add('src/agent', 'env', ['MICO_ACCEPTANCE_OUTPUT=../../../../.ci/mobile-conversation-menu', 'node', 'scripts/verify-mico-tasks-ui.mjs', '--mobile-menu-only'], 'Mobile conversation menu and delete confirmation in Chromium');
    }
    if (files.some(file => /^src\/agent\/apps\/web\/(?:e2e\/(?:fixtures\/natural-replies\.[a-z]+|natural-replies\.spec\.ts)|src\/(?:components\/(?:TaskActivitySheetContent|TurnActivity|RunActivityStatus|RoutineRunMarker|ai\/PeerExchangeSummary)\.tsx|lib\/(?:natural-turn|peer-exchange-groups)\.ts|pages\/shell\/(?:transcript|message-view)\.tsx))$/.test(file))) {
      add('src/agent', 'npm', ['exec', '--', 'playwright', 'install', 'chromium'], 'Chat activity Chromium');
      add('src/agent/apps/web', 'node', ['../../node_modules/@playwright/test/cli.js', 'test', 'natural-replies.spec.ts', '--workers=1', '--output=../../../../.ci/chat-activity'], 'Completed and live chat activity in mobile and desktop Chromium');
    }
    for (const [pattern, script, label] of [
      [/event-waits?[-.]|verify-autonomy-waits|event_wait_delegation_state|packages\/db\/src\/work-delegation/, 'verify-autonomy-waits-db.ts', 'event wait migration and automatic return on isolated PostgreSQL'],
      [/packages\/db\/src\/work-(?:delegation|controls|reservations)\.ts$|apps\/api\/src\/(?:task|work)-controls\.ts$|packages\/adapters\/src\/work-stop-reconciler\.ts$|packages\/core\/src\/work-resources\.ts$|verify-resilient-work-db|20261104180000_durable_work_delegation/, 'verify-resilient-work-db.ts', 'durable delegation, single dispatch, restart, pause/reassign controls and one return to the parent on isolated PostgreSQL'],
      [/agent-tasks\.ts$|verify-agent-tasks-db/, 'verify-agent-tasks-db.ts', 'Mico-opened conversations, their reports and report recovery on isolated PostgreSQL'],
      [/sidebar.fold|bot-folders|20261115130000_sidebar_folders/, 'verify-sidebar-folders-db.ts', 'folder migration, isolation and hierarchy'],
      [/message-pins|20261115160000_message_pins|20261122200000_message_pin_authors/, 'verify-message-pins-db.ts', 'message pin migrations, Mico pins and account/thread isolation'],
      [/conversation-titles|routes\/development\.ts|packages\/db\/src\/messages\.ts/, 'verify-conversation-titles-db.ts', 'atomic conversation titles and ownership'],
      [/verify-projects-db|routes\/projects\.ts|20261203100000_development_project_archive/, 'verify-projects-db.ts', 'project migration, archive and conversation preservation on isolated PostgreSQL'],
      [/signup-invite|20261122233000_signup_invite|^deploy\/primary-account-(?:beta|public-signup|email-code)\.sql$/, 'verify-signup-invite-db.ts', 'primary account admission and confirmation migrations on isolated PostgreSQL'],
      [/thread-lifecycle|side-threads|thread-deletion|20261122120000_thread_lifecycle/, 'verify-thread-lifecycle-db.ts', 'conversation lifecycle migration, archive, delete and lock races on isolated PostgreSQL'],
      [/routine-thread|routine-run-markers|verify-routine-isolation|webhook-inbound|20261122180000_routine_run_markers/, 'verify-routine-isolation-db.ts', 'routine conversations, run markers and migration on isolated PostgreSQL'],
      [/routine-events?[-.]|routine-event-filter|webhook-inbound|verify-routine-events|20261125120000_routine_signed_webhooks/, 'verify-routine-events-db.ts', 'signed routine events: signatures, receipts, filters, hourly limit and RLS on isolated PostgreSQL'],
      [/(?:workflows|workflow-tools|workflow-stop|workflow-webhooks|workflow-slack|workflow-slack-reply|workflow-answers|verify-workflow-thread-db)\.ts$|workflow_(?:revision_history|signed_webhooks|reply)|routine_isolated_browser/, 'verify-workflow-thread-db.ts', 'workflow ownership, branches, version history, signed webhooks and Slack messages on PostgreSQL'],
      [/conversation-surfaces/, 'verify-conversation-surfaces-db.ts', 'sidebar counts, mark all read and mirrored requests on isolated PostgreSQL'],
      [/20261123090000_mico_requests_and_group_leads|verify-mico-requests-db|bot-message-requests|group-requests|group-handoff|team-awareness/, 'verify-mico-requests-db.ts', 'Mico request settlement, group leads and migration on isolated PostgreSQL'],
      [/message-queue|queue-order|mico-concurrency|routes\/threads\.ts|20261123090000_message_queue_controls|20261123100000_conversation_turn_model/, 'verify-message-queue-db.ts', 'queue operations and turn model persistence on isolated PostgreSQL'],
      [/conversation-branch|thread-lifecycle|artifact-versions/, 'verify-conversation-branch-db.ts', 'branch copies, encryption, idempotency and isolation on isolated PostgreSQL'],
      [/space-members|space-invit|shared-micos|shared-channels|SharedChannels|shared_channel_members|model-credit-observer|routes\/spaces\.ts|packages\/db\/src\/(?:spaces|scope)\.ts|20261125100000_space_members|20261125120000_space_member_sharing/, 'verify-space-members-db.ts', 'Space invitations, shared channels and Micos, isolation, allowances and audit on isolated PostgreSQL'],
      [/migration-history|self-host-images\.ts$/, 'verify-migration-history-db.ts', 'migration check that refuses moving an install to this release, on isolated PostgreSQL'],
      [/mico-script-(credentials|deliveries)|mico-scripts-http/, 'verify-mico-script-credentials-db.ts', 'Mico Scripts credentials, delivery and isolation on PostgreSQL'],
    ]) {
      if (files.some(file => (file.startsWith('src/agent/') || primaryAccountMigration.test(file)) && pattern.test(file)))
        add('src/agent', 'node', ['node_modules/tsx/dist/cli.mjs', `scripts/${script}`], label);
    }
    // Rollback keeps the migrated schema: new migrations must leave main's release working.
    if (files.some(file => /^src\/agent\/(?:packages\/db\/prisma\/migrations\/|packages\/db\/src\/migration-compat\.ts$|scripts\/verify-migration-compat-db\.ts$)/.test(file)))
      add('src/agent', 'node', ['node_modules/tsx/dist/cli.mjs', 'scripts/verify-migration-compat-db.ts'], 'new migrations keep the previous release working on its schema (isolated PostgreSQL)');
    if (files.some(file => /^src\/agent\/(?:packages\/db\/src\/migration-compat\.ts|scripts\/verify-migration-compat-db\.ts)$/.test(file)))
      add('src/agent', 'node', ['node_modules/tsx/dist/cli.mjs', 'scripts/verify-migration-compat-db.ts', '--replay-latest'], 'migration compatibility check replayed on the newest real migration (isolated PostgreSQL)');
    if (files.some(file => /desktop[-_]tool[-_]credits|packages\/db\/src\/model-credits\./.test(file)))
      add('src/agent', 'node', ['node_modules/tsx/dist/cli.mjs', 'scripts/verify-desktop-tool-credits-db.ts'], 'Desktop tool spend ceiling and wallet admission on isolated PostgreSQL');
    if (files.some(file => file.startsWith('src/agent/') && /local-memory|packages\/memory\/src|20261115180000/.test(file)))
      add('src/agent', 'env', ['MEMORY_TEST_EPHEMERAL=1', 'node', 'scripts/verify-local-memory-db.mjs'], 'isolated memory migration, RLS and bounded review reservations');
    if (files.some(f => /^src\/agent\/(?:scripts\/verify-task-conversations|apps\/api\/src\/(?:routes\/task-inbox|task-inbox-conversations)|packages\/adapters\/src\/task-reminders|packages\/db\/prisma\/migrations\/20261115100000_task_followup)/.test(f))) {
      add('src/agent', 'node', ['node_modules/tsx/dist/cli.mjs', 'scripts/verify-task-conversations-route-db.ts'], 'conversation follow-up migration, reminders and RLS in isolated PostgreSQL');
    }
    if (files.some(f => f === 'src/agent/scripts/verify-notification-devices-db.ts' || f.startsWith('src/agent/packages/db/prisma/migrations/20261112110000_mobile_push_devices/'))) {
      add('src/agent', 'node', ['node_modules/tsx/dist/cli.mjs', 'scripts/verify-notification-devices-db.ts'], 'notification device migration and RLS in isolated PostgreSQL');
    }
  }
  return commands;
}

export function eventBase(name, event, head, git) {
  const base = name === 'pull_request' ? event.pull_request?.base?.sha : name === 'merge_group' ? event.merge_group?.base_sha : name === 'push' ? event.before : undefined;
  if (base && /^[a-f0-9]{40}$/.test(base) && !/^0+$/.test(base)) return base;
  if (base && !/^0+$/.test(base)) throw new Error('Invalid comparison revision');
  return git(['rev-parse', `${head}^`]).trim();
}

export function runCI() {
  const git = args => execFileSync('git', args, { encoding: 'utf8' });
  if (!preparedAgentFiles().length) throw Error('Product CI requires node scripts/agent-source.mjs --prepare');
  const head = git(['rev-parse', 'HEAD']).trim();
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const base = eventBase(process.env.GITHUB_EVENT_NAME, event, head, git);
  const files = productChanges(process.cwd(), base, head, { check: true });
  const receipt = { head, base, files, agent: JSON.parse(readFileSync('config/agent-release.json')), status: 'running', checks: [], omitted: ['full suites and global transitive Agent test discovery', 'security scans', 'cross-platform packaging', 'physical device tests', 'live provider/database qualification', 'release build', 'deployment', 'production health verification'] };
  mkdirSync('.ci', { recursive: true });
  const save = () => writeFileSync('.ci/proportional-receipt.json', JSON.stringify(receipt, null, 2) + '\n');
  save();
  try {
    git(['diff', '--check', base, head]);
    receipt.checks.push({ label: 'patch whitespace', status: 'passed' });
    const native = uncoveredNativeFiles(files);
    if (native.length) throw new Error('Python/native changes need a dedicated focused validation job; this TypeScript/JavaScript gate cannot certify them.');
    for (const command of planChecks(files)) {
      // Removed sources still select their surface's types, but cannot be syntax-checked.
      if (/^(syntax|test): /.test(command.label) && !existsSync(command.args.at(-1))) continue;
      console.log(`\nChecking ${command.label}`);
      const run = env => spawnSync(command.bin, command.args, { cwd: command.cwd, stdio: 'inherit', env: { ...env, CI: 'true' } });
      const result = command.args.includes('scripts/verify-migration-compat-db.ts')
        ? withMigrationHistory(process.cwd(), base, run, { replayLatest: command.args.includes('--replay-latest') })
        : run({ ...process.env, CI_BASE_SHA: base });
      receipt.checks.push({ ...command, status: result.status === 0 && !result.error ? 'passed' : 'failed' });
      save();
      if (result.status !== 0 || result.error) throw result.error || new Error(`${command.label} exited ${result.status}`);
    }
    receipt.status = 'passed';
  } catch (error) {
    receipt.status = 'failed';
    receipt.error = error.message;
    throw error;
  } finally {
    save();
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      `## Proportional validation: ${receipt.status}\n\nSource: \`${head}\`. Base: \`${base}\`.\n\n${receipt.checks.map(c => `- ${c.label}: ${c.status}`).join('\n')}\n\nNOT RUN: ${receipt.omitted.join(', ')}.\n\nRelated-test discovery may find no tests; this does not establish behavioral coverage. Sensitive changes retain focused acceptance gates. This check does not authorize or perform a deployment. Release must build the integrated revision, preserve rollback and verify health.\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) runCI();
