// Builds the unsigned Microsoft Store package from the surfaces already compiled in src/agent.
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STORE_ID, directoryDigest, publicIdentity, storeAware, storeConfig, storeFileName, storeIdentity, storeServerEntry } from './store-config.mjs';
import { writeBuildIdentity, hashes } from '../../src/agent/apps/desktop/scripts/desktop-release.mjs';
import { stageDevelopmentResources } from '../../src/agent/apps/desktop/scripts/development-resources.mjs';
import { stageCompactResources } from '../../src/agent/apps/desktop/scripts/compact-resources.mjs';
import { prepareWindowsInstaller } from '../../src/agent/apps/desktop/scripts/windows-installer.mjs';
import { writeStandaloneInstallerConfig } from '../../src/agent/apps/desktop/scripts/standalone-installer-config.mjs';
import { withWindowsCopyRetry } from '../../src/agent/apps/desktop/scripts/windows-copy-retry.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(here, '../../src/agent/apps/desktop');
const argument = name => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
const runtimeMsi = argument('--runtime');
const runtimeSha256 = argument('--sha256');
const out = argument('--out');
if (process.platform !== 'win32' || !runtimeMsi || !runtimeSha256 || !out)
  throw new Error('On Windows use --runtime <verified MSI> --sha256 <pinned hash> --out <directory>');
if (process.env.MYCELLIOS_WINDOWS_SIGNING) throw new Error('The Store signs the package; build it without publisher signing');

const output = path.resolve(out);
const identity = storeIdentity(process.env);
const version = JSON.parse(await readFile(path.join(desktopRoot, 'package.json'), 'utf8')).version;
const buildIdentity = await writeBuildIdentity(desktopRoot, output);
const development = await stageDevelopmentResources(desktopRoot);
const compact = await stageCompactResources(desktopRoot, development, output);
// Only this package's copy of the server changes; see store-postgres.cjs.
const serverEntry = path.join(compact.server, 'compact-server-entry.cjs');
await writeFile(serverEntry, storeServerEntry(await readFile(serverEntry, 'utf8'), await readFile(path.join(here, 'store-postgres.cjs'), 'utf8'),
  directoryDigest(path.join(compact.server, 'node_modules/@embedded-postgres/windows-x64'))));
const installer = await prepareWindowsInstaller({
  separateRuntime: true, desktopRoot, runtimeMsi, runtimeSha256, output, version, development, compact, buildIdentity,
  appControlBinary: path.resolve(desktopRoot, '../../node_modules/agent-desktop/bin/agent-desktop-win32-x64.exe'),
});

const buildResources = path.join(output, 'store-resources');
execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'store-assets.ps1'),
  '-Source', path.join(desktopRoot, 'assets/icon.png'), '-Out', path.join(buildResources, 'appx')], { stdio: 'inherit' });

const config = await writeStandaloneInstallerConfig(desktopRoot, storeConfig(installer, { version, buildResources, identity }), output, 'store-config.json');
const { Arch, build, Platform } = createRequire(path.join(desktopRoot, 'package.json'))('electron-builder');
await withWindowsCopyRetry(() => build({ targets: Platform.WINDOWS.createTarget('appx', Arch.x64), projectDir: desktopRoot, config, publish: 'never' }));

const fileName = storeFileName(version);
const { bytes, sha256 } = await hashes(path.join(output, fileName));
const receipt = {
  schema: 'mycellios-store-package/1',
  version,
  packageVersion: `${version}.0`,
  revision: JSON.parse(await readFile(buildIdentity, 'utf8')).revision,
  fileName,
  bytes,
  sha256,
  storeId: STORE_ID,
  ...publicIdentity(identity),
  storeReady: identity.reserved && storeAware({
    main: await readFile(path.join(desktopRoot, 'src/main.ts'), 'utf8'),
    autoUpdate: await readFile(path.join(desktopRoot, 'src/auto-update.ts'), 'utf8'),
  }),
};
await writeFile(path.join(output, 'store-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify(receipt));
