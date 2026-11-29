import { describe, expect, it } from "vitest";
import { generateWixSource, NODE_MSI_LINK_ARGUMENTS, NODE_MSI_REINSTALL_MODE } from "../scripts/build-node-msi.mjs";

describe("native Windows MSI source", () => {
  it("binds every staged file, a per-machine identity and pairing association", () => {
    const source = generateWixSource({ stagedRoot: "C:\\staged", version: "0.2.77", sourceRevision: "a".repeat(40), files: [
      { path: "bin/node.exe", bytes: 1, sha256: "b".repeat(64) }, { path: "app/node/install-main.js", bytes: 1, sha256: "c".repeat(64) },
      { path: "install.ps1", bytes: 1, sha256: "d".repeat(64) },
    ] });
    expect(source).toContain('InstallScope="perMachine"'); expect(source).toContain(".mycellios-enrollment");
    expect(source).toContain("[INSTALLFOLDER]install.ps1"); expect(source).toContain("%1"); expect(source).toContain("MYCELLIOSSOURCEREVISION");
    expect(source.match(/<File /g)).toHaveLength(4); expect(source).toContain("layout-manifest.json"); expect(source).not.toContain("enrollmentToken");
  });

  it("includes the product manifest exactly once when the inventory already contains it", () => {
    const source = generateWixSource({ stagedRoot: "C:\\staged", version: "0.2.77", sourceRevision: "a".repeat(40), files: [
      { path: "layout-manifest.json", bytes: 1, sha256: "d".repeat(64) },
    ] });
    expect(source.match(/<File /g)).toHaveLength(1);
    expect(source).toContain("layout-manifest.json");
  });

  it("replaces an installed product of the same version from another revision", () => {
    const build = (sourceRevision: string) => generateWixSource({ stagedRoot: "C:\\staged", version: "0.2.124", sourceRevision, files: [{ path: "install.ps1", bytes: 1, sha256: "d".repeat(64) }] });
    const older = build("a".repeat(40)), newer = build("b".repeat(40));
    // package.json is not bumped per revision, so a same-version MajorUpgrade is the only upgrade path.
    expect(newer).toContain('<MajorUpgrade AllowSameVersionUpgrades="yes"');
    const upgradeCode = (source: string) => /UpgradeCode="([^"]+)"/.exec(source)?.[1];
    const productId = (source: string) => /<Product Id="([^"]+)"/.exec(source)?.[1];
    expect(upgradeCode(newer)).toBe(upgradeCode(older));
    expect(productId(newer)).not.toBe(productId(older));
  });

  it("upgrades incrementally: installs over the old product and keeps each file's component across revisions", () => {
    const files = [
      { path: "bin/node.exe", bytes: 1, sha256: "b".repeat(64) },
      { path: "runtime/python/Lib/os.py", bytes: 1, sha256: "c".repeat(64) },
    ];
    const build = (sourceRevision: string, sha256 = "c".repeat(64)) => generateWixSource({
      stagedRoot: "C:\\staged", version: "0.2.124", sourceRevision,
      files: [files[0]!, { ...files[1]!, sha256 }],
    });
    const older = build("a".repeat(40)), newer = build("b".repeat(40), "e".repeat(64));
    // RemoveExistingProducts after InstallExecute: unchanged files are not removed and rewritten.
    expect(newer).toMatch(/<MajorUpgrade [^>]*Schedule="afterInstallExecute"/);
    expect(newer).toContain('AllowSameVersionUpgrades="yes"');
    // Component rules: the GUID follows the path only, never content or revision, and the file is the key path.
    const components = (source: string) => [...source.matchAll(/<Component Id="(cmp_[^"]+)" Guid="([^"]+)"[^>]*><File [^>]*KeyPath="yes"/g)].map((match) => `${match[1]}=${match[2]}`);
    expect(components(newer)).toHaveLength(3);
    expect(components(newer)).toEqual(components(older));
    expect(/cmp_pairing_association" Guid="([^"]+)"/.exec(newer)?.[1]).toBe(/cmp_pairing_association" Guid="([^"]+)"/.exec(older)?.[1]);
    // Versioned files are always rewritten (a same-version rebuild must not stay stale); unversioned ones are hash-compared.
    expect(NODE_MSI_REINSTALL_MODE).toBe("demus");
    expect(newer).toContain('<Property Id="REINSTALLMODE" Value="demus" />');
    expect(NODE_MSI_LINK_ARGUMENTS).not.toContain("-sh");
  });

  it("is deterministic for identical source identity", () => {
    const input = { stagedRoot: "C:\\staged", version: "0.2.77", sourceRevision: "a".repeat(40), files: [{ path: "install.ps1", bytes: 1, sha256: "d".repeat(64) }] };
    expect(generateWixSource(input)).toBe(generateWixSource(input));
  });
});
