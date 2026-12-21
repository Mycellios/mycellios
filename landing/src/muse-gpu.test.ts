import { mkdtemp, writeFile, utimes, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readMuseGpu } from "../../src/coordinator/muse-gpu";

it("only publishes fresh, valid aggregate Muse readings", async () => {
  const dir = await mkdtemp(join(tmpdir(), "muse-test-"));
  const file = join(dir, "sample");
  try {
    expect(await readMuseGpu(file)).toBeNull();
    const sample = { utilization: 9, usedMiB: 23000, totalMiB: 24576 };
    await writeFile(file, JSON.stringify({ ...sample, other: "ignored" }));
    expect(await readMuseGpu(file)).toEqual(sample);
    await utimes(file, 0, 0);
    expect(await readMuseGpu(file)).toBeNull();
    await writeFile(file, JSON.stringify({ ...sample, utilization: 101 }));
    expect(await readMuseGpu(file)).toBeNull();
  } finally {
    await rm(dir, { recursive: true });
  }
});
