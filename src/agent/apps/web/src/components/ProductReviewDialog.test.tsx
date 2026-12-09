// @vitest-environment jsdom
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.map((part, index) => part + (values[index] ?? "")).join(""),
  }),
}));
vi.mock("@mycellios/ui-web", async () => {
  const { cloneElement } = await import("react");
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    buttonVariants: () => "",
    Button: ({ children, render, onClick }: { children?: ReactNode; render?: React.ReactElement<ComponentProps<"a">>; onClick?: () => void }) =>
      render ? cloneElement(render, {}, children) : <button type="button" onClick={onClick}>{children}</button>,
    Dialog: Box, DialogContent: Box, DialogHeader: Box, DialogTitle: Box, DialogDescription: Box, DialogFooter: Box,
  };
});

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function show(playPackage: string) {
  vi.stubEnv("VITE_MYCELLIOS_PLAY_PACKAGE", playPackage);
  vi.stubEnv("VITE_MYCELLIOS_APP_STORE_ID", "");
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Android");
  const { ProductReviewDialog } = await import("./ProductReviewDialog");
  const onClose = vi.fn();
  await act(async () => root.render(<ProductReviewDialog onClose={onClose} />));
  return onClose;
}

it("offers a private email draft and a public share link before a store listing is configured", async () => {
  const onClose = await show("");
  expect(host.querySelector('a[href^="https://play.google.com"]')).toBeNull();
  const email = host.querySelector<HTMLAnchorElement>('a[href^="mailto:"]')!;
  expect(email.href).toContain("hello@mycellios.com");
  await act(async () => host.querySelector<HTMLInputElement>('input[value="2"]')!.click());
  expect(decodeURIComponent(email.href)).toContain("My rating: 2/5.");
  const share = host.querySelector<HTMLAnchorElement>('a[href^="https://twitter.com"]')!;
  expect(new URL(share.href).searchParams.get("url")).toBe("https://mycellios.com/");
  expect(share.href).not.toContain("rating");
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Not now")!.click());
  expect(onClose).toHaveBeenCalledOnce();
});

it("offers a configured Play Store link before choosing a score and after a low score", async () => {
  await show("com.mycellios.agent");
  const selector = 'a[href^="https://play.google.com"]';
  expect(host.querySelector<HTMLAnchorElement>(selector)?.href).toBe("https://play.google.com/store/apps/details?id=com.mycellios.agent");
  await act(async () => host.querySelector<HTMLInputElement>('input[value="1"]')!.click());
  expect(host.querySelector(selector)).not.toBeNull();
});


it("uses only the configured platform listing and rejects URLs passed as listing IDs", async () => {
  const { productReviewStoreUrl } = await import("@mycellios/contracts");
  const stores = { playPackage: "com.mycellios.agent", appStoreId: "12345" };
  expect(productReviewStoreUrl("ios", stores)).toBe("https://apps.apple.com/app/id12345?action=write-review");
  expect(productReviewStoreUrl("web", stores)).toBeNull();
  expect(productReviewStoreUrl("android", { playPackage: "https://example.com" })).toBeNull();
});
