import { mkdtemp, writeFile, utimes, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { readMuseGpu } from "../../src/coordinator/muse-gpu";

it("only publishes fresh, valid aggregate Muse readings", async () => {
  const dir = await mkdtemp(join(tmpdir(), "muse-test-"));
  const file = join(dir, "sample");
  const now = 1_700_000_000_000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    expect(await readMuseGpu(file)).toBeNull();
    const sample = { utilization: 9, usedMiB: 23000, totalMiB: 24576 };
    await writeFile(file, JSON.stringify({ ...sample, other: "ignored" }));
    // The file can be written a fraction of a millisecond into the current tick.
    const written = (now + 0.5) / 1000;
    await utimes(file, written, written);
    expect(await readMuseGpu(file)).toEqual(sample);
    clock.mockReturnValue(now - 1);
    expect(await readMuseGpu(file)).toBeNull();
    clock.mockReturnValue(now + 11_999);
    expect(await readMuseGpu(file)).toEqual(sample);
    clock.mockReturnValue(now + 12_000);
    expect(await readMuseGpu(file)).toBeNull();
    await writeFile(file, JSON.stringify({ ...sample, utilization: 101 }));
    await utimes(file, now / 1000, now / 1000);
    clock.mockReturnValue(now);
    expect(await readMuseGpu(file)).toBeNull();
  } finally {
    clock.mockRestore();
    await rm(dir, { recursive: true });
  }
});
