import { expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ request: vi.fn(), stop: vi.fn(async () => {}), send: vi.fn() }));
vi.mock("@rakazo/adapters/native-agent-process", () => ({
  findNativeCommand: () => ({ command: "/codex" }),
  NativeAgentProcess: class {
    request = native.request;
    stop = native.stop;
    send = native.send;
  },
}));

import { defaultDevelopmentModel } from "./development-model.js";

it("uses the CLI catalog default without hardcoding or changing global configuration", async () => {
  native.request.mockImplementation(async (method: string) =>
    method === "model/list"
      ? {
          data: [
            { model: "account-default", isDefault: true },
            { model: "other", isDefault: false },
          ],
        }
      : {},
  );
  expect(await defaultDevelopmentModel("codex", "/project")).toBe("account-default");
  expect(native.stop).toHaveBeenCalled();
});
it("retains the ordinary engine default when catalog discovery is unavailable", async () => {
  native.request.mockRejectedValue(new Error("old CLI"));
  expect(await defaultDevelopmentModel("codex", "/project")).toBeUndefined();
  expect(await defaultDevelopmentModel("claude", "/project")).toBeUndefined();
});
