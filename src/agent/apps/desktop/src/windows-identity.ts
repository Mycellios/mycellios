import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import identity from "../windows-identity.json" with { type: "json" };

export const WINDOWS_APP_ID = identity.appId;
export function windowsAppId(packaged: boolean) {
  return packaged ? WINDOWS_APP_ID : `${WINDOWS_APP_ID}.Development`;
}
export function applyWindowsIdentity(app: { setAppUserModelId(id: string): void; isPackaged: boolean }, platform = process.platform) {
  if (platform === "win32") app.setAppUserModelId(windowsAppId(app.isPackaged));
}
export function windowsIcon(appPath: string, platform = process.platform): string | undefined {
  const icon = path.join(appPath, "assets", identity.iconFile);
  return platform === "win32" && existsSync(icon) ? icon : undefined;
}
type Shortcut = { target?: string; args?: string; appUserModelId?: string; icon?: string; iconIndex?: number };
type ShortcutShell = {
  readShortcutLink(file: string): Shortcut;
  writeShortcutLink(file: string, operation: "update", details: Shortcut & { target: string }): boolean;
};
/** Update only this installation's ordinary shortcuts; preserve their target, arguments and pin order. */
export function repairWindowsShortcuts(options: {
  platform: NodeJS.Platform; packaged: boolean; executable: string;
  appData: string; desktop: string; backupDirectory: string; shell: ShortcutShell;
}) {
  const result = { repaired: 0, unchanged: 0, skipped: 0, failed: 0 };
  if (options.platform !== "win32" || !options.packaged) return result;
  const names = ["Mycellios Desktop.lnk", "Mycellios Agent.lnk"];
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
      if (link.appUserModelId === WINDOWS_APP_ID && link.icon && samePath(link.icon, options.executable) && (link.iconIndex ?? 0) === 0) {
        result.unchanged++; continue;
      }
      mkdirSync(options.backupDirectory, { recursive: true });
      const backup = path.join(options.backupDirectory, `${createHash("sha256").update(file).digest("hex")}.lnk`);
      try { copyFileSync(file, backup, constants.COPYFILE_EXCL); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      if (!options.shell.writeShortcutLink(file, "update", { target: link.target, appUserModelId: WINDOWS_APP_ID, icon: options.executable, iconIndex: 0 }))
        throw new Error("Shortcut update failed");
      result.repaired++;
    } catch { result.failed++; }
  }
  return result;
}
