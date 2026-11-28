# Light self-hosted server

Status: built locally (roadmap track 5 item 5), not released. Operator guide:
`src/agent/docs/self-host.md#light-server`.

## Goal

One command gives one person their own Mycellios server: no Docker computers, no supervisor, no
separate database, no secrets to generate. The full Compose stack stays the choice for teams,
sandboxes and load.

## Design

- Reuses Desktop's local server (`apps/api/src/desktop-local-server.ts`) through a `light` option,
  so both profiles share one tested startup path: embedded PostgreSQL 18 on a free loopback port,
  real Prisma migrations, the job queue migration and the separate runtime role; a generated
  `identity.json` (database, auth, encryption and screen-proxy secrets, mode 600, optionally sealed
  with `MYCELLIOS_LIGHT_DATA_KEY`); `createApp` with in-process wakeups (`WAKEUP_DRIVER=memory`,
  the worker's jobs run in the API process) and in-memory realtime; the built web app served by
  the same listener; content encryption on; `SANDBOX_PROVIDER=none`.
- Differences from Desktop: no Desktop stack token (no host-computer routes), `SIGNUPS_ENABLED=false`,
  MCP private endpoints off unless `MYCELLIOS_LIGHT_MCP_PRIVATE_ENDPOINTS=1`, listen address and
  public origin configurable.
- Owner: `MYCELLIOS_LIGHT_OWNER_EMAIL` and `MYCELLIOS_LIGHT_OWNER_PASSWORD_FILE` (or
  `_PASSWORD`, 16+ characters) on the first start create and verify the owner, give it its Space and
  close signups (`apps/api/src/owner-bootstrap.ts`, shared with `cli/bootstrap-owner`). The
  variables are read once and removed from the environment before PostgreSQL starts. A start with
  no verified owner stops with an explanation.
- Network: loopback by default. Requests whose `Host` is not a loopback name or the declared
  public origin get 421 (DNS rebinding). A public origin must be a bare HTTPS origin, or plain HTTP
  on loopback only, so sessions are never sent in clear over a network.
- Entrypoints: `apps/api/src/cli/light-server.ts` (`npm run dev:light` / `start:light` in
  `@mycellios/api`), `apps/api/src/cli/light-health.ts` (exit 0 when `/ready` answers; the
  container healthcheck). Both are in the API build.
- Container: `infra/compose/docker-compose.light.yml`, one service on the existing app image,
  `/data` volume, owner password as a Compose secret, port published on host loopback with the same
  number inside and out (the Host check needs it).

## Verification

- `apps/api/src/light-server.test.ts`: listen and origin rules, Host allowlist, configuration
  defaults, password file, bad port and insecure origin.
- `node --import tsx scripts/verify-light-server.ts` (from `src/agent`, local only): refuses a first
  start without an owner; starts; `/health`, `/ready`, web page; 421 for a foreign Host; health
  command; signup refused; owner sign-in and an authenticated RPC; restart without owner settings.

Not verified here: the container (no Docker on the build PC; the image must include the
`@embedded-postgres/linux-*` binaries, which `npm ci --ignore-scripts` keeps but nobody has run yet),
an HTTPS reverse proxy in front, and the built web bundle at this origin (the smoke test uses a
fixture page when `apps/web/dist` is absent).

## Limits

One process and one embedded database: no horizontal scaling, no Docker or cloud computers, no
separate worker health. Jobs share the API process, as on Desktop. Backups are a copy of the
stopped data directory.
