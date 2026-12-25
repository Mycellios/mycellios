import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { agentSource, preparedAgentFiles, publicFiles } from "./agent-source.mjs";
import { productChanges, withMigrationHistory } from "./product-changes.mjs";
import { isHostedOnlyChange } from "./product-release.mjs";

const pkg = "src/agent/apps/desktop/package.json";
const lock = "src/agent/package-lock.json";
const pin = "config/agent-source.json";
const release = "config/agent-release.json";
const note = "src/agent/changelog.d/next.md";
const log = "src/agent/CHANGELOG.md";
const code = "src/agent/apps/api/src/app.js";
const atlas = "landing/src/rebrand/micos-mycelium-eyeless.png";
const raw = publicFiles.map(name => "src/agent/" + name);
const json = data => JSON.stringify(data, null, 2) + "\n";
const migration = "src/agent/packages/db/prisma/migrations/1_init/migration.sql";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "paired-repos-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function repo(name, version) {
    const cwd = join(root, name);
    mkdirSync(cwd);
    const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const write = (file, data) => {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), data);
    };
    const commit = () => {
      git("add", "-A");
      git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "snapshot", "--no-gpg-sign");
      return git("rev-parse", "HEAD");
    };
    git("init", "-q", "-b", "main");
    git("config", "core.autocrlf", "false");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-qm", "base", "--no-gpg-sign");
    write(pkg, json({ version, name: "desktop" }));
    write(lock, json({ packages: { "apps/desktop": { version } } }));
    write(log, version + "\n");
    write("src/agent/changelog.d/README.md", "notes\n");
    write("src/agent/.gitignore", "node_modules\n");
    write("src/agent/packages/core/assets/micos-mycelium-eyeless.png", Buffer.from([0, 1, 255]));
    write("src/agent/LICENSE", "license\n");
    write("src/agent/NOTICE", "attribution\n");
    write(code, "original\n");
    write(migration, "SELECT 1;\n");
    for (const file of raw) write(file, file + "\n");
    return { git, write, commit, cwd, read: file => readFileSync(join(cwd, file), "utf8") };
  }
  const agent = repo("agent", "1.0.0");
  const engine = repo("engine", "1.2.3");
  agent.write("src/agent/changelog.d/published.md", "already consumed\n");
  const start = agent.commit();
  engine.write(pin, json({ repository: "https://github.com/Mycellios/agent.git", commit: start, tree: agent.git("rev-parse", "HEAD:src/agent") }));
  engine.write(atlas, Buffer.from([0, 1, 255]));
  const previous = engine.commit();
  const tree = engine.git("rev-parse", "HEAD:src/agent");
  const removed = engine.git("ls-files", "src/agent").split("\n").filter(file => ![log, ...raw].includes(file));
  engine.git("rm", "-q", "--", ...removed);
  engine.write(".gitignore", readFileSync(new URL("../.gitignore", import.meta.url)));
  engine.write("src/agent/README", "compatibility\n");
  engine.write(release, json({ version: "1.2.3", tree }));
  const base = engine.commit();
  return { agent, engine, start, previous, base, root,
    run: (command, value) => agentSource(engine.cwd, command, value, agent.cwd),
    changed: (from, to, options) => productChanges(engine.cwd, from, to, { origin: agent.cwd, check: true, ...options }) };
}

test("the split preserves the previous full tree and leaves Engine Git clean", t => {
  const { engine, previous, base, start, run, changed } = fixture(t);
  assert.equal(run().commit, start);
  assert.deepEqual(preparedAgentFiles(engine.cwd), []);
  assert.deepEqual(changed(previous, base), [".gitignore", release, "src/agent/README"]);
  run("--prepare");
  const files = preparedAgentFiles(engine.cwd);
  assert.ok(files.includes(code) && files.includes(lock));
  assert.ok(!files.includes("src/agent/changelog.d/published.md"));
  assert.equal(engine.read(code), "original\n");
  assert.equal(engine.read(log), "1.2.3\n");
  assert.equal(JSON.parse(engine.read(pkg)).version, "1.2.3");
  assert.equal(JSON.parse(engine.read(lock)).packages["apps/desktop"].version, "1.2.3");
  engine.write("src/agent/node_modules/generated", "local");
  assert.equal(engine.git("status", "--porcelain"), "");
  assert.equal(engine.git("ls-files", "--", code, lock, pkg), "");
  run("--verify");
  assert.throws(() => run("--prepare"), /clean Engine checkout/);
});

test("a pinned executor fix with its test, notes and guide is a server-only delivery", t => {
  const { agent, engine, run, base, changed } = fixture(t);
  const adapters = "src/agent/packages/adapters/src/";
  agent.write(adapters + "executor.ts", "fix\n");
  agent.write(adapters + "executor-lazy-computer.test.ts", "test\n");
  agent.write("src/agent/AGENTS.md", "guide\n");
  agent.write(note, "new note\n");
  run("--sync", agent.commit());
  const next = engine.commit();
  const delta = changed(base, next, { includeMetadata: false });
  assert.deepEqual(delta, ["src/agent/AGENTS.md", note, adapters + "executor-lazy-computer.test.ts", adapters + "executor.ts"]);
  assert.equal(isHostedOnlyChange(delta), true);
  agent.write(lock, json({ packages: { "apps/desktop": { version: "1.0.0" }, "node_modules/test": { version: "2" } } }));
  run("--sync", agent.commit());
  assert.equal(isHostedOnlyChange(changed(base, engine.commit(), { includeMetadata: false })), false);
});

test("sync stages only the pin, receipt, changed endpoints and new fragments", t => {
  const { agent, engine, start, run, base, changed } = fixture(t);
  agent.write(code, "changed\n");
  agent.write(pkg, json({ version: "1.0.0", name: "desktop", dependencies: { test: "2" } }));
  agent.write(lock, json({ packages: { "apps/desktop": { version: "1.0.0" }, "node_modules/test": { version: "2" } } }));
  agent.write(note, "new note\n");
  agent.write(raw[0], "changed endpoint\n");
  agent.write("src/agent/packages/core/assets/micos-mycelium-eyeless.png", Buffer.from([1, 2, 255]));
  const target = agent.commit();
  assert.equal(run("--sync", target).commit, target);
  assert.deepEqual(engine.git("diff", "--cached", "--name-only").split("\n"), [pin, release, atlas, raw[0], note].sort());
  assert.ok(!existsSync(join(engine.cwd, code)));
  const next = engine.commit();
  assert.throws(() => run("--sync", start), /merge-base/);
  const delta = changed(base, next);
  for (const path of [code, pkg, lock, raw[0], note]) assert.ok(delta.includes(path), path);
  assert.equal(isHostedOnlyChange(delta), false);
  engine.git("rm", "-q", note);
  engine.commit();
  agent.git("rm", "-q", code);
  run("--sync", agent.commit());
  engine.commit();
  run("--prepare");
  assert.ok(!existsSync(join(engine.cwd, note)) && !existsSync(join(engine.cwd, code)));
  assert.equal(JSON.parse(engine.read(pkg)).dependencies.test, "2");
  assert.equal(JSON.parse(engine.read(lock)).packages["apps/desktop"].version, "1.2.3");
});

test("API-only changes remain eligible and migration history reads Agent commits", t => {
  const { agent, engine, start, run, base, changed } = fixture(t);
  agent.write(code, "api only\n");
  agent.write(note, "new note\n");
  const target = agent.commit();
  run("--sync", target);
  const head = engine.commit();
  const delta = changed(base, head, { includeMetadata: false });
  assert.deepEqual(delta, [code, note]);
  assert.equal(isHostedOnlyChange(delta), true);
  run("--prepare");
  withMigrationHistory(engine.cwd, base, env => {
    const git = (...args) => execFileSync("git", args, { env, cwd: join(engine.cwd, "src/agent"), encoding: "utf8" }).trim();
    assert.equal(env.CI_BASE_SHA, start);
    assert.equal(git("rev-parse", "HEAD"), target);
    assert.equal(git("rev-parse", "--show-toplevel"), engine.cwd);
    assert.equal(git("show", start + ":" + migration), "SELECT 1;");
    assert.equal(git("-C", engine.cwd, "diff", "--name-only", start, "--", migration), "");
  }, { origin: agent.cwd });
  assert.equal(engine.git("rev-parse", "HEAD"), head);
});

test("migration history has all SQL locally before the database check starts", t => {
  const { agent, engine, base, run } = fixture(t);
  run("--prepare");
  agent.git("config", "uploadpack.allowFilter", "true");
  const url = pathToFileURL(agent.cwd).href;
  const rewrite = "url." + url + ".insteadOf";
  // Exercise the production clone options against a local server that supports partial clones.
  const saved = process.env;
  try {
    process.env = { ...saved, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: rewrite,
      GIT_CONFIG_VALUE_0: "https://github.com/Mycellios/agent.git" };
    withMigrationHistory(engine.cwd, base, env => {
      const git = (...args) => execFileSync("git", args, { env, cwd: engine.cwd, encoding: "utf8" }).trim();
      assert.doesNotMatch(git("config", "--local", "--name-only", "--list"), /remote\.origin\.promisor/);
      assert.equal(git("show", env.CI_BASE_SHA + ":" + migration), "SELECT 1;");
    });
  } finally {
    process.env = saved;
  }
});

test("replay follows the original SQL additions through the repository move, then advances in Agent", t => {
  const { agent, engine, previous, base, run } = fixture(t);
  const latest = () => withMigrationHistory(engine.cwd, base, env => execFileSync("git", [
    "log", "-1", "--diff-filter=A", "--format=%H", "--", "src/agent/packages/db/prisma/migrations/*/migration.sql",
  ], { env, cwd: engine.cwd, encoding: "utf8" }).trim(), { origin: agent.cwd, replayLatest: true });
  assert.equal(latest(), previous);
  agent.write(migration, "SELECT 2;\n");
  run("--sync", agent.commit());
  engine.commit();
  assert.throws(latest, /original migration history/);
  agent.write(migration.replace("1_init", "2_new"), "SELECT 3;\n");
  const next = agent.commit();
  run("--sync", next);
  engine.commit();
  assert.equal(latest(), next);
});

test("release preparation checks code, dependency contents, notes and mode before sealing", t => {
  const { engine, run, changed } = fixture(t);
  engine.write(note, "next\n");
  const before = engine.commit();
  run("--prepare");
  assert.throws(() => run("--seal"), /version increase/);
  engine.write(pkg, json({ version: "1.2.4", name: "desktop" }));
  engine.write(log, "1.2.4\n");
  assert.throws(() => run("--seal"), /Unconsumed/);
  rmSync(join(engine.cwd, note));
  engine.write(lock, json({ packages: { "apps/desktop": { version: "1.2.4" }, extra: {} } }));
  assert.throws(() => run("--seal"), /package-lock.json/);
  engine.write(lock, json({ packages: { "apps/desktop": { version: "1.2.4" } } }));
  engine.write(code, "drift\n");
  assert.throws(() => run("--seal"), /app.js/);
  engine.write(code, "original\n");
  if (process.platform !== "win32") {
    chmodSync(join(engine.cwd, code), 0o755);
    assert.throws(() => run("--seal"), /app.js/);
    chmodSync(join(engine.cwd, code), 0o644);
  }
  run("--seal");
  assert.equal(JSON.parse(engine.read(release)).version, "1.2.4");
  const head = engine.commit();
  assert.deepEqual(changed(before, head), [release, log, note, pkg, lock].sort());
  run("--verify");
});

test("two source archives are identical and contain the sealed app and license, never build outputs", t => {
  const { engine, run, root } = fixture(t);
  const files = ["first", "second"].map(f => join(root, f + ".tar.gz"));
  run("--archive", files[0]);
  run("--prepare");
  engine.write("src/agent/node_modules/private", "ignored");
  run("--archive", files[1]);
  assert.deepEqual(readFileSync(files[0]), readFileSync(files[1]));
  const tar = (...args) => execFileSync("tar", args, { encoding: "utf8" });
  const input = execFileSync("gzip", ["-dc", files[0]]);
  assert.equal(execFileSync("git", ["get-tar-commit-id"], { input, encoding: "utf8" }).trim(), engine.git("rev-parse", "HEAD"));
  const names = tar("-tzf", files[0]).split("\n");
  for (const path of [code, log, lock, pkg, "src/agent/LICENSE", "src/agent/NOTICE"]) assert.ok(names.includes("mycellios/" + path));
  assert.ok(!names.includes("mycellios/src/agent/README") && !names.some(name => name.includes("node_modules")));
  assert.equal(tar("-xOzf", files[0], "mycellios/" + pkg), engine.read(pkg));
  engine.write(code, "tampered\n");
  assert.throws(() => run("--archive", files[0]), /app.js/);
});

test("a sync cannot overwrite local edits, staged notes, or ignored files", t => {
  const { agent, engine, run } = fixture(t);
  agent.write(code, "incoming\n");
  const target = agent.commit();
  engine.write(code, "local work\n");
  assert.throws(() => run("--sync", target), /Existing file/);
  assert.throws(() => run("--prepare"), /Existing file/);
  assert.equal(engine.read(code), "local work\n");
  engine.write(note, "local note\n");
  assert.throws(() => run("--sync", target), /Save local/);
  engine.git("add", note);
  assert.throws(() => run("--sync", target), /Save local/);
});

test("reject symlinks, including those in an ignored directory", { skip: process.platform === "win32" }, t => {
  const { agent, engine, root, run } = fixture(t);
  symlinkSync(root, join(engine.cwd, "src/agent/apps"));
  assert.throws(() => run("--prepare"), /Unexpected link/);
  rmSync(join(engine.cwd, "src/agent/apps"));
  symlinkSync("app.js", join(agent.cwd, "src/agent/link.js"));
  assert.throws(() => run("--sync", agent.commit()), /regular files/);
});

test("reject a substituted source, unmerged revision, changed mirror, or unsealed product", t => {
  const { agent, engine, run } = fixture(t);
  const original = JSON.parse(engine.read(pin));
  agent.git("switch", "-qc", "pending");
  agent.write(code, "not ready\n");
  assert.throws(() => run("--sync", agent.commit()), /merge-base/);
  engine.write(pin, json({ ...original, tree: "a".repeat(40) }));
  engine.commit();
  assert.throws(() => run(), /Pinned tree/);
  engine.write(pin, json({ ...original, repository: "file:\/\/untrusted" }));
  engine.commit();
  assert.throws(() => run(), /Invalid Agent source pin/);
  engine.write(pin, json(original));
  engine.write(raw[0], "drift\n");
  engine.commit();
  assert.throws(() => run(), /Public file/);
  engine.write(raw[0], raw[0] + "\n");
  engine.write(release, json({ version: "3.0.0", tree: "f".repeat(40) }));
  engine.commit();
  assert.throws(() => run(), /release tree mismatch/);
});

test("a second submission cannot replace an existing pending note", t => {
  const { agent, engine, run } = fixture(t);
  engine.write(note, "keep this\n");
  engine.commit();
  agent.write(note, "same name\n");
  assert.throws(() => run("--sync", agent.commit()), /fresh release note/);
  assert.equal(engine.read(note), "keep this\n");
  assert.equal(engine.git("status", "--porcelain"), "");
});
