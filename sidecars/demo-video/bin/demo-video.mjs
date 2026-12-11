#!/usr/bin/env node
// Local CLI: renders one screenplay. All logic lives in ../cli/main.mjs, which
// the container image does not ship (see .dockerignore and the Dockerfile).
import {main} from '../cli/main.mjs';

main(process.argv.slice(2), process.env).catch((error) => {
  process.stderr.write(String(error && error.stack ? error.stack : error) + '\n');
  process.exit(1);
});
