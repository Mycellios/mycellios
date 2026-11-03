import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import identity from "../windows-identity.json" with { type: "json" };

export const WINDOWS_APP_ID = identity.appId;
export function windowsAppId(packaged: boolean) {
  return packaged ? WINDOWS_APP_ID : `${WINDOWS_APP_ID}.Development`;
}
export function applyWindowsIdentity(app: { setAppUserModelId(id: string): void; isPackaged: boolean }, platform = process.platform) {
  if (platform === "win32") app.setAppUserModelId(windowsAppId(app.isPackaged));
}
export function windowsIcon(appPath: string, platform = process.platform, userData?: string): string | undefined {
  const icon = path.join(appPath, "assets", identity.iconFile);
  if (platform !== "win32" || !existsSync(icon)) return undefined;
  if (!userData) return icon;
  // Windows shell APIs need a real file, not an ASAR virtual path.
  const directory = path.join(userData, "windows-identity");
  const realIcon = path.join(directory, identity.iconFile);
  if (!existsSync(realIcon) || !readFileSync(realIcon).equals(readFileSync(icon))) {
    mkdirSync(directory, { recursive: true });
    const temporary = `${realIcon}.${process.pid}.tmp`;
    copyFileSync(icon, temporary);
    renameSync(temporary, realIcon);
  }
  return realIcon;
}

export function applyWindowsWindowIdentity(
  win: { setAppDetails(details: { appId: string; appIconPath?: string; relaunchCommand?: string; relaunchDisplayName?: string }): void; setIcon(icon: string): void },
  options: { packaged: boolean; executable: string; icon?: string },
  platform = process.platform,
) {
  if (platform !== "win32") return;
  win.setAppDetails({ appId: windowsAppId(options.packaged),
    ...(options.icon ? { appIconPath: options.icon } : {}),
    ...(options.packaged ? { relaunchCommand: `"${options.executable}"`, relaunchDisplayName: identity.productName } : {}),
  });
  if (options.icon) win.setIcon(options.icon);
}
type Shortcut = { target?: string; args?: string; appUserModelId?: string; icon?: string; iconIndex?: number };
type ShortcutShell = {
  readShortcutLink(file: string): Shortcut;
  writeShortcutLink(file: string, operation: "update", details: Shortcut & { target: string }): boolean;
};
/** Update only this installation's ordinary shortcuts; preserve their target, arguments and pin order. */
export function repairWindowsShortcuts(options: {
  platform: NodeJS.Platform; packaged: boolean; executable: string;
  appData: string; desktop: string; backupDirectory: string; shell: ShortcutShell; icon?: string;
}) {
  const result = { repaired: 0, unchanged: 0, skipped: 0, failed: 0 };
  if (options.platform !== "win32" || !options.packaged) return result;
  const names = ["Mycellios Desktop.lnk", "Mycellios Agent.lnk"];
  const icon = options.icon ?? options.executable;
  const directories = [options.desktop,
    path.join(options.appData, "Microsoft", "Windows", "Start Menu", "Programs"),
    path.join(options.appData, "Microsoft", "Windows", "Start Menu", "Programs", "Mycellios Desktop"),
    path.join(options.appData, "Microsoft", "Internet Explorer", "Quick Launch", "User Pinned", "TaskBar"),
  ];
  const samePath = (a: string, b: string) => path.win32.resolve(a).toLowerCase() === path.win32.resolve(b).toLowerCase();
  for (const directory of directories) for (const name of names) {
    const file = path.join(directory, name);
    if (!existsSync(file)) continue;
    try {
      const link = options.shell.readShortcutLink(file);
      if (!link.target || !samePath(link.target, options.executable) || link.args?.trim() ||
          (link.appUserModelId && link.appUserModelId !== WINDOWS_APP_ID && !identity.legacyAppIds.includes(link.appUserModelId))) {
        result.skipped++; continue;
      }
      if (link.appUserModelId === WINDOWS_APP_ID && link.icon && samePath(link.icon, icon) && (link.iconIndex ?? 0) === 0) {
        result.unchanged++; continue;
      }
      mkdirSync(options.backupDirectory, { recursive: true });
      const backup = path.join(options.backupDirectory, `${createHash("sha256").update(file).digest("hex")}.lnk`);
      try { copyFileSync(file, backup, constants.COPYFILE_EXCL); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      if (!options.shell.writeShortcutLink(file, "update", { target: link.target, appUserModelId: WINDOWS_APP_ID, icon, iconIndex: 0 }))
        throw new Error("Shortcut update failed");
      result.repaired++;
    } catch { result.failed++; }
  }
  return result;
}
