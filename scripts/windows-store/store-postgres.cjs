// Store package only: package-store.mjs puts this into the local server entry. Windows protects
// the MSIX install directory: chmod is refused there and PostgreSQL's own tools cannot start
// from it (pg_ctl and initdb relaunch with a restricted token through cmd.exe). The server
// therefore runs a copy of its PostgreSQL package from the app's own local folder.
(() => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { registerHooks } = require('node:module');
  const { pathToFileURL } = require('node:url');
  // <drive>\WindowsApps\<name>_<version>_<arch>_<resource>_<publisher>\...
  const installed = /[\\/]WindowsApps[\\/]([^\\/_]+)_[^\\/]*_([^\\/_]+)[\\/]/.exec(__dirname);
  if (!installed) return;
  const [, name, publisher] = installed;
  // A digest of the packaged PostgreSQL, written by package-store.mjs.
  const key = '__POSTGRES_KEY__';
  const source = path.join(__dirname, 'node_modules', '@embedded-postgres', 'windows-x64');
  // The physical package folder, not a redirected AppData path: processes that do not carry the
  // package identity see it too. Windows removes it with the app.
  const cache = path.join(process.env.LOCALAPPDATA, 'Packages', `${name}_${publisher}`, 'LocalCache', 'pg');
  const target = path.join(cache, key);
  if (!fs.existsSync(target)) {
    // Copied aside and renamed, so an interrupted copy is never used.
    fs.mkdirSync(cache, { recursive: true });
    const staging = `${target}.partial`;
    fs.rmSync(staging, { recursive: true, force: true });
    fs.cpSync(source, staging, { recursive: true });
    fs.renameSync(staging, target);
  }
  for (const old of fs.readdirSync(cache)) {
    if (old === key) continue;
    // A still-running PostgreSQL keeps its files; the next start retries.
    try { fs.rmSync(path.join(cache, old), { recursive: true, force: true }); } catch {}
  }
  const from = pathToFileURL(source + path.sep).href;
  const to = pathToFileURL(target + path.sep).href;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      return result.url.startsWith(from) ? { ...result, url: to + result.url.slice(from.length) } : result;
    },
  });
})();
