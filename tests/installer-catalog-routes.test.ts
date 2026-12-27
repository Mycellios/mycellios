import Fastify from "fastify";
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerInstallerCatalogRoutes } from "../src/coordinator/installer-catalog-routes.js";
import { registerPublicDownloadRoutes } from "../src/coordinator/public-download-routes.js";

const desktopUrl = "/public/v1/desktop-downloads";
const androidUrl = "/downloads/android/latest.json";
const version = "0.157.1";
const sha256 = "a".repeat(64);
const desktopPath = `/downloads/desktop/releases/${version}/`;
const androidPath = `/downloads/android/releases/${version}/`;
const source = { path: desktopPath + "source.tar.gz", sha256 };

function desktopPackage(id: string, format: string, fileName: string) {
  return { id, format, fileName, path: desktopPath + fileName, sha256, bytes: 100, version, runtimeVersion: "0.2.95", source };
}

const desktop = {
  schema: "mycellios-desktop-downloads/1", version, runtimeVersion: "0.2.95", channel: "preview", automaticUpdates: false,
  packages: [
    { ...desktopPackage("windows-x64", "EXE", "desktop.exe"), path: desktopPath + "desktop.exe?sha256=" + sha256 },
    desktopPackage("linux-x64", "DEB", "desktop.deb"),
  ], source,
};
const mac = { ...desktop, packages: [...desktop.packages, desktopPackage("macos-arm64", "DMG", "desktop-arm.dmg")] };
const all = {
  ...mac, packages: [...mac.packages, { ...desktopPackage("macos-x64", "DMG", "desktop-intel.dmg"), runtimeVersion: null }],
  fedora: desktopPackage("fedora-x64", "RPM", "desktop.rpm"),
};
const android = {
  schema: "mycellios-android-download/1", version, versionCode: 257001, applicationId: "com.mycellios.android",
  minSdk: 26, fileName: `Mycellios-Android-${version}.apk`, path: androidPath + `Mycellios-Android-${version}.apk`,
  sourcePath: androidPath + "source.tar.gz", sourceSha256: sha256, sha256, bytes: 100, signerSha256: sha256,
  revision: "b".repeat(40), tree: "c".repeat(40), automaticUpdates: false,
};

describe("direct installer catalogs", () => {
  let root: string;
  let app: ReturnType<typeof Fastify>;
  const write = (path: string, value: unknown) => writeFile(join(root, path), JSON.stringify(value));

  beforeEach(async () => {
    root = await mkdtemp(join(await realpath(tmpdir()), "mycellios-installer-catalogs-"));
    await mkdir(join(root, "desktop"));
    await mkdir(join(root, "android"));
    app = Fastify();
    registerInstallerCatalogRoutes(app, root);
    registerPublicDownloadRoutes(app, { downloadsRoot: root, version: "1.2.3", transactions: null });
  });

  afterEach(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  it("serves all four publisher pointers and preserves the native download catalog", async () => {
    for (const [file, url, payload] of [
      ["desktop/catalog.json", desktopUrl, desktop],
      ["desktop/catalog-macos.json", desktopUrl + "?include=macos-arm64", mac],
      ["desktop/catalog-macos-all.json", desktopUrl + "?include=macos-all", all],
      ["android/latest.json", androidUrl, android],
    ] as const) {
      await write(file, payload);
      const response = await app.inject(url);
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual(payload);
    }
    const head = await app.inject({ method: "HEAD", url: androidUrl });
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe("");
    const native = await app.inject("/public/v1/downloads");
    expect(native.json()).toMatchObject({ schema: "mycellios-public-downloads/1", version: "1.2.3" });
  });

  it("rejects unknown, duplicate and extra parameters", async () => {
    for (const query of ["include=", "include=macos-x64", "include=default",
      "include=macos-all&include=macos-all", "include=macos-all&other=1", "file=catalog.json"]) {
      expect((await app.inject(desktopUrl + "?" + query)).statusCode).toBe(400);
    }
    expect((await app.inject(androidUrl + "?file=other.json")).statusCode).toBe(400);
  });

  it("does not substitute a different variant, serve an invalid pointer or expose neighboring files", async () => {
    await write("desktop/catalog.json", desktop);
    await write("desktop/catalog-macos-all.json", { ...all, automaticUpdates: true });
    await writeFile(join(root, "android/latest.json"), "{broken");
    await write("desktop/private.json", desktop);
    await write("android/private.json", android);
    for (const url of [desktopUrl + "?include=macos-arm64", desktopUrl + "?include=macos-all", androidUrl,
      "/downloads/desktop/catalog.json", "/downloads/desktop/private.json", "/downloads/android/private.json",
      "/downloads/desktop/latest/windows-x64", android.path]) {
      expect((await app.inject(url)).statusCode).toBe(404);
    }
    await write("desktop/catalog.json", all);
    expect((await app.inject(desktopUrl)).statusCode).toBe(404);
    await writeFile(join(root, "desktop/catalog.json"), " ".repeat(65_536) + JSON.stringify(desktop));
    expect((await app.inject(desktopUrl)).statusCode).toBe(404);
  });

  it("excludes extra JSON fields and sees an atomic publisher replacement on the next request", async () => {
    const internal = "private";
    await write("desktop/catalog.json", {
      ...desktop, internal, source: { ...source, internal },
      packages: desktop.packages.map((item) => ({ ...item, internal, source: { ...source, internal } })),
    });
    expect((await app.inject(desktopUrl)).json()).toEqual(desktop);
    await write("android/latest.json", { ...android, internal });
    expect((await app.inject(androidUrl)).json()).toEqual(android);
    await write("android/latest.pending", { ...android, versionCode: android.versionCode + 1 });
    await rename(join(root, "android/latest.pending"), join(root, "android/latest.json"));
    expect((await app.inject(androidUrl)).json().versionCode).toBe(android.versionCode + 1);
  });

  it.skipIf(process.platform === "win32")("rejects symlinks in file, directory and configured root", async () => {
    await write("desktop/real.json", desktop);
    await symlink("real.json", join(root, "desktop/catalog.json"));
    expect((await app.inject(desktopUrl)).statusCode).toBe(404);
    await rm(join(root, "desktop/catalog.json"));
    await rename(join(root, "desktop/real.json"), join(root, "desktop/catalog.json"));
    await rename(join(root, "desktop"), join(root, "other-desktop"));
    await symlink("other-desktop", join(root, "desktop"), "dir");
    expect((await app.inject(desktopUrl)).statusCode).toBe(404);

    await write("android/latest.json", android);
    await symlink(root, join(root, "alias"), "dir");
    const alias = Fastify();
    registerInstallerCatalogRoutes(alias, join(root, "alias"));
    try {
      expect((await alias.inject(androidUrl)).statusCode).toBe(404);
    } finally {
      await alias.close();
    }
  });
});
