// node --import tsx scripts/verify-salad-group-ui.mjs after landing:build.
// Real built panel, operator and coordinator. Only the account, provider and remote devices are fixtures.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import { ContentSecurityPolicyHeader } from "../src/coordinator/content-security-policy.ts";
import { createCoordinator } from "../src/coordinator/server.ts";
import { SupabaseAuthService } from "../src/coordinator/supabase-auth.ts";
import { personalDevice } from "../tests/fixtures/salad-group.ts";
import { createInvitation, cycle, loadGrant, newMemory, readStatus } from "./salad-pair-group.mjs";
import { canonical, digest } from "./salad-pair-transport.mjs";

const root = path.resolve("landing-dist");
const csp = new ContentSecurityPolicyHeader();
csp.addRoot(root);
const origin = "https://panel.example.test";
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2" };

function operator(runtime) {
  const group = { id: randomUUID(), version: 5, name: "gate-test", replicas: 3,
    container: { image: "fixture@sha256:" + digest("test") } };
  function instance(i) {
    return { id: randomUUID(), machine_id: randomUUID(), version: group.version, ready: true, state: "running",
      ssh_port: 22, ssh_ip: "192.0.2." + i, ssh_host_key_fingerprint: "SHA256:" + String(i).repeat(43) + " (ED25519)",
      gpu: "GPU-" + randomUUID() };
  }
  const instances = [instance(1), instance(2), instance(3)];
  const devices = new Map();
  const deps = {
    providerKey: "fixture", packet: async () => "synthetic",
    creds: async (_op, _name, input) => input,
    request: async (url, options) => {
      const { hostname, pathname } = new URL(url);
      if (hostname === "api.salad.com") return Response.json(pathname.endsWith("/instances") ? { instances } : group);
      assert.equal(hostname, "www.mycellios.com");
      assert.ok(pathname.startsWith("/internal/v1/nodes/salad-group/"));
      const response = await runtime.app.inject({ method: "POST", url: pathname, payload: options.body, headers: options.headers });
      return new Response(response.body, { status: response.statusCode });
    },
    ssh: async (row, _key, _cmd, input) => {
      const { id, machine_id, gpu } = instances.find(i => i.id === row.instance);
      if (!input) return { instance: id, machine: machine_id, gpu, group: group.id, membership: "/default/" + group.id };
      const { mode, grant, wrapKey, ...fields } = JSON.parse(input.split("\n").at(-1));
      assert.ok(grant && wrapKey);
      if (mode === "prepare") devices.set(id, generateKeyPairSync("ed25519"));
      const key = devices.get(id);
      const response = { mode, ...fields, publicKey: key.publicKey.export({ format: "der", type: "spki" }).toString("base64url") };
      return { ...response, signature: sign(null, Buffer.from(canonical(response)), key.privateKey).toString("base64url") };
    },
  };
  return { deps, replace: () => { instances[0] = instance(4); } };
}

async function exercise(browser, mobile) {
  const user = { id: randomUUID(), email: "synthetic@example.test" };
  const auth = new SupabaseAuthService(origin, "fixture", async input => Response.json(
    String(input).includes("/auth/v1/user") ? user : [{ role: "viewer" }]));
  const runtime = await createCoordinator({ host: "127.0.0.1", port: 0, databasePath: ":memory:", requestTimeoutMs: 5000,
    apiAccessEnabled: false, networkToken: "fixture-network" }, { logger: false, supabaseAuthService: auth });
  const directory = await mkdtemp(path.join(tmpdir(), "salad-ui-"));
  const name = mobile ? "mobile" : "desktop";
  const viewport = mobile ? { width: 375, height: 812 } : { width: 1440, height: 960 };
  const page = await browser.newPage({ viewport, hasTouch: mobile, locale: mobile ? "es-ES" : "en-US",
    serviceWorkers: "block", reducedMotion: mobile ? "reduce" : "no-preference" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(12_000);
  try {
    const anchor = await personalDevice(runtime.database, user.id);
    const id = digest("test");
    await writeFile(path.join(directory, id + ".receipt"), JSON.stringify({ id, ...anchor, owner: digest(user.id) }), { mode: 0o600 });
    const { deps, replace } = operator(runtime);
    const invite = await createInvitation({ directory, organization: "fixture", project: "test",
      group: "gate-test", anchor: anchor.nodeId }, deps);
    const grant = await loadGrant(directory, invite.grantId, deps);
    const context = { directory, identity: "fixture", memory: newMemory() };
    const writes = [];
    await page.addInitScript(account => {
      localStorage.setItem("mycellios.auth.session", JSON.stringify({ user: account, accessToken: "synthetic-account",
        refreshToken: "synthetic-refresh", expiresAt: Date.now() + 3600_000 }));
    }, user);
    await page.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      const pathName = url.pathname;
      if (pathName === "/public/v1/auth-config") return route.fulfill({ json: { enabled: true, url: origin, anonKey: "test" } });
      if (pathName === "/auth/v1/settings") return route.fulfill({ json: {} });
      if (pathName === "/v1/auth/me") return route.fulfill({ json: { user: { ...user, role: "viewer" } } });
      if (pathName === "/public/v1/snapshot" || pathName.startsWith("/v1/nodes")) {
        const headers = Object.fromEntries(Object.entries(request.headers())
          .filter(([name]) => name === "authorization" || name === "content-type"));
        const response = await runtime.app.inject({ method: request.method(), url: pathName, headers,
          payload: request.postData() ?? undefined });
        if (/\/(approve|revoke)$/.test(pathName)) {
          writes.push(pathName.split("/").at(-1));
          if (mobile) return route.abort(); // Simulate a lost response after the commit.
        }
        return route.fulfill({ status: response.statusCode, contentType: "application/json", body: response.body });
      }
      const target = path.resolve(root, "." + (pathName === "/network" ? "/index.html" : pathName));
      if (!target.startsWith(root + path.sep) || !types[path.extname(target)]) return route.abort();
      try { return await route.fulfill({ contentType: types[path.extname(target)], body: await readFile(target),
        headers: { "content-security-policy": csp.header() } }); } catch { return route.abort(); }
    });

    const group = page.locator(".salad-group-content");
    const action = locator => mobile ? locator.tap() : locator.press("Enter");
    const capture = async phase => {
      if (process.env.SALAD_QA_DIR) await group.locator("xpath=ancestor::details[1]").screenshot({
        path: path.join(process.env.SALAD_QA_DIR, name + "-" + phase + ".png"), animations: "disabled",
      });
      const overflow = await group.evaluate(el => {
        const invalid = [];
        for (const item of [el, ...el.querySelectorAll("button, input, label, dd, p, li")]) {
          const box = item.getBoundingClientRect();
          if (box.left < -1 || box.right > innerWidth + 1 || item.scrollWidth > item.clientWidth + 1)
            invalid.push([item.tagName, item.className, box.left, box.right, item.scrollWidth, item.clientWidth]);
        }
        if (invalid.length) {
          for (let node = el.parentElement; node; node = node.parentElement)
            invalid.push([node.className, node.clientWidth, getComputedStyle(node).gridTemplateColumns]);
        }
        return invalid;
      });
      assert.deepEqual(overflow, [], "group clipped " + name + " " + JSON.stringify(overflow));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, "page overflows " + name);
    };
    await page.goto(invite.reviewUrl.replace("https://www.mycellios.com", origin));
    const confirm = group.locator("input[maxlength='8']");
    await expect(confirm).toBeFocused({ timeout: 12_000 });
    assert.equal(new URL(page.url()).hash, "");
    assert.deepEqual(writes, []);
    await expect(group).toContainText("gate-test");
    await expect(group).toContainText(invite.operatorFingerprint);
    await capture("review");
    const approve = group.locator("button[type='submit']");
    await confirm.fill("xxxx");
    await expect(approve).toBeDisabled();
    await confirm.fill(invite.confirmation);
    await expect(approve).toBeEnabled();
    await action(approve);
    const revoke = group.getByRole("button", { name: mobile ? "Revocar permiso" : "Revoke permission", exact: true });
    await expect(revoke).toBeVisible();
    await expect(group.getByRole("alert")).toHaveCount(0);
    assert.deepEqual(writes, ["approve"]);
    const initial = (await cycle(grant, context, deps)).view;
    assert.equal(initial.members.length, 3);
    replace();
    const next = (await cycle(grant, context, deps)).view;
    assert.equal(next.members.length, 3);
    assert.equal(next.members.filter(n => initial.members.some(m => n.nodeId === m.nodeId)).length, 2);
    await action(group.getByRole("button", { name: mobile ? "Actualizar estado del grupo" : "Refresh group status" }));
    await expect(group.locator("li")).toHaveCount(3);
    for (const member of next.members) await expect(group).toContainText(member.nodeId);
    await capture("members");
    await action(revoke);
    await expect(group.getByRole("button", { name: mobile ? "Cancelar" : "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(revoke).toBeFocused();
    await action(revoke);
    await action(group.getByRole("button", { name: mobile ? "Revocar y retirar los dispositivos del grupo" : "Revoke and retire group devices" }));
    await expect(group.locator("li")).toHaveCount(0);
    await expect(group.getByRole("alert")).toHaveCount(0);
    assert.deepEqual(writes, ["approve", "revoke"]);
    await assert.rejects(readStatus(grant, deps), /salad_denied/);
    assert.deepEqual(errors, []);
    console.log(name + " verified review, deliberate approval, 3 devices, 1 replacement, focus and revocation");
  } catch (error) {
    console.error(name, errors, (await page.locator("body").innerText()).slice(0, 1000));
    if (process.env.SALAD_QA_DIR) await page.screenshot({ path: path.join(process.env.SALAD_QA_DIR, name + "-failure.png") });
    throw error;
  } finally {
    await page.close();
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
}

const browser = await chromium.launch({ headless: true });
try {
  await exercise(browser, false);
  await exercise(browser, true);
} finally { await browser.close(); }
