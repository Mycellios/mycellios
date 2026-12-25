# Node cache eviction and self-clearing resource holds

Status: implemented and unit tested (2026-11-28). Not yet qualified on an
installed node.

## Problem

On 2026-11-28 a Windows node paused itself permanently. Its cache
(`C:\ProgramData\Mycellios\Cache`, 41 GB) passed `limits.maxDiskMiB` (32 GiB).
The resource governor wrote `health.json` = failed/`node_disk_limit_exceeded`,
persisted `contributionEnabled: false` in `state/control.json` (the same bit an
owner pause uses) and stopped the agent. Reconciliation deliberately never
undoes a persisted pause, so the node stayed paused until a human resumed it.
Nothing ever removed cache content.

## Design

### Resource holds (`src/node/resource-governor.ts`, `src/node/main.ts`)

- A limit breach starts an incident; the governor keeps observing. The incident
  ends after two consecutive observations inside the recovery margin: 90% of
  the CPU, RAM and disk limits and 5 °C below the temperature limit.
- While an incident is active, the node's work admission policy rejects every
  model with the incident code: no lease, runtime preparation or launch, and
  advertised deployments have no free slot. The memory-embedding replica uses
  the same rejection.
- A disk incident leaves running work alone. Thermal, RAM, CPU and probe
  incidents also interrupt active work through the in-memory agent switch. A
  RAM incident that lasts five minutes restarts the node process.
- Nothing is persisted: `control.json` keeps the owner preference.
  `health.json` stays `ready` with the incident code as `error`, and the
  snapshot reports `state: "degraded"` with `diagnostics.incident`.
- When the incident ends, the agent returns to the persisted owner preference.
  Owner `pause`/`resume` commands and native `contribution.set` keep their
  existing persisted semantics; a resume during an interrupting hold is
  persisted and takes effect when the hold ends.

### Cache eviction (`src/node/cache-eviction.ts`)

- It runs at startup, every 10 minutes, whenever a governor observation reaches
  the high-water mark (85% of `maxDiskMiB`), and when the disk limit trips. It
  evicts down to the low-water mark (70%). Runs are single-flight.
- Evictable entries: `native-embeddings/` (legacy; no code reads it),
  `hub/models--*`, `native-stages/<key>`, `native-gguf-stages/<key>`,
  `llama-cpp-views/<id>-v<n>.gguf`, `stage-cas/packages/<id>`, and
  `.mycellios-evicting-*` leftovers. Legacy content goes first, then least
  recently used. Entries are renamed before deletion; Windows refuses to rename
  one with open files.
- A llama.cpp view is the second copy of a package that was built for any
  executor. The next start derives it again from the package. Packages that a
  node builds for llama.cpp do not have one.
- CAS packages are removed only through
  `distributed_runtime.stage_artifact_cache cleanup --package-id --prune-package-objects`,
  which takes the cache locks and prunes only unshared objects. Seed-only nodes
  have no Python runtime and never evict CAS content.
- Never evicted: `pinned-native-stages`, `component-updates`, `llama-cpp-builds`,
  `memory-embedding`, `process-workspaces`, CAS objects, partials and locks, and
  any unknown folder.
- In use is never evicted. The launch agent is wrapped, so the tracker sees:
  - entries named by a running stage's arguments, its package identity or its
    Hugging Face model, until that stage exits;
  - entries of a prepared deployment, for six hours;
  - everything except legacy content while any preparation is in flight;
  - entries written in the last 30 minutes (downloads and builds).
- Last use is persisted in `state/cache-usage.json` (entry keys and timestamps
  only). Logs carry entry kinds, cache keys, byte counts and MiB totals, never
  paths.

### Upgraded nodes with a persisted legacy pause (`src/node/resource-incident.ts`)

Before replacing it, startup reads the previous `health.json`. It finds a
legacy resource pause when all of these hold:

- the previous record is `failed` with a resource code (current code never
  writes that);
- control is paused and not draining;
- the pause was persisted no later than that record.

On the first accepted reconciliation, the node clears that pause once. It does
so only when the coordinator desired state enables contribution without a
drain, and only if the control revision is unchanged since startup. An owner
`pause` command sets the desired state to disabled, so it is never undone.

Residual case: a fleet-wide operator `contribution.set false` does not update
the desired state. If it was persisted while the old governor kept failing
that same node, it would be cleared. A paused node also gets no automatic
update (`node_paused_by_owner`), so this recovery only runs on nodes updated
by an explicit command or installer.

## Verification

`tests/node-cache-eviction.test.ts`, `tests/node-resource-governor.test.ts`,
`tests/node-resource-incident.test.ts`, `tests/node-command-applicator.test.ts`
and `tests/node-control-state.test.ts`.
