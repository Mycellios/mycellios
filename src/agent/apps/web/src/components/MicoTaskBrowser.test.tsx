// @vitest-environment jsdom

import type { ButtonHTMLAttributes, InputHTMLAttributes, SelectHTMLAttributes } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { DevelopmentProjectsBridge } from "../../../../packages/contracts/src/development-projects";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, index) => text + part + (values[index] ?? ""), ""),
  }),
}));
vi.mock("@rakazo/ui-web", () => ({
  Button: ({
    variant: _,
    size: _size,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => (
    <button {...props} />
  ),
  Input: (props: InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  NativeSelect: (props: SelectHTMLAttributes<HTMLSelectElement>) => <select {...props} />,
}));
vi.mock("./NativeProjectPreview", () => ({
  NativeProjectPreview: ({ url }: { url: string }) => <div data-preview-url={url} />,
}));

import { MicoTaskBrowser } from "./MicoTaskBrowser";

const idle = { phase: "idle", profiles: [], services: [], urls: [], logs: "" } as const;
let cleanup = () => {};
afterEach(async () => {
  await act(async () => cleanup());
  vi.restoreAllMocks();
});
async function render(services: ReturnType<typeof vi.fn>) {
  const prepare = vi.fn(async () => ({}));
  const bridge = { services, prepare } as unknown as DevelopmentProjectsBridge;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    root.unmount();
    host.remove();
  };
  await act(async () => {
    root.render(
      <MicoTaskBrowser bridge={bridge} taskId="task" onDraft={() => {}} onClose={() => {}} />,
    );
  });
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((button) => button.textContent === label)!;
  return { prepare, host, button };
}
it("a late Play response cannot prepare or open a project after Stop", async () => {
  let resolvePlay!: (value: unknown) => void;
  const services = vi.fn(async (input: { action: string }) =>
    input.action === "play"
      ? new Promise((resolve) => {
          resolvePlay = resolve;
        })
      : { ...idle, phase: input.action === "stop" ? "stopped" : "idle" },
  );
  const view = await render(services);
  await act(async () => view.button("Play").click());
  await act(async () => view.button("Stop").click());
  await act(async () => resolvePlay(idle));
  expect(view.prepare).not.toHaveBeenCalled();
  expect(view.host.querySelector("[data-preview-url]")).toBeNull();
  expect(services).toHaveBeenCalledWith({ taskId: "task", action: "stop" });
});
it("first Play prepares the selected task through the auxiliary native operation", async () => {
  const services = vi.fn(async () => idle);
  const view = await render(services);
  await act(async () => view.button("Play").click());
  expect(view.prepare).toHaveBeenCalledExactlyOnceWith("task");
  expect(services).toHaveBeenCalledWith({ taskId: "task", action: "play" });
});
