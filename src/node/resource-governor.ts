import { measureCacheDiskBytes } from "./cache-disk-usage.js";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { NodeConfiguration } from "../contracts/node-configuration.js";
import { probeHardware, type HardwareProbe } from "../worker/hardware.js";

export interface NodeResourceObservation {
  cpuPercent: number;
  ramMiB: number;
  diskMiB: number;
  temperatureC: number | null;
}

export interface NodeResourceObserver {
  (): Promise<NodeResourceObservation>;
  resetCpuBaseline?(): void;
}

export interface NodeCpuObservationClock {
  readCpuUsage(): { user: number; system: number };
  nowNanoseconds(): bigint;
}

export interface NodeResourceObserverOptions {
  cpuClock?: NodeCpuObservationClock;
  waitMilliseconds?: (milliseconds: number) => Promise<void>;
}

export type NodeResourceLimitCode =
  | "node_cpu_limit_exceeded"
  | "node_ram_limit_exceeded"
  | "node_disk_limit_exceeded"
  | "node_temperature_limit_exceeded"
  | "node_resource_probe_failed";

export const NODE_RESOURCE_LIMIT_CODES: readonly NodeResourceLimitCode[] = [
  "node_cpu_limit_exceeded",
  "node_ram_limit_exceeded",
  "node_disk_limit_exceeded",
  "node_temperature_limit_exceeded",
  "node_resource_probe_failed",
];

export function isNodeResourceLimitCode(value: unknown): value is NodeResourceLimitCode {
  return typeof value === "string" && (NODE_RESOURCE_LIMIT_CODES as readonly string[]).includes(value);
}

export interface NodeResourceIncident {
  code: NodeResourceLimitCode;
  since: string;
}

export interface NodeResourceGovernorOptions {
  /** Called once when an incident ends after the recovery margin held. */
  onRecover?: (
    incident: NodeResourceIncident,
    observation: NodeResourceObservation,
  ) => Promise<void> | void;
  /** Every successful observation, before classification (cache eviction hook). */
  onObservation?: (observation: NodeResourceObservation) => Promise<void> | void;
  /** Consecutive observations inside the recovery margin that end an incident. */
  recoveryObservations?: number;
  now?: () => Date;
}

/**
 * Observes the owner's resource limits and holds the node while one is
 * exceeded. A resource incident is protective and self-clearing: it never
 * changes the owner's persisted contribution preference, and it ends on its
 * own once usage stays inside the recovery margin (hysteresis) for
 * `recoveryObservations` consecutive observations.
 */
export class NodeResourceGovernor {
  private timer: NodeJS.Timeout | null = null;
  private evaluating = false;
  private stopped = false;
  private incident: NodeResourceIncident | null = null;
  private healthyObservations = 0;
  private readonly recoveryObservations: number;
  private readonly now: () => Date;

  constructor(
    private readonly limits: NodeConfiguration["limits"],
    private readonly observe: NodeResourceObserver,
    private readonly onBreach: (
      code: NodeResourceLimitCode,
      observation: NodeResourceObservation | null,
    ) => Promise<void> | void,
    private readonly intervalMs = 5_000,
    private readonly options: NodeResourceGovernorOptions = {},
  ) {
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 100) {
      throw new Error("node_resource_governor_interval_is_invalid");
    }
    this.recoveryObservations = options.recoveryObservations ?? 2;
    if (!Number.isSafeInteger(this.recoveryObservations) || this.recoveryObservations < 1) {
      throw new Error("node_resource_governor_recovery_is_invalid");
    }
    this.now = options.now ?? (() => new Date());
  }

  /** The current protective hold, or null while every limit is respected. */
  get activeIncident(): NodeResourceIncident | null {
    return this.incident;
  }

  start(): void {
    if (this.timer || this.stopped) return;
    this.observe.resetCpuBaseline?.();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
  }

  async evaluate(): Promise<NodeResourceLimitCode | null> {
    let observation: NodeResourceObservation;
    try {
      observation = await this.observe();
    } catch (error) {
      await this.enter("node_resource_probe_failed", null);
      throw error;
    }
    await this.options.onObservation?.(observation);
    const code = breachedLimit(this.limits, observation);
    if (code) {
      await this.enter(code, observation);
      return code;
    }
    if (this.incident) {
      if (!withinRecoveryMargin(this.limits, observation)) {
        this.healthyObservations = 0;
        return null;
      }
      this.healthyObservations += 1;
      if (this.healthyObservations >= this.recoveryObservations) {
        const ended = this.incident;
        this.incident = null;
        this.healthyObservations = 0;
        await this.options.onRecover?.(ended, observation);
      }
    }
    return null;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async enter(code: NodeResourceLimitCode, observation: NodeResourceObservation | null): Promise<void> {
    this.healthyObservations = 0;
    if (this.incident?.code === code) return;
    this.incident = { code, since: this.incident?.since ?? this.now().toISOString() };
    await this.onBreach(code, observation);
  }

  private async tick(): Promise<void> {
    if (this.evaluating || this.stopped) return;
    this.evaluating = true;
    try {
      await this.evaluate();
    } catch {
      // The probe incident is recorded; the next tick observes again.
    } finally {
      this.evaluating = false;
    }
  }
}

/** Usage must fall clearly below a limit before held work resumes. */
export const NODE_RESOURCE_RECOVERY_RATIO = 0.9;
export const NODE_TEMPERATURE_RECOVERY_MARGIN_C = 5;

export function withinRecoveryMargin(
  limits: NodeConfiguration["limits"],
  observation: NodeResourceObservation,
): boolean {
  if (observation.temperatureC !== null
    && observation.temperatureC > limits.maxTemperatureC - NODE_TEMPERATURE_RECOVERY_MARGIN_C) return false;
  if (observation.ramMiB > limits.maxRamMiB * NODE_RESOURCE_RECOVERY_RATIO) return false;
  if (observation.diskMiB > limits.maxDiskMiB * NODE_RESOURCE_RECOVERY_RATIO) return false;
  if (observation.cpuPercent > limits.maxCpuPercent * NODE_RESOURCE_RECOVERY_RATIO) return false;
  return true;
}

/**
 * A disk incident leaves running work alone: running stages do not grow the
 * cache and admission (including new artifact preparation) is closed. Thermal,
 * memory, CPU and probe incidents also interrupt active work.
 */
export function resourceIncidentInterruptsWork(code: NodeResourceLimitCode): boolean {
  return code !== "node_disk_limit_exceeded";
}

export function breachedLimit(
  limits: NodeConfiguration["limits"],
  observation: NodeResourceObservation,
): NodeResourceLimitCode | null {
  if (observation.temperatureC !== null && observation.temperatureC > limits.maxTemperatureC) {
    return "node_temperature_limit_exceeded";
  }
  if (observation.ramMiB > limits.maxRamMiB) return "node_ram_limit_exceeded";
  if (observation.diskMiB > limits.maxDiskMiB) return "node_disk_limit_exceeded";
  if (observation.cpuPercent > limits.maxCpuPercent) return "node_cpu_limit_exceeded";
  return null;
}

export function createNodeResourceObserver(
  cachePath: string,
  hardwareProbe: () => Promise<HardwareProbe> = probeHardware,
  options: NodeResourceObserverOptions = {},
): NodeResourceObserver & { resetCpuBaseline(): void } {
  const cpuClock = options.cpuClock ?? {
    readCpuUsage: () => process.cpuUsage(),
    nowNanoseconds: () => process.hrtime.bigint(),
  };
  const waitMilliseconds = options.waitMilliseconds ?? ((milliseconds: number) => wait(milliseconds));
  const root = resolve(cachePath);
  let inFlight: Promise<NodeResourceObservation> | null = null;
  let previousCpu = cpuClock.readCpuUsage();
  let previousTime = cpuClock.nowNanoseconds();
  const resetCpuBaseline = () => {
    if (inFlight) return;
    previousCpu = cpuClock.readCpuUsage();
    previousTime = cpuClock.nowNanoseconds();
  };
  const collect = async () => {
    // Include a complete CPU window before charging the probe's own work.
    let remainingMs = 5_000 - Number(cpuClock.nowNanoseconds() - previousTime) / 1_000_000;
    while (remainingMs > 0) {
      await waitMilliseconds(Math.ceil(remainingMs));
      remainingMs = 5_000 - Number(cpuClock.nowNanoseconds() - previousTime) / 1_000_000;
    }
    const [diskBytes, hardware] = await Promise.all([
      measureCacheDiskBytes(root),
      hardwareProbe(),
    ]);
    const cpu = cpuClock.readCpuUsage();
    const now = cpuClock.nowNanoseconds();
    const elapsedMicros = Math.max(1, Number(now - previousTime) / 1_000);
    const usedMicros = Math.max(
      0,
      cpu.user + cpu.system - previousCpu.user - previousCpu.system,
    );
    previousCpu = cpu;
    previousTime = now;
    const temperatures = hardware.gpus
      .map((gpu) => gpu.temperatureC)
      .filter((value): value is number => value !== undefined && Number.isFinite(value));
    return {
      cpuPercent: Math.max(0, Math.min(100, (usedMicros / elapsedMicros) * 100)),
      ramMiB: process.memoryUsage().rss / (1024 * 1024),
      diskMiB: diskBytes / (1024 * 1024),
      temperatureC: temperatures.length > 0 ? Math.max(...temperatures) : null,
    };
  };
  const observe = () => {
    if (!inFlight) inFlight = collect().finally(() => { inFlight = null; });
    return inFlight;
  };
  return Object.assign(observe, { resetCpuBaseline });
}

