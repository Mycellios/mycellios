import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(desktopRoot, "../../../..");
const pkg = JSON.parse(await readFile(path.join(desktopRoot, "package.json"), "utf8"));
const version = pkg.version;

execFileSync(process.execPath, [path.join(desktopRoot, "scripts/build-headless-server.mjs")], {
  stdio: "inherit",
});

const outDir = path.join(desktopRoot, "dist");
const tarballName = `mycellios-server-${version}-linux-x64.tar.gz`;
const tarballPath = path.join(outDir, tarballName);
const stage = await mkdtemp(path.join(tmpdir(), "mycellios-server-pkg-"));

try {
  await mkdir(path.join(stage, "lib"), { recursive: true });
  await mkdir(path.join(stage, "bin"), { recursive: true });
  await mkdir(path.join(stage, "systemd"), { recursive: true });

  await copyFile(
    path.join(desktopRoot, "dist/mycellios-server.mjs"),
    path.join(stage, "lib/mycellios-server.mjs"),
  );
  await chmod(path.join(stage, "lib/mycellios-server.mjs"), 0o755);

  const wrapper = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    'INSTALL_DIR="${MYCELLIOS_SERVER_INSTALL_DIR:-/opt/mycellios-server}"',
    'if [ -x "${INSTALL_DIR}/node/bin/node" ]; then',
    '  NODE_BIN="${INSTALL_DIR}/node/bin/node"',
    "else",
    '  NODE_BIN="$(command -v node)"',
    "fi",
    'exec "$NODE_BIN" "${INSTALL_DIR}/lib/mycellios-server.mjs" "$@"',
    "",
  ].join("\n");
  await writeFile(path.join(stage, "bin/mycellios-server"), wrapper, { mode: 0o755 });

  await copyFile(
    path.join(repoRoot, "deploy/systemd/mycellios-server.service"),
    path.join(stage, "systemd/mycellios-server.service"),
  );

  execFileSync("tar", ["-czf", tarballPath, "-C", stage, "."], { stdio: "inherit" });
  const digest = createHash("sha256").update(await readFile(tarballPath)).digest("hex");
  await writeFile(`${tarballPath}.sha256`, `${digest}  ${tarballName}\n`, "utf8");
  console.log(`Packaged ${tarballPath} (sha256: ${digest})`);
} finally {
  await rm(stage, { recursive: true, force: true });
}
