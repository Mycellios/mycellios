import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { registerNativeNodeService, type ServiceCommandRunner } from "../src/node/service-registration.js";
import { resumeNodeInstallationService } from "../src/node/installation-service-resume.js";
import { NODE_FIREWALL_RULE_NAME } from "../src/node/windows-firewall-rule.js";
import type { NodeConfiguration } from "../src/contracts/node-configuration.js";
import type { NodeInstallationManifest } from "../src/contracts/node-uninstall.js";

const cleanup: string[] = [];
afterEach(async () => Promise.all(cleanup.splice(0).map((path) => rm(path, { recursive: true, force: true }))));

describe("native service registration", () => {
  it("installs and starts a bounded systemd service under the dedicated account", async () => {
    const root = await temporaryDirectory(); const calls: string[][] = [];
    const manifest = installation(root, "linux");
    await registerNativeNodeService({ manifest, config: configuration(manifest, { mode: "linux-cgroup-v2" }), run: runner(calls) });
    const unit = await readFile(manifest.serviceDefinitionPath, "utf8");
    expect(unit).toContain("User=mycellios"); expect(unit).toContain(`ReadWritePaths=${JSON.stringify(join(root, "config"))}`);
    expect(calls).toContainEqual(["/bin/systemctl", "enable", "--now", manifest.serviceName]);
  });

  it("registers launchd and SCM with deterministic service identities and no enrollment secret", async () => {
    for (const platform of ["darwin", "win32"] as const) {
      const root = await temporaryDirectory(); const calls: string[][] = [];
      const manifest = installation(root, platform);
      if (platform === "win32") {
        await mkdir(join(root, "install", "bin"), { recursive: true });
        await writeFile(join(root, "install", "bin", "MycelliosNode.exe"), "fixture service wrapper; runner is mocked");
      }
      const isolation = platform === "darwin" ? { mode: "macos-launchd-limits" as const }
        : { mode: "windows-job-object" as const, brokerExecutable: join(root, "install", "bin", "broker.exe") };
      await registerNativeNodeService({ manifest, config: configuration(manifest, isolation), run: runner(calls) });
      const definition = await readFile(manifest.serviceDefinitionPath, "utf8");
      expect(definition).not.toContain("enrollmentToken");
      if (platform === "darwin") expect(calls.some((call) => call[0] === "/bin/launchctl" && call[1] === "kickstart")).toBe(true);
      else {
        expect(calls).toContainEqual(expect.arrayContaining(["sc.exe", "create", manifest.serviceName, "binPath="]));
        expect(calls.flat().join(" ")).toContain("NT AUTHORITY\\LocalService");
      }
    }
  });

  it("allows inbound TCP for the node executable before starting the Windows service", async () => {
    const root = await temporaryDirectory(); const calls: string[][] = [];
    const manifest = await windowsInstallation(root);
    const registration = await registerNativeNodeService({ manifest, config: windowsConfiguration(root, manifest), run: runner(calls) });
    expect(registration).toEqual({ inboundFirewall: "allowed" });
    const netsh = calls.filter((call) => call[0] === "netsh.exe");
    // A stale rule from an earlier install path is replaced, never accumulated.
    expect(netsh[0]).toEqual(["netsh.exe", "advfirewall", "firewall", "delete", "rule", `name=${NODE_FIREWALL_RULE_NAME}`]);
    expect(netsh[1]).toEqual(expect.arrayContaining(["add", "dir=in", "action=allow", `program=${manifest.nodeExecutable}`,
      "protocol=TCP", "profile=private,public"]));
    expect(netsh[1]).not.toEqual(expect.arrayContaining([expect.stringMatching(/^localport=/)]));
    const start = calls.findIndex((call) => call[0] === "sc.exe" && call[1] === "start");
    expect(calls.indexOf(netsh[1]!)).toBeLessThan(start);
  });

  it("still starts the Windows service when the firewall refuses the rule", async () => {
    const root = await temporaryDirectory(); const calls: string[][] = [];
    const manifest = await windowsInstallation(root);
    const run: ServiceCommandRunner = async (executable, arguments_) => {
      calls.push([executable, ...arguments_]);
      return { code: executable === "netsh.exe" ? 1 : 0, stdout: "" };
    };
    await expect(registerNativeNodeService({ manifest, config: windowsConfiguration(root, manifest), run }))
      .resolves.toEqual({ inboundFirewall: "unavailable" });
    expect(calls).toContainEqual(["sc.exe", "start", manifest.serviceName]);
    const linux = installation(root, "linux");
    await expect(registerNativeNodeService({ manifest: linux, config: configuration(linux, { mode: "linux-cgroup-v2" }), run: runner([]) }))
      .resolves.toEqual({ inboundFirewall: "not-managed" });
  });

  it("adds the rule when resuming an existing Windows service installed before it existed", async () => {
    const root = await temporaryDirectory(); const calls: string[][] = [];
    const manifest = await windowsInstallation(root);
    const wrapper = join(root, "service", "MycelliosNode.exe");
    const run: ServiceCommandRunner = async (executable, arguments_) => {
      calls.push([executable, ...arguments_]);
      if (executable === "sc.exe" && arguments_[0] === "query") return { code: 0, stdout: "STATE              : 1  STOPPED" };
      if (executable === "powershell.exe") {
        return { code: 0, stdout: JSON.stringify({ Name: manifest.serviceName, PathName: `"${wrapper}"`, StartName: "NT AUTHORITY\\LocalService" }) };
      }
      return { code: 0, stdout: "" };
    };
    await expect(resumeNodeInstallationService({ manifest, config: windowsConfiguration(root, manifest), run, beforeStart: async () => undefined }))
      .resolves.toEqual({ inboundFirewall: "allowed" });
    const add = calls.findIndex((call) => call[0] === "netsh.exe" && call[3] === "add");
    expect(add).toBeGreaterThan(-1);
    expect(add).toBeLessThan(calls.findIndex((call) => call[0] === "sc.exe" && call[1] === "start"));
  });

  it("resumes a retained macOS identity whose launchd daemon is gone or still loaded", async () => {
    for (const loaded of [false, true]) {
      const root = await temporaryDirectory(); const calls: string[][] = [];
      const manifest = installation(root, "darwin");
      await mkdir(join(root, "service"), { recursive: true });
      // A retained (stale) definition is regenerated from the validated configuration.
      await writeFile(manifest.serviceDefinitionPath, "stale definition");
      let present = loaded; const order: string[] = [];
      const run: ServiceCommandRunner = async (executable, arguments_) => {
        calls.push([executable, ...arguments_]);
        if (executable === "/bin/launchctl" && arguments_[0] === "print") {
          return present ? { code: 0, stdout: `system/io.mycellios.node = {\n\tpath = ${manifest.serviceDefinitionPath}\n}` } : { code: 113, stdout: "" };
        }
        if (executable === "/bin/launchctl" && arguments_[0] === "bootout") { present = false; order.push("bootout"); }
        if (executable === "/bin/launchctl" && arguments_[0] === "bootstrap") order.push("bootstrap");
        return { code: 0, stdout: "" };
      };
      await expect(resumeNodeInstallationService({ manifest, config: configuration(manifest, { mode: "macos-launchd-limits" }), run,
        pause: async () => undefined, beforeStart: async () => { order.push("renew"); } })).resolves.toEqual({ inboundFirewall: "not-managed" });
      expect(order).toEqual(loaded ? ["bootout", "renew", "bootstrap"] : ["renew", "bootstrap"]);
      expect(await readFile(manifest.serviceDefinitionPath, "utf8")).toContain("io.mycellios.node");
      expect(calls).toContainEqual(["/bin/launchctl", "kickstart", "-k", "system/io.mycellios.node"]);
    }
  });

  it("refuses to resume a macOS daemon defined by another installation", async () => {
    const root = await temporaryDirectory(); const manifest = installation(root, "darwin"); const calls: string[][] = [];
    const run: ServiceCommandRunner = async (executable, arguments_) => {
      calls.push([executable, ...arguments_]);
      return arguments_[0] === "print" ? { code: 0, stdout: "\tpath = /Library/LaunchDaemons/other.plist" } : { code: 0, stdout: "" };
    };
    await expect(resumeNodeInstallationService({ manifest, config: configuration(manifest, { mode: "macos-launchd-limits" }), run,
      beforeStart: async () => undefined })).rejects.toThrow("node_install_resume_service_ownership_mismatch");
    expect(calls.some((call) => call[1] === "bootout" || call[1] === "bootstrap")).toBe(false);
  });

  it("fails closed when the service manager rejects registration", async () => {
    const root = await temporaryDirectory(); const manifest = installation(root, "linux");
    const run: ServiceCommandRunner = async (executable, arguments_) => ({ code: executable === "/bin/systemctl" && arguments_[0] === "enable" ? 1 : 0, stdout: "" });
    await expect(registerNativeNodeService({ manifest, config: configuration(manifest, { mode: "linux-cgroup-v2" }), run }))
      .rejects.toThrow("node_service_start_failed");
  });
});

function runner(calls: string[][]): ServiceCommandRunner { return async (executable, arguments_) => { calls.push([executable, ...arguments_]); return { code: 0, stdout: "" }; }; }
function installation(root: string, platform: "linux" | "darwin" | "win32"): NodeInstallationManifest {
  return { schema: "mycellios-node-installation/1", platform, serviceName: platform === "darwin" ? "io.mycellios.node" : "mycellios-node",
    installRoot: join(root, "install"), nodeExecutable: join(root, "install", "bin", platform === "win32" ? "node.exe" : "node"),
    helperEntrypoint: join(root, "install", "app", "node", "uninstall-main.js"), serviceDefinitionPath: join(root, "service", platform === "darwin" ? "io.mycellios.node.plist" : platform === "win32" ? "MycelliosNode.xml" : "mycellios-node.service"),
    configPath: join(root, "config", "node.json"), identityPath: join(root, "identity", "node.json"), cachePath: join(root, "cache"), logsPath: join(root, "logs"), statePath: join(root, "state"), receiptPath: join(root, "receipt", "uninstall.json") };
}
function configuration(manifest: NodeInstallationManifest, isolation: NodeConfiguration["isolation"]): NodeConfiguration {
  return { schema: "mycellios-node-configuration/1", revision: 1, nodeId: "node-a", coordinator: { url: "https://coordinator.example", identityPath: manifest.identityPath }, worker: { configPath: join(manifest.configPath, "..", "worker.json") },
    runtime: { pythonExecutable: join(manifest.installRoot, "runtime", "python"), pythonPath: join(manifest.installRoot, "runtime"), cachePath: manifest.cachePath, stagePort: 9850 },
    limits: { maxConcurrency: 1, maxCpuPercent: 90, maxRamMiB: 8192, maxVramMiB: 0, maxDiskMiB: 32768, maxTemperatureC: 85 }, isolation, updateChannel: "stable", uninstall: { manifestPath: join(manifest.statePath, "installation.json") } };
}
async function windowsInstallation(root: string): Promise<NodeInstallationManifest> {
  await mkdir(join(root, "install", "bin"), { recursive: true });
  await writeFile(join(root, "install", "bin", "MycelliosNode.exe"), "fixture service wrapper; runner is mocked");
  return installation(root, "win32");
}
function windowsConfiguration(root: string, manifest: NodeInstallationManifest): NodeConfiguration {
  return configuration(manifest, { mode: "windows-job-object", brokerExecutable: join(root, "install", "bin", "broker.exe") });
}
async function temporaryDirectory() { const root = await mkdtemp(join(tmpdir(), "mycellios-service-registration-")); cleanup.push(root); return root; }
