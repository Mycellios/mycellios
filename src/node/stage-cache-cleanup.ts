import { execFile } from "node:child_process";
import { join } from "node:path";

const PACKAGE_ID = /^[0-9a-f]{64}$/;
const CLEANUP_TIMEOUT_MS = 10 * 60_000;

export interface StageCachePackageRemoval {
  pythonExecutable: string;
  pythonPath: string;
  cacheRoot: string;
  packageId: string;
}

/**
 * Removes one sealed package from `<cache>/stage-cas` and prunes only objects no
 * other package references. The Python cache owns the CAS locks, so concurrent
 * acquisitions never observe a half-removed package.
 */
export async function removeStageCachePackage(
  removal: StageCachePackageRemoval,
  run: (executable: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string> = runPython,
): Promise<void> {
  if (!PACKAGE_ID.test(removal.packageId)) throw new Error("stage_cache_package_id_invalid");
  const output = await run(removal.pythonExecutable, [
    "-u", "-m", "distributed_runtime.stage_artifact_cache", "cleanup",
    "--cache-root", join(removal.cacheRoot, "stage-cas"),
    "--package-id", removal.packageId,
    "--prune-package-objects",
  ], { ...process.env, PYTHONPATH: removal.pythonPath, PYTHONDONTWRITEBYTECODE: "1" });
  let result: { target?: unknown; package_removed?: unknown };
  try { result = JSON.parse(output) as typeof result; } catch { throw new Error("stage_cache_cleanup_returned_invalid_json"); }
  if (result.target !== removal.packageId || typeof result.package_removed !== "boolean") {
    throw new Error("stage_cache_cleanup_returned_wrong_target");
  }
}

function runPython(executable: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(executable, args, { env, timeout: CLEANUP_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        // Never forward stderr: a traceback may name local paths.
        if (error) reject(Object.assign(new Error("stage_cache_cleanup_failed"), { code: "stage_cache_cleanup_failed" }));
        else resolve(stdout);
      });
  });
}
