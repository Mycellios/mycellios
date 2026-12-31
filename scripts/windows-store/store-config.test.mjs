import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { STORE_ID, storeAware, storeConfig, storeIdentity, storeServerEntry } from './store-config.mjs';

const workflow = name => readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8');

test('the Store configuration is an unsigned MSIX with the reserved identity', () => {
  const installer = {
    beforePack: 'verify-release.cjs', afterPack: 'verify-windows-zip32.cjs', artifactName: 'pilot.${ext}',
    directories: { output: 'out', buildResources: 'assets' }, extraResources: [{ from: 'web', to: 'web' }],
    forceCodeSigning: false, win: { target: [{ target: 'nsis' }], icon: 'icon.ico', verifyUpdateCodeSignature: true },
    nsis: { oneClick: false }, publish: [{ provider: 'generic' }],
  };
  const before = structuredClone(installer);
  const identity = storeIdentity({ MICROSOFT_STORE_IDENTITY_NAME: 'Example.App', MICROSOFT_STORE_PUBLISHER_DISPLAY_NAME: 'Example Publisher' });
  assert.equal(identity.reserved, true);
  const config = storeConfig(installer, { version: '1.2.3', buildResources: 'store-resources', identity });
  assert.deepEqual(installer, before);
  assert.deepEqual(config.win, { icon: 'icon.ico', target: [{ target: 'appx', arch: ['x64'] }], signExecutable: false });
  assert.deepEqual(config.directories, { output: 'out', buildResources: 'store-resources' });
  assert.deepEqual(config.extraResources, installer.extraResources);
  assert.equal(config.beforePack, installer.beforePack);
  assert.deepEqual(config.publish, []);
  for (const key of ['nsis', 'afterPack', 'artifactName']) assert.ok(!(key in config), key);
  assert.equal(config.appx.artifactName, 'Mycellios-Desktop-1.2.3-windows-x64-store.msix');
  assert.equal(config.appx.identityName, 'Example.App');
  assert.equal(config.appx.publisher, 'CN=96953356-D80D-4777-86DF-D34BF74D3F90');
  assert.equal(config.appx.publisherDisplayName, 'Example Publisher');
  assert.ok(config.appx.capabilities.includes('runFullTrust'));
  assert.ok(!('reserved' in config.appx));
  assert.equal(STORE_ID, '9NDDS8G2VWHD');
  assert.throws(() => storeConfig(installer, { version: '1.2', buildResources: 'x', identity }), /Invalid Desktop version/);
});

test('without the reserved names the package is only good for qualification', () => {
  const identity = storeIdentity({ MICROSOFT_STORE_IDENTITY_NAME: 'Example.App' });
  assert.equal(identity.reserved, false);
  assert.equal(identity.identityName, 'Mycellios.Qualification');
});

test('the packaged server runs PostgreSQL from a copy outside the protected install', t => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'store-postgres-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const patch = readFileSync(new URL('./store-postgres.cjs', import.meta.url), 'utf8');
  // Stands for the two ways the server loads its PostgreSQL package: by name and by resolved file.
  const probe = `
    const { createRequire } = require('node:module');
    const { pathToFileURL } = require('node:url');
    const resolved = createRequire(__filename).resolve('@embedded-postgres/windows-x64');
    Promise.all([import('@embedded-postgres/windows-x64'), import(pathToFileURL(resolved).href)])
      .then(loaded => console.log(JSON.stringify(loaded.map(module => module.pg_ctl))));
  `;
  const entry = storeServerEntry("require('./compact-resource-preload.cjs');\n" + probe, patch);
  assert.throws(() => storeServerEntry(probe, patch), /Unexpected local server entry/);
  const run = version => {
    const server = path.join(root, 'WindowsApps', `Example.App_${version}_x64__hash`, 'app', 'resources', 'local-server');
    const postgres = path.join(server, 'node_modules', '@embedded-postgres', 'windows-x64');
    mkdirSync(path.join(postgres, 'dist'), { recursive: true });
    writeFileSync(path.join(postgres, 'package.json'), '{"name":"@embedded-postgres/windows-x64","type":"module","exports":"./dist/index.js"}');
    writeFileSync(path.join(postgres, 'dist', 'index.js'),
      "import { fileURLToPath } from 'node:url';\nexport const pg_ctl = fileURLToPath(new URL('../native/pg_ctl.exe', import.meta.url));\n");
    mkdirSync(path.join(postgres, 'native'), { recursive: true });
    writeFileSync(path.join(postgres, 'native', 'pg_ctl.exe'), version);
    writeFileSync(path.join(server, 'compact-resource-preload.cjs'), '');
    writeFileSync(path.join(server, 'compact-server-entry.cjs'), entry);
    const loaded = JSON.parse(execFileSync(process.execPath, [path.join(server, 'compact-server-entry.cjs')],
      { env: { ...process.env, LOCALAPPDATA: root }, encoding: 'utf8' }));
    const copy = path.join(root, 'Packages', 'Example.App_hash', 'LocalCache', 'pg', version, 'native', 'pg_ctl.exe');
    assert.deepEqual(loaded, [copy, copy]);
    assert.equal(readFileSync(copy, 'utf8'), version);
    return copy;
  };
  const first = run('1.0.0.0');
  assert.equal(run('1.0.0.0'), first);
  run('1.0.1.0');
  assert.equal(existsSync(first), false);
});

test('only an Agent release that leaves updates to the Store can be submitted', () => {
  assert.equal(storeAware({ main: 'const store = process.windowsStore === true;', autoUpdate: 'managedByStore: true' }), true);
  assert.equal(storeAware({ main: 'const store = false;', autoUpdate: 'managedByStore: true' }), false);
  assert.equal(storeAware({ main: 'process.windowsStore', autoUpdate: '' }), false);
});

test('the Store package uses the released runtime, stays unsigned and submits only when enabled', () => {
  const store = workflow('desktop-windows-store');
  const release = workflow('desktop-windows-release');
  const runtimes = body => new Set(body.match(/(?<=--sha256 )[a-f0-9]{64}/g));
  assert.deepEqual(runtimes(store), runtimes(release));
  assert.equal(runtimes(store).size, 1);
  assert.doesNotMatch(store, /WINDOWS_SIGNING|azure\/login|id-token/);
  const packaging = store.slice(0, store.indexOf('\n  submit:\n'));
  assert.doesNotMatch(packaging, /secrets\./);
  assert.match(packaging, /branches-ignore: \[main\]\n    paths:\n      - \.github\/workflows\/desktop-windows-store\.yml\n      - scripts\/windows-store\/\*\*/);
  assert.match(packaging, /qualify-store\.ps1/);
  const submit = store.slice(store.indexOf('\n  submit:\n'));
  for (const gate of ["vars.MICROSOFT_STORE_SUBMISSION_ENABLED == 'true'", "github.ref == 'refs/heads/main'", 'inputs.submit == true',
    'environment: microsoft-store', 'if(-not $receipt.storeReady)', `msstore publish $env:PACKAGE --appId ${STORE_ID}`])
    assert.ok(submit.includes(gate), gate);
  assert.match(submit, /microsoft\/microsoft-store-apppublisher@[a-f0-9]{40}/);
});

test('a Store failure cannot fail or delay the coordinated installer release', () => {
  const release = workflow('installer-release');
  const job = release.slice(release.indexOf('\n  store-package:\n'), release.indexOf('\n  server-package:\n'));
  assert.match(job, /continue-on-error: true/);
  assert.match(job, /needs: \[admit, publish\]/);
  assert.match(job, /gh workflow run desktop-windows-store\.yml --ref main -f revision="\$REVISION" -f submit=true/);
  assert.doesNotMatch(job, /secrets\./);
  assert.doesNotMatch(release, /needs:[^\n]*store-package/);
  assert.doesNotMatch(workflow('desktop-windows-release'), /windows-store|msstore|appx/i);
});
