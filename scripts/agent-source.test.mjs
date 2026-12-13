import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { agentSource } from "./agent-source.mjs";

const pkg = "src/agent/apps/desktop/package.json";
const lock = "src/agent/package-lock.json";
const pin = "config/agent-source.json";
const note = "src/agent/changelog.d/next.md";
const code = "src/agent/app.js";
const json = data => JSON.stringify(data, null, 2) + "\n";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "paired-repos-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function repo(name) {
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
    const version = name === "engine" ? "1.2.3" : "1.0.0";
    write(pkg, json({ version, name: "desktop" }));
    write(lock, json({ packages: { "apps/desktop": { version } } }));
    write("src/agent/CHANGELOG.md", version + "\n");
    write("src/agent/changelog.d/README.md", "notes\n");
    write(code, "original\n");
    return { git, write, commit, cwd, read: file => readFileSync(join(cwd, file), "utf8") };
  }
  const agent = repo("agent");
  const engine = repo("engine");
  agent.write("src/agent/changelog.d/published.md", "already consumed\n");
  const start = agent.commit();
  engine.write(pin, json({ repository: "https://github.com/Mycellios/agent.git", commit: start,
    tree: agent.git("rev-parse", "HEAD:src/agent") }));
  engine.commit();
  return { agent, engine, start, run: next => agentSource(engine.cwd, next, agent.cwd) };
}

test("sync imports code, dependency changes and new notes while preserving release state", t => {
  const { agent, engine, start, run } = fixture(t);
  assert.equal(run().commit, start);
  agent.write(code, "changed\n");
  agent.write("src/agent/icon.png", Buffer.from([0, 1, 255]));
  agent.write(pkg, json({ version: "1.0.0", name: "desktop", dependencies: { test: "2" } }));
  agent.write(lock, json({ packages: { "apps/desktop": { version: "1.0.0" }, "node_modules/test": { version: "2" } } }));
  agent.write(note, "new note\n");
  const target = agent.commit();
  assert.equal(run(target).commit, target);
  assert.equal(run().commit, target);
  assert.equal(engine.read(code), "changed\n");
  assert.equal(engine.read(note), "new note\n");
  assert.equal(engine.read("src/agent/CHANGELOG.md"), "1.2.3\n");
  assert.equal(existsSync(join(engine.cwd, "src/agent/changelog.d/published.md")), false);
  assert.equal(JSON.parse(engine.read(pkg)).version, "1.2.3");
  assert.equal(JSON.parse(engine.read(pkg)).dependencies.test, "2");
  assert.equal(JSON.parse(engine.read(lock)).packages["apps/desktop"].version, "1.2.3");
  assert.equal(engine.git("diff", "--name-only"), "");
  engine.commit();
  engine.git("rm", "-q", note);
  engine.commit();
  agent.git("rm", "-q", code);
  run(agent.commit());
  assert.equal(existsSync(join(engine.cwd, note)), false);
  assert.equal(existsSync(join(engine.cwd, code)), false);
  assert.equal(run().commit, agent.git("rev-parse", "HEAD"));
});

test("unstaged, staged or untracked edits are never overwritten by a sync", t => {
  const { agent, engine, run } = fixture(t);
  agent.write(code, "incoming\n");
  const target = agent.commit();
  engine.write("src/agent/untracked.txt", "keep");
  assert.throws(() => run(target), /Save local/);
  engine.git("add", "src/agent/untracked.txt");
  assert.throws(() => run(target), /Save local/);
  assert.throws(() => run(), /untracked.txt/);
  engine.write(code, "local work\n");
  assert.throws(() => run(target), /Save local/);
  assert.equal(engine.read(code), "local work\n");
});

test("code, lockfile content and executable bits cannot hide behind a release", t => {
  const { engine, run } = fixture(t);
  engine.write(code, "drift");
  engine.commit();
  assert.throws(() => run(), /app.js/);
  engine.write(code, "original\n");
  engine.write(lock, json({ packages: { "apps/desktop": { version: "1.2.3" }, surprise: {} } }));
  engine.commit();
  assert.throws(() => run(), /package-lock.json/);
  engine.write(lock, json({ packages: { "apps/desktop": { version: "1.2.4" } } }));
  engine.commit();
  assert.throws(() => run(), /versions must agree/);
  engine.write(note, "invalid");
  engine.commit();
  engine.git("update-index", "--chmod=+x", note);
  engine.git("config", "core.filemode", "false");
  assert.throws(() => run(), /Invalid release note mode/);
});

test("refuse a substituted tree, unmerged revision or different repository", t => {
  const { agent, engine, run } = fixture(t);
  const original = JSON.parse(engine.read(pin));
  agent.git("switch", "-qc", "pending");
  agent.write(code, "not ready\n");
  assert.throws(() => run(agent.commit()), /merge-base/);
  engine.write(pin, json({ ...original, tree: "a".repeat(40) }));
  engine.commit();
  assert.throws(() => run(), /Pinned tree/);
  engine.write(pin, json({ ...original, repository: "file:///untrusted" }));
  engine.commit();
  assert.throws(() => run(), /Invalid Agent source pin/);
});

test("a second release cannot silently replace an existing pending note", t => {
  const { agent, engine, run } = fixture(t);
  engine.write(note, "keep this\n");
  engine.commit();
  agent.write(note, "same name\n");
  assert.throws(() => run(agent.commit()), /fresh release note/);
  assert.equal(engine.read(note), "keep this\n");
  assert.equal(engine.git("status", "--porcelain"), "");
});
