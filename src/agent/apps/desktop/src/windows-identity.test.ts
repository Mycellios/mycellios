import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { applyWindowsIdentity, applyWindowsWindowIdentity, repairWindowsShortcuts, WINDOWS_APP_ID, windowsAppId, windowsIcon } from "./windows-identity.js";
import metadata from "../package.json" with { type: "json" };
let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "mycellios-windows-identity-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
async function fixture(overrides: Record<string, unknown> = {}) {
  const desktop = path.join(root, "Desktop"), appData = path.join(root, "AppData");
  const pinned = path.join(appData, "Microsoft", "Internet Explorer", "Quick Launch", "User Pinned", "TaskBar");
  await mkdir(pinned, { recursive: true });
  const file = path.join(pinned, "Mycellios Desktop.lnk");
  await writeFile(file, "original shortcut bytes");
  const executable = path.join(root, "Programs", "Mycellios Desktop.exe");
  const link = { target: executable, args: "", appUserModelId: "electron.app.Mycellios Desktop", icon: "old.ico", iconIndex: 0, ...overrides };
  const shell = { readShortcutLink: vi.fn(() => link), writeShortcutLink: vi.fn((_file: string, _operation: "update", patch: object) => { Object.assign(link, patch); return true; }) };
  const options = { platform: "win32" as const, packaged: true, executable, appData, desktop, backupDirectory: path.join(root, "backup"), shell };
  return { options, file, link, shell };
}
describe("Windows application identity", () => {
  it("keeps the installed runtime and future installer on the existing product ID", () => {
    const setAppUserModelId = vi.fn();
    applyWindowsIdentity({ isPackaged: true, setAppUserModelId }, "win32");
    expect(setAppUserModelId).toHaveBeenCalledExactlyOnceWith(metadata.build.appId);
    expect(WINDOWS_APP_ID).toBe("com.mycellios.agent.desktop");
    expect(windowsAppId(false)).not.toBe(WINDOWS_APP_ID);
    applyWindowsIdentity({ isPackaged: true, setAppUserModelId }, "darwin");
    expect(setAppUserModelId).toHaveBeenCalledTimes(1);
  });
  it("resolves the packaged Windows icon without changing macOS/Linux behavior", async () => {
    await mkdir(path.join(root, "assets")); await writeFile(path.join(root, "assets", "icon.ico"), "icon");
    expect(windowsIcon(root, "win32")).toBe(path.join(root, "assets", "icon.ico"));
    expect(windowsIcon(root, "darwin")).toBeUndefined();
    expect(windowsIcon(path.join(root, "missing"), "win32")).toBeUndefined();
  });
  it("materializes the shell icon outside ASAR and refreshes it on an update", async () => {
    const appPath = path.join(root, "app.asar"), userData = path.join(root, "profile");
    await mkdir(path.join(appPath, "assets"), { recursive: true });
    await writeFile(path.join(appPath, "assets", "icon.ico"), "first icon");
    const icon = windowsIcon(appPath, "win32", userData)!;
    expect(icon.startsWith(userData)).toBe(true);
    expect(await readFile(icon, "utf8")).toBe("first icon");
    expect(windowsIcon(appPath, "win32", userData)).toBe(icon);
    await writeFile(path.join(appPath, "assets", "icon.ico"), "updated icon");
    expect(windowsIcon(appPath, "win32", userData)).toBe(icon);
    expect(await readFile(icon, "utf8")).toBe("updated icon");
  });
  it("sets the same identity on each native window, with a real relaunch icon", () => {
    const win = { setAppDetails: vi.fn(), setIcon: vi.fn() };
    const options = { packaged: true, executable: "C:\\My App\\Mycellios.exe", icon: "C:\\Profile\\icon.ico" };
    applyWindowsWindowIdentity(win, options, "win32");
    expect(win.setAppDetails).toHaveBeenCalledWith({ appId: WINDOWS_APP_ID, appIconPath: options.icon,
      relaunchCommand: '"C:\\My App\\Mycellios.exe"', relaunchDisplayName: "Mycellios Desktop" });
    expect(win.setIcon).toHaveBeenCalledWith(options.icon);
    win.setAppDetails.mockClear(); win.setIcon.mockClear();
    applyWindowsWindowIdentity(win, options, "linux");
    expect(win.setAppDetails).not.toHaveBeenCalled(); expect(win.setIcon).not.toHaveBeenCalled();
    applyWindowsWindowIdentity(win, { ...options, packaged: false }, "win32");
    expect(win.setAppDetails).toHaveBeenCalledWith({ appId: `${WINDOWS_APP_ID}.Development`, appIconPath: options.icon });
  });
  it("uses the real icon in owned pinned links and keeps the repair idempotent", async () => {
    const f = await fixture();
    const options = { ...f.options, icon: path.join(root, "profile", "icon.ico") };
    expect(repairWindowsShortcuts(options)).toMatchObject({ repaired: 1, failed: 0 });
    expect(f.link.icon).toBe(options.icon);
    expect(repairWindowsShortcuts(options)).toMatchObject({ repaired: 0, unchanged: 1 });
  });
  it("repairs the existing pin in place, backs it up and stays unchanged on later launches", async () => {
    const f = await fixture();
    expect(repairWindowsShortcuts(f.options)).toMatchObject({ repaired: 1, failed: 0 });
    expect(f.shell.writeShortcutLink).toHaveBeenCalledExactlyOnceWith(f.file, "update", { target: f.options.executable, appUserModelId: WINDOWS_APP_ID, icon: f.options.executable, iconIndex: 0 });
    const backups = await readdir(f.options.backupDirectory);
    expect(backups).toHaveLength(1);
    expect(await readFile(path.join(f.options.backupDirectory, backups[0]!), "utf8")).toBe("original shortcut bytes");
    expect(f.link.target).toBe(f.options.executable); expect(f.link.args).toBe("");
    expect(repairWindowsShortcuts(f.options)).toMatchObject({ unchanged: 1, repaired: 0 });
    expect(f.shell.writeShortcutLink).toHaveBeenCalledTimes(1);
    expect(await readdir(f.options.backupDirectory)).toEqual(backups);
  });
  it.each([
    { target: "C:\\Other App\\Other.exe" },
    { args: "--user-data-dir=another-profile" },
    { appUserModelId: "a.user.custom.group" },
  ])("preserves unrelated or customized shortcuts: %j", async (overrides) => {
    const f = await fixture(overrides);
    expect(repairWindowsShortcuts(f.options)).toMatchObject({ repaired: 0, skipped: 1 });
    expect(f.shell.writeShortcutLink).not.toHaveBeenCalled();
  });
  it("does not modify real shortcuts during a development or non-Windows launch", async () => {
    const f = await fixture();
    repairWindowsShortcuts({ ...f.options, packaged: false });
    repairWindowsShortcuts({ ...f.options, platform: "linux" });
    expect(f.shell.readShortcutLink).not.toHaveBeenCalled();
  });
  it("reports an unavailable shortcut without preventing app startup", async () => {
    const f = await fixture(); f.shell.readShortcutLink.mockImplementation(() => { throw new Error("locked shortcut"); });
    expect(repairWindowsShortcuts(f.options)).toMatchObject({ repaired: 0, failed: 1 });
  });
});
