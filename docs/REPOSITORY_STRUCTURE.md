# Repository structure

Mycellios Engine owns distributed inference, the public site, shared contracts
and coordinated delivery. [Mycellios Agent](https://github.com/Mycellios/agent)
owns the application in a separate repository with its own npm workspace and CI.
[Coordinated builds](DEVELOPMENT.md#agent-source-and-releases) assemble a
temporary application workspace from a reviewed Agent commit.

## Owned areas

| Area | Owner and purpose |
| --- | --- |
| `config/agent-source.json`, `config/agent-release.json` | Immutable Agent commit, product version and assembled application tree |
| `src/agent` | Compatibility endpoints for existing installers, withdrawal notices and release history. Product builds add an ignored workspace here |
| `src/contracts` | Stable schemas, identities and protocol types shared by all TypeScript surfaces |
| `src/coordinator` | API, persistence, admission and route lifecycle |
| `src/distribution` | Profiling, planning, manifests, launch and physical gates |
| `src/transport` | Direct and relayed runtime channels |
| `src/worker`, `src/node` | Enrolled execution nodes and installed native service |
| `python/distributed_runtime` | Native model execution data plane |
| `landing` | Public web and operator interface |
| `landing/src/ui`, `landing/.storybook` | Shared React controls, production patterns and their Storybook catalog |
| `src/mobile` | Installable mobile contribution surface |
| `scripts` | Build, release and verification entry points—not reusable product code |
| `tests`, `python/tests` | Automated and opt-in physical verification |
| `config` | Versioned schemas, policies and safe examples |
| `benchmarks` | Small retained evidence artifacts, never generated build output |
| `deploy`, `container`, `sidecars` | Isolated packaging or OS integration contexts |

## Dependency direction

```text
web / mobile / node / coordinator
                 │
                 ▼
       contracts and domain modules
                 │
                 ▼
 distribution orchestration ──► Python runtime
```

- Contracts do not import applications, UI or infrastructure.
- Runtime orchestration does not depend on UI components.
- Applications may compose domain modules but should not duplicate protocol
  schemas.
- Build and deployment scripts call product entry points; product code does not
  import build scripts.

## Package manager

The supported path is Node.js 24+, npm and the root `package-lock.json`:

```bash
npm ci
npm run verify:structure
```

Nested package manifests under isolated container/OS build contexts are not npm
workspace members and must not influence root dependency resolution.

## Path toward a true package monorepo

Directory movement is deferred until after the two-host physical gate. A safe
future extraction proceeds by dependency direction:

1. `packages/contracts` for protocol-only schemas and types;
2. `packages/runtime-control` for reusable planning and activation logic;
3. `apps/coordinator`, `apps/web` and `apps/mobile`;
4. isolated packaging workspaces only when they need independent dependency
   graphs or releases.

Each extraction must preserve import boundaries, build provenance, a single
lockfile and the native release gates. Moving folders without those boundaries
would create the appearance of a monorepo without its benefits.

## Large-module reduction

The architecture gate records current oversized modules as finite debt. Their
line ceilings may stay equal or decrease, but cannot grow. New modules must
remain below the default ceiling.

Reduction follows risk and dependency direction:

1. extract pure parsing, validation and formatting functions;
2. extract protocol handlers behind existing contracts;
3. split stateful services only after characterization tests cover lifecycle
   and failure behavior;
4. move directories only when the extracted boundary has an independent owner
   or release reason.

The first targets are coordinator route groups, landing panel sections and
Python engine family adapters. Changes should reduce a recorded ceiling rather
than replace one large module with another.
