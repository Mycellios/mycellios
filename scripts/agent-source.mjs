import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = "https://github.com/Mycellios/agent.git";
const lock = "config/agent-source.json";
const app = "src/agent";
const desktop = "apps/desktop/package.json";
const packages = "package-lock.json";
const sha = /^[a-f0-9]{40}$/;
const fragment = /^changelog\.d\/(?!README\.md$)[^/]+\.md$/;

function gitAt(cwd, env = process.env) {
  return (args, input) => execFileSync("git", args, {
    cwd, env, input, maxBuffer: 128 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"],
  });
}

function sourceTree(git, commit) {
  if (typeof commit !== "string" || !sha.test(commit)) throw Error("Expected a full Agent commit SHA");
  git(["merge-base", "--is-ancestor", commit, "refs/heads/main"]);
  const tree = git(["rev-parse", commit + ":" + app]).toString().trim();
  if (git(["cat-file", "-t", tree]).toString().trim() !== "tree") throw Error("Missing Agent source tree");
  return tree;
}

// Only plain release notes may be assembled downstream. README and all
// executable files, including their modes, belong to the upstream application.
function notes(git, tree) {
  const entries = new Map();
  for (const row of git(["ls-tree", "-rz", tree, "--", "CHANGELOG.md", "changelog.d"]).toString().split("\0")) {
    if (!row) continue;
    const tab = row.indexOf("\t");
    const metadata = row.slice(0, tab);
    const name = row.slice(tab + 1);
    if (name !== "CHANGELOG.md" && !fragment.test(name)) continue;
    if (!metadata.startsWith("100644 blob ")) throw Error("Invalid release note mode: " + name);
    entries.set(name, metadata.slice(-40));
  }
  if (!entries.has("CHANGELOG.md")) throw Error("Missing Agent changelog");
  return entries;
}

function manifests(git, tree) {
  const read = path => {
    const entry = git(["ls-tree", tree, "--", path]).toString();
    if (!entry.startsWith("100644 blob ")) throw Error("Invalid manifest: " + path);
    return JSON.parse(git(["show", tree + ":" + path]));
  };
  const pkg = read(desktop);
  const deps = read(packages);
  if (!/^\d+\.\d+\.\d+$/.test(pkg.version) || pkg.version !== deps.packages["apps/desktop"].version)
    throw Error("Desktop and lockfile versions must agree");
  return { pkg, deps };
}

// Construct the exact expected delivery tree in a temporary Git index. The
// release bot changes two version fields and consumes notes after publication.
function deliveryTree(git, source, current, previous) {
  const pending = notes(git, current);
  const incoming = notes(git, source);
  if (previous) {
    const old = notes(git, previous);
    for (const [file, hash] of incoming) {
      if (!fragment.test(file) || old.get(file) === hash) continue;
      if (old.has(file) || pending.has(file)) throw Error("Use a fresh release note filename: " + file);
      pending.set(file, hash);
    }
  }
  const { pkg, deps } = manifests(git, source);
  const { pkg: { version } } = manifests(git, current);
  pkg.version = deps.packages["apps/desktop"].version = version;
  git(["read-tree", source]);
  const update = [];
  for (const file of incoming.keys()) {
    if (!pending.has(file)) update.push("0 " + "0".repeat(40) + "\t" + file);
  }
  for (const [file, hash] of pending) update.push("100644 " + hash + "\t" + file);
  for (const [file, data] of [[desktop, pkg], [packages, deps]]) {
    const hash = git(["hash-object", "-w", "--stdin"], JSON.stringify(data, null, 2) + "\n").toString().trim();
    update.push("100644 " + hash + "\t" + file);
  }
  git(["update-index", "-z", "--index-info"], update.join("\0") + "\0");
  return git(["write-tree"]).toString().trim();
}

// Tests supply an isolated local origin. The CLI always uses the public repository.
export function agentSource(root, next, origin = repository) {
  const local = gitAt(root);
  if (local(["diff", "--name-only", "--", app, lock]).length ||
      local(["ls-files", "--others", "--exclude-standard", "--", app, lock]).length ||
      (next && local(["diff", "--cached", "--name-only", "--", app, lock]).length))
    throw Error("Save local Agent changes before verifying or syncing");
  if (!local(["ls-files", "--stage", "--", lock]).toString().startsWith("100644 "))
    throw Error("Expected a regular Agent source pin");
  const pin = JSON.parse(local(["show", ":" + lock]));
  if (pin.repository !== repository || !sha.test(pin.tree)) throw Error("Invalid Agent source pin");
  const scratch = mkdtempSync(join(tmpdir(), "agent-source-"));
  try {
    const filter = origin === repository ? ["--filter=blob:none"] : [];
    local(["clone", "--quiet", "--bare", "--single-branch", "--branch", "main", "--no-tags", ...filter, origin, scratch]);
    // Git hooks may set an index path pointing into the caller's checkout.
    const env = { ...process.env };
    for (const key of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY"])
      delete env[key];
    const git = gitAt(scratch, {
      ...env,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: local(["rev-parse", "--path-format=absolute", "--git-path", "objects"]).toString().trim(),
    });
    const source = sourceTree(git, pin.commit);
    if (pin.tree !== source) throw Error("Pinned tree does not match Agent main history");
    const current = local(["write-tree", "--prefix=" + app + "/"]).toString().trim();
    const expected = deliveryTree(git, source, current);
    if (current !== expected) {
      const files = git(["diff", "--no-renames", "--name-only", expected, current]).toString().trim();
      throw Error("Agent source differs from the pin. Change Mycellios/agent first:\n" + files);
    }
    if (!next) return pin;
    const tree = sourceTree(git, next);
    git(["merge-base", "--is-ancestor", pin.commit, next]);
    const target = deliveryTree(git, tree, current, source);
    const patch = git(["diff", "--binary", "--full-index", "--no-renames", "--no-ext-diff", "--no-textconv",
      "--src-prefix=a/", "--dst-prefix=b/", current, target]);
    if (patch.length) {
      const apply = ["apply", "--index", "--directory=" + app];
      local([...apply, "--check"], patch);
      local(apply, patch);
    }
    if (local(["write-tree", "--prefix=" + app + "/"]).toString().trim() !== target)
      throw Error("Unexpected Agent tree after applying changes");
    const updated = { repository, commit: next, tree };
    writeFileSync(join(root, lock), JSON.stringify(updated, null, 2) + "\n");
    local(["add", "--", lock]);
    return updated;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, revision, ...extra] = process.argv.slice(2);
  if (command !== undefined && (command !== "--sync" || !sha.test(revision) || extra.length))
    throw Error("Usage: node scripts/agent-source.mjs [--sync <full-main-commit>]");
  const result = agentSource(fileURLToPath(new URL("../", import.meta.url)), revision);
  console.log("Verified Mycellios/agent", result.commit, result.tree);
}
