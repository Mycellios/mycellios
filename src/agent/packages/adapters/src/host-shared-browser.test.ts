import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { startHostComputerServer } from "./host-computer-server.js";
import { HostComputerSandbox } from "./host-computer-sandbox.js";
import { ComputerBrowserProvider } from "./computer-browser.js";
it("transports the owned actor and original task identity to the shared browser, without desktop fallback", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "mc-shared-browser-")),
    token = "ab".repeat(32);
  const host = await startHostComputerServer({ root, token, hostname: "127.0.0.1" });
  try {
    host.setEnabled(true);
    const sandbox = new HostComputerSandbox(`http://127.0.0.1:${host.port}`, token);
    const ctx = {
      operationId: "test",
      traceId: "test",
      userId: "owner",
      spaceId: "space",
      botId: "mico",
      runId: "run",
      signal: new AbortController().signal,
    };
    const computer = await sandbox.provision({ botId: "mico", homePath: "" }, ctx),
      browser = new ComputerBrowserProvider({ sandbox });
    expect(
      (await browser.navigate(computer, { url: "http://localhost:3000" }, ctx)).fallback,
    ).toBeUndefined();
    await mkdir(path.join(root, "task"));
    const release = await host.bindTaskProject(
      "thread-one",
      "mico",
      path.join(root, "task"),
      async () => {},
    );
    const handler = vi.fn(async () => ({
      ok: true as const,
      surface: "shared" as const,
      url: "http://localhost:3000/",
      title: "Same page",
      tree: "Owned page",
      elements: [],
    }));
    host.setPageBrowser(handler);
    const task = { ...ctx, projectSessionId: "thread-one" };
    expect((await browser.snapshot(computer, {}, task)).tree).toBe("Owned page");
    expect(handler.mock.calls[0]![0]).toMatchObject({
      botId: "mico",
      userId: "owner",
      spaceId: "space",
      projectSessionId: "thread-one",
      runId: "run",
      request: { command: "snapshot" },
    });
    release();
    const refusal = await browser.act(
      computer,
      { actions: [{ kind: "click", ref: "stale" }] },
      task,
    );
    expect(refusal).toMatchObject({ ok: false, uncertain: true });
    expect(refusal.fallback).toBeUndefined();
    expect(handler).toHaveBeenCalledTimes(1);
    host.setEnabled(false);
    expect((await browser.snapshot(computer, {}, ctx)).fallback).toBeUndefined();
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
