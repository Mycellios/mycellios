import assert from "node:assert/strict";
import { test } from "node:test";
import { mountTurnstile } from "../src/contracts/browser-turnstile.mts";

async function mount(t) {
  const timers = new Map();
  const tokens = [];
  let failures = 0;
  let options;
  let nextTimer = 0;
  const remove = t.mock.fn();
  const initialWindow = globalThis.window;
  globalThis.window = {
    turnstile: {
      render(_element, settings) {
        options = settings;
        return "widget-1";
      },
      remove,
    },
    setTimeout(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
  };
  t.after(() => {
    if (initialWindow === undefined) delete globalThis.window;
    else globalThis.window = initialWindow;
  });
  const unmount = mountTurnstile({}, "site-key", (token) => tokens.push(token), () => { failures += 1; });
  await Promise.resolve();
  return { timers, tokens, options, remove, unmount, failures: () => failures };
}

test("offers retry for a silent widget and accepts a late successful challenge", async (t) => {
  const mounted = await mount(t);
  const [timer] = mounted.timers.values();
  assert.equal(timer.delay, 20_000);
  timer.callback();
  assert.equal(mounted.failures(), 1);
  assert.equal(mounted.timers.size, 0);
  assert.equal(mounted.options["error-callback"](), true);
  assert.equal(mounted.failures(), 1);

  mounted.options.callback("verified-token");
  assert.deepEqual(mounted.tokens, ["", "verified-token"]);
  mounted.options["expired-callback"]();
  assert.equal(mounted.failures(), 2);
  assert.deepEqual(mounted.tokens, ["", "verified-token", ""]);
});

test("surfaces widget timeout and unsupported browsers while guarding disposal", async (t) => {
  const mounted = await mount(t);
  mounted.options["timeout-callback"]();
  mounted.options["unsupported-callback"]();
  assert.equal(mounted.failures(), 1);
  assert.deepEqual(mounted.tokens, [""]);
  mounted.unmount();
  assert.equal(mounted.remove.mock.callCount(), 1);
  assert.equal(mounted.timers.size, 0);
  mounted.options.callback("stale-token");
  mounted.options["expired-callback"]();
  assert.deepEqual(mounted.tokens, [""]);
  assert.equal(mounted.failures(), 1);
});
