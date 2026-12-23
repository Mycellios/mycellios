// The dedicated Muse host is outside the public worker inventory.
export interface MuseGpu { utilization: number; totalMiB: number; usedMiB: number }
export function parseMuseGpu(value: unknown): MuseGpu | null {
  if (!value || typeof value !== "object") return null;
  const { utilization, totalMiB, usedMiB } = value as MuseGpu;
  if (!Number.isInteger(utilization) || utilization < 0 || utilization > 100 ||
      totalMiB !== 24576 || !Number.isInteger(usedMiB) || usedMiB <= 0 || usedMiB > totalMiB) return null;
  return { utilization, totalMiB, usedMiB };
}
