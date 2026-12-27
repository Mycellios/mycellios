import type { FastifyInstance, FastifyReply } from "fastify";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { isAndroidDownload } from "../contracts/android-downloads.js";
import { isDesktopDownloadCatalog, type DesktopDownloadCatalog } from "../contracts/desktop-downloads.js";

const DESKTOP_CATALOGS = {
  default: "catalog.json",
  "macos-arm64": "catalog-macos.json",
  "macos-all": "catalog-macos-all.json",
} as const;
type DesktopVariant = keyof typeof DESKTOP_CATALOGS;
const MAX_CATALOG_BYTES = 64 * 1024;

async function readCatalog(root: string | undefined, folder: "desktop" | "android", name: string): Promise<unknown> {
  if (!root) return null;
  const directory = resolve(root, folder);
  const path = resolve(directory, name);
  try {
    if (await realpath(directory) !== directory || !(await lstat(path)).isFile()) return null;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const details = await file.stat();
      if (!details.isFile() || details.size > MAX_CATALOG_BYTES || await realpath(directory) !== directory) return null;
      // The publisher replaces these small files atomically. Read from one descriptor
      // and enforce the limit even if a file grows after stat.
      const buffer = Buffer.alloc(MAX_CATALOG_BYTES + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
        if (bytesRead === 0) return JSON.parse(buffer.toString("utf8", 0, size)) as unknown;
        size += bytesRead;
      }
      return null;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

function desktopVariant(query: unknown): DesktopVariant | null {
  const params = query as Record<string, unknown>;
  const keys = Object.keys(params);
  if (keys.length === 0) return "default";
  if (keys.length !== 1 || keys[0] !== "include") return null;
  return params.include === "macos-arm64" || params.include === "macos-all" ? params.include : null;
}

function matchesVariant(catalog: DesktopDownloadCatalog, variant: DesktopVariant): boolean {
  if (variant === "macos-all") return true;
  if (catalog.fedora) return false;
  return catalog.packages.every(({ id }) =>
    id === "windows-x64" || id === "linux-x64" || (variant === "macos-arm64" && id === "macos-arm64"),
  );
}

function publicSource({ path, sha256 }: DesktopDownloadCatalog["source"]) {
  return { path, sha256 };
}

function publicPackage(pkg: DesktopDownloadCatalog["packages"][number] | NonNullable<DesktopDownloadCatalog["fedora"]>) {
  const { id, format, fileName, path, bytes, sha256, version, source } = pkg;
  // The publisher uses null for packages without a bundled native runtime.
  const runtimeVersion = "runtimeVersion" in pkg && (pkg.runtimeVersion === null
    || (typeof pkg.runtimeVersion === "string" && /^\d+\.\d+\.\d+$/.test(pkg.runtimeVersion)))
    ? pkg.runtimeVersion : undefined;
  return { id, format, fileName, path, bytes, sha256, version, runtimeVersion, source: source && publicSource(source) };
}

function unavailable(reply: FastifyReply) {
  return reply.code(404).send({ error: { code: "installer_catalog_unavailable" } });
}

function invalidQuery(reply: FastifyReply) {
  return reply.code(400).send({ error: { code: "invalid_installer_catalog_query" } });
}

export function registerInstallerCatalogRoutes(app: FastifyInstance, downloadsRoot: string | undefined): void {
  app.get("/public/v1/desktop-downloads", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const variant = desktopVariant(request.query);
    if (!variant) return invalidQuery(reply);
    const catalog = await readCatalog(downloadsRoot, "desktop", DESKTOP_CATALOGS[variant]);
    if (!isDesktopDownloadCatalog(catalog) || !matchesVariant(catalog, variant)) return unavailable(reply);
    const { schema, version, runtimeVersion, channel, automaticUpdates, packages, source, fedora } = catalog;
    return {
      schema, version, runtimeVersion, channel, automaticUpdates,
      packages: packages.map(publicPackage), source: publicSource(source), fedora: fedora && publicPackage(fedora),
    };
  });

  app.get("/downloads/android/latest.json", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (Object.keys(request.query as object).length) return invalidQuery(reply);
    const catalog = await readCatalog(downloadsRoot, "android", "latest.json");
    if (!isAndroidDownload(catalog)) return unavailable(reply);
    const { schema, version, versionCode, applicationId, minSdk, fileName, path, sourcePath, sha256, bytes,
      signerSha256, revision, tree, automaticUpdates } = catalog;
    const sourceSha256 = "sourceSha256" in catalog && typeof catalog.sourceSha256 === "string"
      && /^[a-f0-9]{64}$/.test(catalog.sourceSha256) ? catalog.sourceSha256 : undefined;
    return { schema, version, versionCode, applicationId, minSdk, fileName, path, sourcePath, sha256, bytes,
      signerSha256, revision, tree, automaticUpdates, sourceSha256 };
  });
}
