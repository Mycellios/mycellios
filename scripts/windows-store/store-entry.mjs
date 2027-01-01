// Store package only: package-store.mjs makes this the app's entry. The Store app must never use
// the installer's data folder (docs/DEVELOPMENT.md, Microsoft Store). An Agent release that
// picks its own folder is left alone; this covers releases that still ask for the installer's.
import path from 'node:path';
import { app } from 'electron';

const setPath = app.setPath.bind(app);
app.setPath = (name, value) => setPath(name, name === 'userData' && path.basename(value) === 'Mycellios Agent'
  ? path.join(path.dirname(value), 'Mycellios Store') : value);
await import('./dist/main.js');
