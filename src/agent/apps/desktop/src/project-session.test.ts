import { expect, it, vi } from "vitest";
import { nativePreviewContext, nativePreviewScope } from "./project-session.js";

it("separates preview ownership by account, Space, Mico and task while ignoring settings navigation", () => {
  const address = "http://127.0.0.1/app/mico?task=first";
  const scope = nativePreviewScope("server", address, ["owner", "space"]);
  expect(nativePreviewScope("server", `${address}&settings=general`, ["owner", "space"])).toBe(
    scope,
  );
  for (const next of [
    "http://127.0.0.1/app/mico",
    "http://127.0.0.1/app/mico?task=second",
    "http://127.0.0.1/app/other?task=first",
  ])
    expect(nativePreviewScope("server", next, ["owner", "space"])).not.toBe(scope);
  expect(nativePreviewScope("server", address, ["other", "space"])).not.toBe(scope);
  expect(nativePreviewScope("server", address, ["owner", "other"])).not.toBe(scope);
});
it("reads only bounded non-secret owner and Space identifiers from the native app frame", async () => {
  const read = vi.fn(async () => ["user-a", "space-a"]);
  const win = { webContents: { executeJavaScript: read } } as any;
  await expect(nativePreviewContext(win)).resolves.toEqual(["user-a", "space-a"]);
  for (const value of [
    ["user-b", "space-a"],
    [null, null],
  ]) {
    read.mockResolvedValue(value as any);
    await expect(nativePreviewContext(win)).resolves.toEqual(value);
  }
  for (const value of [
    ["user", "x".repeat(257)],
    ["user\nother", "space"],
    {},
    ["owner"],
    [false, null],
  ]) {
    read.mockResolvedValue(value as any);
    await expect(nativePreviewContext(win)).rejects.toThrow("Invalid preview owner context");
  }
});
