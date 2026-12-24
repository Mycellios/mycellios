import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { CURATED_RELEASES } from "../src/contracts/marketing-changelog.ts";
import { candidates, refill } from "./refill-release-prints.mjs";

const root = resolve(import.meta.dirname, "..");
const manifest = "landing/src/rebrand/release-prints.json";
const directory = "landing/public/assets/landing/prints";
const prints = JSON.parse(await readFile(resolve(root, manifest)));

async function fixture(t, left) {
  const base = await mkdtemp(resolve(tmpdir(), "release-prints-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const ids = prints.slice(0, CURATED_RELEASES.length + 1 + left);
  await mkdir(resolve(base, directory), { recursive: true });
  await mkdir(resolve(base, "src/agent"), { recursive: true });
  await mkdir(resolve(base, "landing/src/rebrand"), { recursive: true });
  await writeFile(resolve(base, "src/agent/CHANGELOG.md"), "## [Unreleased]\n## [1.0.0] - 2026-01-01\n");
  const path = resolve(base, manifest);
  await writeFile(path, JSON.stringify(ids));
  for (const id of ids) await cp(resolve(root, directory, id + ".webp"), resolve(base, directory, id + ".webp"));
  return { base, ids, path };
}

test("above the threshold there is no network or mutation", async t => {
  const { base } = await fixture(t, 11);
  assert.deepEqual(await refill({ base, get: assert.fail }), { left: 11, added: 0 });
  const pool = candidates(prints);
  assert.equal(pool.length, new Set(pool).size);
  assert.ok(pool.every(id => !prints.includes(id)));
});

test("at ten left, append 100 distinct covers once and preserve all previous positions", async t => {
  const { base, ids, path } = await fixture(t, 10);
  const pool = prints.slice(ids.length);
  const get = id => readFile(resolve(root, directory, id + ".webp"));
  const result = await refill({
    base, select: () => [ids[0], "00001", "00002", "00003", ...pool],
    get: id => {
      assert.ok(!ids.includes(id));
      if (id === "00001") return null;
      if (id === "00002") return Buffer.from("invalid");
      return get(id === "00003" ? pool[0] : id);
    },
  });
  assert.deepEqual(result, { left: 110, added: 100 });
  const next = JSON.parse(await readFile(path));
  assert.deepEqual(next.slice(0, ids.length), ids);
  assert.equal(new Set(next).size, ids.length + 100);
  assert.ok(!next.includes(pool[0]));
  assert.equal((await readdir(resolve(base, directory))).length, next.length);
  assert.deepEqual(await refill({ base, get: assert.fail }), { left: 110, added: 0 });
});

test("source errors and incomplete batches leave both the files and the manifest unchanged", async t => {
  const { base, ids, path } = await fixture(t, 9);
  const select = () => prints.slice(ids.length, ids.length + 2);
  const get = id => readFile(resolve(root, directory, id + ".webp"));
  await assert.rejects(refill({ base, select, get }), /Keeping existing reserve/);
  await assert.rejects(refill({ base, select, get: id => {
    if (id === select()[1]) throw Error("HTTP 429");
    return get(id);
  } }), /429/);
  assert.deepEqual(JSON.parse(await readFile(path)), ids);
  assert.equal((await readdir(resolve(base, directory))).length, ids.length);
});
