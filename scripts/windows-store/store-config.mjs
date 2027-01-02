import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Microsoft Store (MSIX) variant of the Windows Desktop package. The NSIS
// installer keeps its own configuration; this only derives from it.

/** Public values of the product reserved in Partner Center. */
export const STORE_ID = '9NDDS8G2VWHD';
const PUBLISHER = 'CN=96953356-D80D-4777-86DF-D34BF74D3F90';

/**
 * The package identity name and publisher display name carry the account holder's name, so
 * they come from repository variables. Without both, a placeholder identity still builds and
 * installs for qualification, and is never submitted.
 */
export function storeIdentity(env) {
  const identityName = env.MICROSOFT_STORE_IDENTITY_NAME?.trim();
  const publisherDisplayName = env.MICROSOFT_STORE_PUBLISHER_DISPLAY_NAME?.trim();
  const reserved = Boolean(identityName && publisherDisplayName);
  return {
    identityName: reserved ? identityName : 'Mycellios.Qualification',
    publisher: PUBLISHER,
    publisherDisplayName: reserved ? publisherDisplayName : 'Mycellios',
    displayName: 'Mycellios',
    applicationId: 'Mycellios',
    reserved,
  };
}

/** What receipts and logs may say: not the names that identify the account holder. */
export function publicIdentity({ identityName: _identityName, publisherDisplayName: _publisherDisplayName, ...rest }) {
  return rest;
}

export function storeFileName(version) {
  // msstore only accepts .msix, so the builder's default .appx extension is not used.
  return `Mycellios-Desktop-${version}-windows-x64-store.msix`;
}

/** `installer` is the NSIS configuration of the same candidate (prepareWindowsInstaller). */
export function storeConfig(installer, { version, buildResources, identity }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid Desktop version');
  // NSIS, its ZIP32 bound, its update feed and publisher signing do not apply to MSIX.
  const { nsis: _nsis, publish: _publish, afterPack: _afterPack, artifactName: _artifactName, win, ...shared } = installer;
  const { reserved: _reserved, ...appx } = identity;
  return {
    ...shared,
    directories: { ...shared.directories, buildResources },
    // store-entry.mjs keeps the app out of the installer's data folder before the app loads.
    files: [...installer.files, { from: fileURLToPath(new URL('.', import.meta.url)), to: '.', filter: ['store-entry.mjs'] }],
    extraMetadata: { ...installer.extraMetadata, main: 'store-entry.mjs' },
    // The Store signs the package after certification; CI never signs the upload.
    forceCodeSigning: false,
    publish: [],
    win: { icon: win.icon, target: [{ target: 'appx', arch: ['x64'] }], signExecutable: false },
    appx: {
      ...appx,
      artifactName: storeFileName(version),
      backgroundColor: 'transparent',
      languages: ['en-US', 'es-ES'],
      // Partner Center rejects MSIX packages whose minimum is 10.0.17134 or older (Windows 10 1809 onwards).
      minVersion: '10.0.17763.0',
      maxVersionTested: '10.0.26100.0',
      capabilities: ['runFullTrust', 'microphone'],
    },
  };
}

/** Names the PostgreSQL copy after its bytes, so changed binaries are always copied again. */
export function directoryDigest(root) {
  const digest = createHash('sha256');
  for (const name of readdirSync(root, { recursive: true }).sort()) {
    const file = path.join(root, name);
    if (!statSync(file).isFile()) continue;
    digest.update(`${name.replaceAll('\\', '/')}\0`).update(createHash('sha256').update(readFileSync(file)).digest());
  }
  return digest.digest('hex').slice(0, 16);
}

/** Runs `patch` after the packaged resolver of the local server entry and before the server loads. */
export function storeServerEntry(entry, patch, postgresKey) {
  const resolver = /^require\('\.\/compact-resource-preload\.cjs'\);\r?\n/.exec(entry)?.[0];
  if (!resolver) throw new Error('Unexpected local server entry');
  if (!patch.includes("'__POSTGRES_KEY__'")) throw new Error('The server patch has no PostgreSQL key');
  return resolver + patch.replace("'__POSTGRES_KEY__'", JSON.stringify(postgresKey)) + entry.slice(resolver.length);
}

/**
 * The Store updates its own installs. A pinned Agent release that still runs the
 * app's updater inside the package is built and tested, but never submitted.
 */
export function storeAware({ main, autoUpdate }) {
  return main.includes('process.windowsStore') && autoUpdate.includes('managedByStore');
}
