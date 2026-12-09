// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { driveSharedPage, type SharedPage } from "./shared-page-browser.js";
let page: SharedPage;
beforeEach(() => {
  document.body.innerHTML =
    '<h1>Shared preview</h1><button id="save">Save</button><input id="title" aria-label="Title"><input id="password" type="password" value="never-leak">';
  HTMLElement.prototype.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    width: 40,
    height: 20,
    top: 0,
    left: 0,
    right: 40,
    bottom: 20,
    toJSON() {},
  });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  page = {
    validate: vi.fn(async () => {}),
    execute: async (code) => window.eval(code),
    navigate: vi.fn(async () => {}),
    url: () => location.href,
    title: () => "Shared preview",
    loading: () => false,
    version: () => "page-1",
  };
});
it("observes and edits the actual user page without leaking password values", async () => {
  const snapshot = await driveSharedPage(
    page,
    { command: "snapshot" },
    new AbortController().signal,
  );
  expect(snapshot.ok).toBe(true);
  expect(JSON.stringify(snapshot)).not.toContain("never-leak");
  const ref = snapshot.elements!.find((el) => el.name === "Title")!.ref;
  const result = await driveSharedPage(
    page,
    { command: "act", actions: [{ kind: "fill", ref, text: "New title" }] },
    new AbortController().signal,
  );
  expect(result).toMatchObject({ ok: true, completed: 1 });
  expect((document.querySelector("#title") as HTMLInputElement).value).toBe("New title");
});
it("refuses stale refs, replaced nodes and changed conversations without switching browsers", async () => {
  const snap = await driveSharedPage(page, { command: "snapshot" }, new AbortController().signal),
    ref = snap.elements![0]!.ref;
  const execute = vi.spyOn(page, "execute");
  page.version = () => "new-page";
  const result = await driveSharedPage(
    page,
    { command: "act", actions: [{ kind: "click", ref }] },
    new AbortController().signal,
  );
  expect(result).toMatchObject({ ok: false, completed: 0, uncertain: false });
  expect(execute).not.toHaveBeenCalled();
  expect(result.fallback).toBeUndefined();
  page.version = () => "page-1";
  document.querySelector("#save")!.remove();
  expect(
    (
      await driveSharedPage(
        page,
        { command: "act", actions: [{ kind: "click", ref }] },
        new AbortController().signal,
      )
    ).ok,
  ).toBe(false);
  page.validate = async () => {
    throw new Error("other account");
  };
  expect(
    (await driveSharedPage(page, { command: "snapshot" }, new AbortController().signal)).ok,
  ).toBe(false);
});
it("checks focus and password field/origin, and redacts mutation errors", async () => {
  const snap = await driveSharedPage(page, { command: "snapshot" }, new AbortController().signal);
  const password = snap.elements!.find((el) => el.tag === "input" && el.name !== "Title")!.ref;
  expect(
    (
      await driveSharedPage(
        page,
        { command: "act", actions: [{ kind: "fill", ref: password, text: "secret" }] },
        new AbortController().signal,
      )
    ).ok,
  ).toBe(false);
  const title = (
    await driveSharedPage(page, { command: "snapshot" }, new AbortController().signal)
  ).elements!.find((el) => el.name === "Title")!.ref;
  const input = document.querySelector("#title") as HTMLInputElement;
  input.focus = () => document.querySelector<HTMLButtonElement>("#save")!.focus();
  const refused = await driveSharedPage(
    page,
    { command: "act", actions: [{ kind: "fill", ref: title, text: "must-not-type" }] },
    new AbortController().signal,
  );
  expect(refused.ok).toBe(false);
  expect(input.value).toBe("");
  expect(JSON.stringify(refused)).not.toContain("must-not-type");
  const invalid = await driveSharedPage(
    page,
    { command: "navigate", url: "file:///private" },
    new AbortController().signal,
  );
  expect(invalid.uncertain).toBe(false);
});
it("refuses upload batches before a preceding click and stops after navigation/revocation", async () => {
  const snap = await driveSharedPage(page, { command: "snapshot" }, new AbortController().signal),
    ref = snap.elements![0]!.ref;
  const click = vi.spyOn(document.querySelector<HTMLButtonElement>("#save")!, "click");
  const result = await driveSharedPage(
    page,
    {
      command: "act",
      actions: [
        { kind: "click", ref },
        { kind: "upload", ref, paths: ["private.txt"] },
      ],
    },
    new AbortController().signal,
  );
  expect(result).toMatchObject({ ok: false, completed: 0, uncertain: false });
  expect(click).not.toHaveBeenCalled();
  const controller = new AbortController();
  click.mockImplementation(() => controller.abort());
  const stopped = await driveSharedPage(
    page,
    {
      command: "act",
      actions: [
        { kind: "click", ref },
        { kind: "click", ref },
      ],
    },
    controller.signal,
  );
  expect(stopped).toMatchObject({ ok: false, completed: 1, uncertain: true });
  expect(click).toHaveBeenCalledTimes(1);
});
