import { open } from "node:fs/promises";
import { parseMuseGpu } from "../contracts/muse-gpu.js";

export async function readMuseGpu(file: string | undefined) {
  if (!file) return null;
  try {
    const handle = await open(file, "r");
    try {
      const info = await handle.stat();
      // Compare at the millisecond precision of Date.now(), including same-tick writes.
      const age = Date.now() - Math.floor(info.mtimeMs);
      if (!info.isFile() || info.size > 512 || age < 0 || age >= 12000) return null;
      return parseMuseGpu(JSON.parse(await handle.readFile("utf8")));
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}
