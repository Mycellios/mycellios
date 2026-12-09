// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (s: TemplateStringsArray) => s[0] }),
}));
import { ConciseMessage, conciseMessagePreview } from "./concise-message";
it("keeps short replies and streaming output intact, and discloses full long replies", async () => {
  expect(conciseMessagePreview("Ready.")).toBeNull();
  const text =
    "The task is ready for review. " +
    "Technical evidence and internal checkpoint details. ".repeat(40);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ConciseMessage text={text} live={false}>
        <p>{text}</p>
      </ConciseMessage>,
    ),
  );
  const detail = host.querySelector("details")!;
  expect(detail.open).toBe(false);
  expect(detail.querySelector("summary")!.textContent!.length).toBeLessThan(380);
  expect(detail.querySelector("p")!.textContent).toBe(text);
  detail.open = true;
  expect(detail.open).toBe(true);
  await act(async () =>
    root.render(
      <ConciseMessage text={text} live>
        <p>{text}</p>
      </ConciseMessage>,
    ),
  );
  expect(host.querySelector("details")).toBeNull();
  await act(async () => root.unmount());
  host.remove();
});
