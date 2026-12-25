import { randomBytes } from "node:crypto";
import { lstat, mkdir, opendir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { LaunchAgent } from "../distribution/launch-supervisor.js";
import type { PythonLaunchProcess, PythonPipelineLaunchDescription } from "../distribution/python-launcher.js";
import { measureCacheDiskBytes } from "./cache-disk-usage.js";

/**
 * Automatic eviction of regenerable node cache content (specs/node-cache-eviction).
 *
 * Only these locations are ever evicted, one entry at a time:
 * - `native-embeddings/` (legacy; no current code reads it) as a whole;
 * - `hub/models--*` Hugging Face sources (re-downloaded on demand);
 * - `native-stages/<key>` compiled stage copies (re-compiled on demand);
 * - `native-gguf-stages/<key>` GGUF stage packages (re-fetched on demand);
 * - `llama-cpp-views/<id>-v<n>.gguf`, the second copy that llama.cpp needs of a
 *   package built for any executor (derived again on demand);
 * - `stage-cas/packages/<id>` through the Python cache's own locked cleanup;
 * - leftovers of an interrupted eviction (`.mycellios-evicting-*`).
 * Everything else (pinned stages, component updates, llama.cpp builds, the
 * memory-embedding artifact, process workspaces, CAS objects, partials and
 * locks, unknown folders) is never touched.
 */
export const LEGACY_CACHE_DIRECTORIES = ["native-embeddings"] as const;
const ENTRY_PARENTS = ["native-stages", "native-gguf-stages"] as const;
const VIEWS = "llama-cpp-views";
const VIEW_FILE = /^([0-9a-f]{64})-v[0-9]+\.gguf$/;
const EVICTING_PREFIX = ".mycellios-evicting-";
const HF_REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const PACKAGE_ID = /^[0-9a-f]{64}$/;

export type CacheEntryKind = "legacy" | "hub-model" | "native-stage" | "gguf-stage" | "llama-cpp-view" | "cas-package";

export interface CacheEntry {
  /** Stable, content-free identity, e.g. `native-stages/<hash>`. */
  key: string;
  kind: CacheEntryKind;
  path: string;
  /** Estimated bytes freed by evicting this entry. */
  bytes: number;
  /** Most recent recorded use or write, epoch milliseconds. */
  lastUsedMs: number;
  /** Most recent write anywhere inside the entry, epoch milliseconds. */
  newestWriteMs: number;
}

export interface CacheEvictionSelection {
  usedBytes: number;
  highWaterBytes: number;
  lowWaterBytes: number;
  protectedKeys: ReadonlySet<string>;
  now: number;
  /** Entries written this recently may be in-progress downloads or builds. */
  recentWriteGraceMs: number;
}

/**
 * Pure selection: nothing above the high-water mark means nothing to do;
 * otherwise evict legacy content first, then least recently used entries,
 * until the estimate reaches the low-water mark. Protected and recently
 * written entries are never selected.
 */
export function selectCacheEvictions(entries: readonly CacheEntry[], selection: CacheEvictionSelection): CacheEntry[] {
  if (selection.usedBytes < selection.highWaterBytes) return [];
  const candidates = entries
    .filter((entry) => entry.bytes > 0
      && !isProtected(entry.key, selection.protectedKeys)
      && (entry.kind === "legacy" || selection.now - entry.newestWriteMs >= selection.recentWriteGraceMs))
    .sort((a, b) => tier(a) - tier(b) || a.lastUsedMs - b.lastUsedMs || a.key.localeCompare(b.key));
  const chosen: CacheEntry[] = [];
  let remaining = selection.usedBytes;
  for (const entry of candidates) {
    if (remaining <= selection.lowWaterBytes) break;
    chosen.push(entry);
    remaining -= entry.bytes;
  }
  return chosen;
}

function tier(entry: CacheEntry): number {
  return entry.kind === "legacy" ? 0 : 1;
}

function isProtected(key: string, protectedKeys: ReadonlySet<string>): boolean {
  if (protectedKeys.has(key)) return true;
  const slash = key.lastIndexOf("/");
  return slash > 0 && protectedKeys.has(`${key.slice(0, slash)}/*`);
}

/** Maps a path inside the cache to the eviction entry that contains it. */
export function cacheEntryKeyForPath(cacheRoot: string, path: string): string | null {
  if (!isAbsolute(path)) return null;
  const rel = relative(resolve(cacheRoot), resolve(path));
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  const parts = rel.split(sep).filter(Boolean);
  const [top, second, third] = parts;
  if (!top) return null;
  if ((LEGACY_CACHE_DIRECTORIES as readonly string[]).includes(top)) return top;
  if (top === "hub") return second?.startsWith("models--") ? `hub/${second}` : null;
  if ((ENTRY_PARENTS as readonly string[]).includes(top)) return second ? `${top}/${second}` : `${top}/*`;
  if (top === "stage-cas") {
    if (second === "packages") return third ? `stage-cas/packages/${third}` : "stage-cas/packages/*";
    // A process reading CAS objects directly keeps every package.
    return "stage-cas/packages/*";
  }
  return null;
}

export function hubKeyForRepository(repository: string): string | null {
  return HF_REPO.test(repository) ? `hub/models--${repository.replace("/", "--")}` : null;
}

/** Every cache entry a launch process or its model names. */
export function cacheKeysForProcess(cacheRoot: string, process: PythonLaunchProcess): Set<string> {
  const keys = new Set<string>();
  const args = process.command.args;
  for (let index = 0; index < args.length; index += 1) {
    const raw = args[index]!;
    for (const value of [raw, raw.includes("=") ? raw.slice(raw.indexOf("=") + 1) : null]) {
      if (!value) continue;
      const key = cacheEntryKeyForPath(cacheRoot, value) ?? hubKeyForRepository(value);
      if (key) keys.add(key);
    }
    if (raw === "--stage-package-identity") {
      const id = args[index + 1]?.replace(/^sha256:/, "");
      if (id && PACKAGE_ID.test(id)) keys.add(`stage-cas/packages/${id}`).add(`${VIEWS}/${id}`);
    }
  }
  if (process.kind !== "cell-member" && process.nativeGguf) {
    const key = cacheEntryKeyForPath(cacheRoot, process.nativeGguf.packagePath);
    if (key) keys.add(key);
  }
  return keys;
}

export function cacheKeysForDescription(cacheRoot: string, description: PythonPipelineLaunchDescription): Set<string> {
  const keys = new Set<string>();
  const model = description.runtimeModel;
  for (const source of [model.source, model.canonicalSource]) {
    if (!source) continue;
    const key = cacheEntryKeyForPath(cacheRoot, source) ?? hubKeyForRepository(source);
    if (key) keys.add(key);
  }
  for (const process of description.launchOrder) {
    for (const key of cacheKeysForProcess(cacheRoot, process)) keys.add(key);
  }
  return keys;
}

const USAGE_SCHEMA = "mycellios-node-cache-usage/1";
const MAX_USAGE_ENTRIES = 4_096;
/** A prepared but not yet started deployment keeps its artifacts this long. */
export const PREPARED_ARTIFACT_RETENTION_MS = 6 * 60 * 60_000;

/**
 * Records which cache entries active and prepared deployments use. Running
 * processes protect their entries until they exit; a preparation in flight
 * pauses eviction of everything but legacy content. Last use is persisted
 * (entry keys and timestamps only) so LRU order survives restarts.
 */
export class NodeCacheUsageTracker {
  private preparations = 0;
  private readonly running = new Map<number, Set<string>>();
  private readonly prepared = new Map<string, number>();
  private readonly launches = new Map<string, Set<string>>();
  private readonly lastUsed = new Map<string, number>();
  private nextRunning = 0;
  private loaded = false;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    readonly cacheRoot: string,
    private readonly usagePath: string | null,
    private readonly now: () => number = Date.now,
  ) {}

  get preparing(): boolean {
    return this.preparations > 0;
  }

  async load(): Promise<void> {
    if (this.loaded || !this.usagePath) { this.loaded = true; return; }
    this.loaded = true;
    try {
      const document = JSON.parse(await readFile(this.usagePath, "utf8")) as { schema?: unknown; entries?: unknown };
      if (document.schema !== USAGE_SCHEMA || typeof document.entries !== "object" || document.entries === null) return;
      for (const [key, value] of Object.entries(document.entries as Record<string, unknown>)) {
        if (typeof value === "number" && Number.isFinite(value) && !this.lastUsed.has(key)) this.lastUsed.set(key, value);
      }
    } catch { /* A missing or damaged index only loses LRU history. */ }
  }

  lastUsedAt(key: string): number | undefined {
    return this.lastUsed.get(key);
  }

  protectedKeys(): Set<string> {
    const now = this.now();
    const keys = new Set<string>();
    for (const set of this.running.values()) for (const key of set) keys.add(key);
    for (const [key, expiresAt] of this.prepared) {
      if (expiresAt > now) keys.add(key); else this.prepared.delete(key);
    }
    return keys;
  }

  /** Marks entries used now; running and prepared entries stay protected. */
  touch(keys: Iterable<string>, retainUntil?: number): void {
    const now = this.now();
    for (const key of keys) {
      this.lastUsed.set(key, now);
      if (retainUntil !== undefined) this.prepared.set(key, Math.max(retainUntil, this.prepared.get(key) ?? 0));
    }
    this.persist();
  }

  forget(key: string): void {
    this.lastUsed.delete(key);
    this.prepared.delete(key);
    this.persist();
  }

  wrap(agent: LaunchAgent): LaunchAgent {
    const tracked: LaunchAgent = Object.create(agent) as LaunchAgent;
    if (agent.prepareRuntime) {
      tracked.prepareRuntime = async (description, ...args) => {
        this.preparations += 1;
        const keys = cacheKeysForDescription(this.cacheRoot, description);
        this.touch(keys, this.now() + PREPARED_ARTIFACT_RETENTION_MS);
        try {
          const processes = await agent.prepareRuntime!(description, ...args);
          for (const process of processes) for (const key of cacheKeysForProcess(this.cacheRoot, process)) keys.add(key);
          this.touch(keys, this.now() + PREPARED_ARTIFACT_RETENTION_MS);
          this.rememberLaunch(description.launchId, keys);
          return processes;
        } finally {
          this.preparations -= 1;
        }
      };
    }
    tracked.start = async (request, signal) => {
      const keys = cacheKeysForProcess(this.cacheRoot, request.process);
      for (const key of this.launches.get(request.launchId) ?? []) keys.add(key);
      const id = this.nextRunning++;
      this.running.set(id, keys);
      this.touch(keys);
      try {
        const handle = await agent.start(request, signal);
        const release = () => {
          this.running.delete(id);
          this.touch(keys, this.now() + PREPARED_ARTIFACT_RETENTION_MS);
        };
        void handle.exited.then(release, release);
        return handle;
      } catch (error) {
        this.running.delete(id);
        throw error;
      }
    };
    return tracked;
  }

  async flush(): Promise<void> {
    await this.writeChain;
  }

  private rememberLaunch(launchId: string, keys: Set<string>): void {
    this.launches.delete(launchId);
    this.launches.set(launchId, new Set(keys));
    while (this.launches.size > 64) this.launches.delete(this.launches.keys().next().value!);
  }

  private persist(): void {
    if (!this.usagePath) return;
    const path = this.usagePath;
    this.writeChain = this.writeChain.then(async () => {
      const entries = [...this.lastUsed.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_USAGE_ENTRIES);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const temporary = `${path}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
      try {
        await writeFile(temporary, `${JSON.stringify({ schema: USAGE_SCHEMA, entries: Object.fromEntries(entries) })}\n`, { mode: 0o600 });
        await rename(temporary, path);
      } finally {
        await rm(temporary, { force: true }).catch(() => undefined);
      }
    }).catch(() => undefined);
  }
}

interface FileStats { bytes: number; newestWriteMs: number; inodes: Map<string, number> }

async function walk(root: string): Promise<FileStats> {
  const stats: FileStats = { bytes: 0, newestWriteMs: 0, inodes: new Map() };
  const visit = async (path: string): Promise<void> => {
    let directory;
    try { directory = await opendir(path); } catch { return; }
    for await (const entry of directory) {
      if (entry.isSymbolicLink()) continue;
      const child = join(path, entry.name);
      if (entry.isDirectory()) { await visit(child); continue; }
      if (!entry.isFile()) continue;
      const info = await lstat(child, { bigint: true }).catch(() => null);
      if (!info?.isFile()) continue;
      const key = info.ino > 0n ? `${info.dev}:${info.ino}` : `path:${child}`;
      const size = Number(info.size);
      stats.newestWriteMs = Math.max(stats.newestWriteMs, Number(info.mtimeMs));
      if (stats.inodes.has(key)) continue;
      stats.inodes.set(key, size);
      stats.bytes += size;
    }
  };
  const top = await lstat(root).catch(() => null);
  if (top?.isDirectory() || top?.isFile()) stats.newestWriteMs = Number(top.mtimeMs);
  if (top?.isDirectory()) await visit(root);
  if (top?.isFile()) stats.bytes = Number(top.size);
  return stats;
}

async function childDirectories(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink()).map((entry) => entry.name);
}

async function childFiles(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
}

export interface CacheScanOptions {
  includeStageCas: boolean;
  lastUsedAt?: (key: string) => number | undefined;
}

/** Lists the evictable entries of a node cache with their reclaimable size. */
export async function scanEvictableCacheEntries(cacheRoot: string, options: CacheScanOptions): Promise<CacheEntry[]> {
  const root = resolve(cacheRoot);
  const entries: CacheEntry[] = [];
  const add = async (key: string, kind: CacheEntryKind, path: string) => {
    const stats = await walk(path);
    entries.push({ key, kind, path, bytes: stats.bytes, newestWriteMs: stats.newestWriteMs,
      lastUsedMs: Math.max(stats.newestWriteMs, options.lastUsedAt?.(key) ?? 0) });
  };
  for (const name of await childDirectories(root)) {
    if ((LEGACY_CACHE_DIRECTORIES as readonly string[]).includes(name)) await add(name, "legacy", join(root, name));
  }
  for (const parent of ["hub", ...ENTRY_PARENTS]) {
    for (const name of await childDirectories(join(root, parent))) {
      if (name.startsWith(EVICTING_PREFIX)) {
        await add(`${parent}/${name}`, "legacy", join(root, parent, name));
      }
    }
  }
  for (const name of await childDirectories(join(root, "hub"))) {
    if (name.startsWith("models--")) await add(`hub/${name}`, "hub-model", join(root, "hub", name));
  }
  for (const name of await childDirectories(join(root, "native-stages"))) {
    if (!name.startsWith(".")) await add(`native-stages/${name}`, "native-stage", join(root, "native-stages", name));
  }
  for (const name of await childDirectories(join(root, "native-gguf-stages"))) {
    if (!name.startsWith(".")) await add(`native-gguf-stages/${name}`, "gguf-stage", join(root, "native-gguf-stages", name));
  }
  for (const name of await childFiles(join(root, VIEWS))) {
    const id = VIEW_FILE.exec(name)?.[1];
    if (id) await add(`${VIEWS}/${id}`, "llama-cpp-view", join(root, VIEWS, name));
    if (name.startsWith(EVICTING_PREFIX)) await add(`${VIEWS}/${name}`, "legacy", join(root, VIEWS, name));
  }
  if (options.includeStageCas) entries.push(...await scanStagePackages(root, options));
  return entries;
}

/**
 * CAS packages are hard links to objects. A package frees the bytes of the
 * files no other package links, which the locked cleanup then prunes.
 */
async function scanStagePackages(root: string, options: CacheScanOptions): Promise<CacheEntry[]> {
  const packagesRoot = join(root, "stage-cas", "packages");
  const packages: Array<{ id: string; stats: FileStats }> = [];
  for (const id of await childDirectories(packagesRoot)) {
    if (PACKAGE_ID.test(id)) packages.push({ id, stats: await walk(join(packagesRoot, id)) });
  }
  const owners = new Map<string, number>();
  for (const { stats } of packages) for (const inode of stats.inodes.keys()) owners.set(inode, (owners.get(inode) ?? 0) + 1);
  return packages.map(({ id, stats }) => {
    let bytes = 0;
    for (const [inode, size] of stats.inodes) if (owners.get(inode) === 1) bytes += size;
    const key = `stage-cas/packages/${id}`;
    return { key, kind: "cas-package" as const, path: join(packagesRoot, id), bytes, newestWriteMs: stats.newestWriteMs,
      lastUsedMs: Math.max(stats.newestWriteMs, options.lastUsedAt?.(key) ?? 0) };
  });
}

export interface CacheEvictionLogger {
  info(message: string): void;
  warn(message: string): void;
}

export interface NodeCacheEvictorOptions {
  cacheRoot: string;
  maxDiskBytes: () => number;
  tracker: NodeCacheUsageTracker;
  /** Removes one CAS package with the Python cache's locked cleanup. Absent: CAS is kept. */
  removeStagePackage?: (packageId: string) => Promise<void>;
  highWaterRatio?: number;
  lowWaterRatio?: number;
  recentWriteGraceMs?: number;
  measure?: (root: string) => Promise<number>;
  logger?: CacheEvictionLogger;
  now?: () => number;
}

export interface CacheEvictionReport {
  reason: string;
  beforeBytes: number;
  afterBytes: number;
  evicted: Array<{ key: string; kind: CacheEntryKind; bytes: number }>;
  failed: number;
  deferred: boolean;
}

export const CACHE_HIGH_WATER_RATIO = 0.85;
export const CACHE_LOW_WATER_RATIO = 0.7;
export const CACHE_RECENT_WRITE_GRACE_MS = 30 * 60_000;
export const CACHE_EVICTION_INTERVAL_MS = 10 * 60_000;
const MAX_EVICTION_ROUNDS = 3;

/** Single-flight runner: startup, periodic, and whenever usage crosses the high-water mark. */
export class NodeCacheEvictor {
  private inFlight: Promise<CacheEvictionReport> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly highWaterRatio: number;
  private readonly lowWaterRatio: number;
  private readonly measure: (root: string) => Promise<number>;
  private readonly logger: CacheEvictionLogger;
  private readonly now: () => number;

  constructor(private readonly options: NodeCacheEvictorOptions) {
    this.highWaterRatio = options.highWaterRatio ?? CACHE_HIGH_WATER_RATIO;
    this.lowWaterRatio = options.lowWaterRatio ?? CACHE_LOW_WATER_RATIO;
    if (!(this.lowWaterRatio > 0 && this.lowWaterRatio < this.highWaterRatio && this.highWaterRatio < 1)) {
      throw new Error("node_cache_eviction_water_marks_are_invalid");
    }
    this.measure = options.measure ?? measureCacheDiskBytes;
    this.logger = options.logger ?? console;
    this.now = options.now ?? Date.now;
  }

  get highWaterBytes(): number { return Math.floor(this.options.maxDiskBytes() * this.highWaterRatio); }
  get lowWaterBytes(): number { return Math.floor(this.options.maxDiskBytes() * this.lowWaterRatio); }

  start(intervalMs = CACHE_EVICTION_INTERVAL_MS): void {
    if (this.timer) return;
    void this.run("startup").catch(() => undefined);
    this.timer = setInterval(() => void this.run("periodic").catch(() => undefined), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Called with each governor observation; starts a run before the limit trips. */
  observe(usedBytes: number): void {
    if (usedBytes >= this.highWaterBytes && !this.inFlight) void this.run("high-water").catch(() => undefined);
  }

  run(reason: string): Promise<CacheEvictionReport> {
    this.inFlight ??= this.evict(reason).finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  private async evict(reason: string): Promise<CacheEvictionReport> {
    const { cacheRoot, tracker } = this.options;
    await tracker.load();
    const beforeBytes = await this.measure(cacheRoot);
    const report: CacheEvictionReport = { reason, beforeBytes, afterBytes: beforeBytes, evicted: [], failed: 0, deferred: false };
    if (beforeBytes < this.highWaterBytes) return report;
    let usedBytes = beforeBytes;
    for (let round = 0; round < MAX_EVICTION_ROUNDS && usedBytes > this.lowWaterBytes; round += 1) {
      // A preparation in flight may be reading or writing any managed entry.
      const preparing = tracker.preparing;
      report.deferred ||= preparing;
      const entries = (await scanEvictableCacheEntries(cacheRoot, {
        includeStageCas: this.options.removeStagePackage !== undefined && !preparing,
        lastUsedAt: (key) => tracker.lastUsedAt(key),
      })).filter((entry) => !preparing || entry.kind === "legacy");
      const chosen = selectCacheEvictions(entries, {
        usedBytes,
        highWaterBytes: round === 0 ? this.highWaterBytes : this.lowWaterBytes,
        lowWaterBytes: this.lowWaterBytes,
        protectedKeys: tracker.protectedKeys(),
        now: this.now(),
        recentWriteGraceMs: this.options.recentWriteGraceMs ?? CACHE_RECENT_WRITE_GRACE_MS,
      });
      if (chosen.length === 0) break;
      let progressed = false;
      for (const entry of chosen) {
        // Recheck: a stage may have started while earlier entries were removed.
        if (isProtected(entry.key, tracker.protectedKeys()) || (entry.kind !== "legacy" && tracker.preparing)) continue;
        try {
          await this.remove(entry);
          tracker.forget(entry.key);
          report.evicted.push({ key: entry.key, kind: entry.kind, bytes: entry.bytes });
          progressed = true;
          this.logger.info(`node_cache_evicted:kind=${entry.kind}:key=${entry.key}:bytes=${entry.bytes}`);
        } catch (error) {
          report.failed += 1;
          const code = (error as NodeJS.ErrnoException).code ?? "error";
          this.logger.warn(`node_cache_eviction_failed:kind=${entry.kind}:key=${entry.key}:code=${code}`);
        }
      }
      usedBytes = await this.measure(cacheRoot);
      if (!progressed) break;
    }
    report.afterBytes = usedBytes;
    if (report.evicted.length > 0 || report.failed > 0 || usedBytes >= this.highWaterBytes) {
      const freed = report.evicted.reduce((sum, entry) => sum + entry.bytes, 0);
      this.logger.info(`node_cache_eviction_completed:reason=${reason}:beforeMiB=${mib(beforeBytes)}:afterMiB=${mib(usedBytes)}`
        + `:limitMiB=${mib(this.options.maxDiskBytes())}:evicted=${report.evicted.length}:freedMiB=${mib(freed)}`
        + `:failed=${report.failed}:deferred=${report.deferred}`);
    }
    return report;
  }

  private async remove(entry: CacheEntry): Promise<void> {
    if (entry.kind === "cas-package") {
      await this.options.removeStagePackage!(entry.key.slice("stage-cas/packages/".length));
      return;
    }
    // Rename first: Windows refuses to move a directory with open files, and a
    // crash mid-delete leaves an `.mycellios-evicting-*` entry for the next run.
    const name = entry.path.slice(entry.path.lastIndexOf(sep) + 1);
    const target = name.startsWith(EVICTING_PREFIX)
      ? entry.path
      : join(dirname(entry.path), `${EVICTING_PREFIX}${name}-${randomBytes(4).toString("hex")}`);
    if (target !== entry.path) await rename(entry.path, target);
    await rm(target, { recursive: true, force: true, maxRetries: 2 });
  }
}

function mib(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}
