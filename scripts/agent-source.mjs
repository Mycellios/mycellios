import { execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { platformVersions } from "./installer-version.mjs";

const repository = "https://github.com/Mycellios/agent.git";
const lock = "config/agent-source.json";
const release = "config/agent-release.json";
const app = "src/agent";
const atlas = "landing/src/rebrand/micos-mycelium-eyeless.png";
const desktop = "apps/desktop/package.json";
const packages = "package-lock.json";
const sha = /^[a-f0-9]{40}$/;
const fragment = /^changelog\.d\/(?!README\.md$)[A-Za-z0-9._-]+\.md$/;
const json = value => JSON.stringify(value, null, 2) + "\n";
const split = data => data.toString().split("\0").filter(Boolean);

// These exact raw GitHub URLs are part of the installed clients' public interface.
// Only these files are mirrored. They must match upstream, including executable bits.
export const publicFiles = [
  "infra/compose/.env.images.example",
  "infra/compose/docker-compose.images.yml",
  "infra/compose/docker-compose.light.yml",
  "infra/compose/install-images.sh",
  "infra/compose/restrict-computer-egress.sh",
  "packages/adapters/src/native-engines.blocklist.json",
];
const mirrors = new Map(publicFiles.map(name => [app + "/" + name, name]));
mirrors.set(atlas, "packages/core/assets/micos-mycelium-eyeless.png");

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

// The public CLI never accepts a URL, local path, branch or token from the pin.
// The disposable repository and index never write Agent objects into Engine.
export function withAgent(root, origin = repository, run, { fullHistory = false } = {}) {
  const local = gitAt(root);
  const scratch = mkdtempSync(join(tmpdir(), "agent-source-"));
  const env = { ...process.env };
  for (const key of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_PREFIX", "GH_TOKEN", "GITHUB_TOKEN"]) delete env[key];
  try {
    gitAt(root, env)(["clone", "--quiet", "--bare", "--single-branch", "--branch", "main", "--no-tags",
      ...(origin === repository && !fullHistory ? ["--filter=blob:none"] : []), origin, scratch]);
    // The read-only alternate supplies Engine's changelog and historical source objects.
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES = local(["rev-parse", "--path-format=absolute", "--git-path", "objects"]).toString().trim();
    const git = gitAt(scratch, env);
    git(["config", "core.autocrlf", "false"]);
    return run({ git, local, root, scratch, env });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function entries(git, tree, paths = []) {
  return new Map(split(git(["ls-tree", "-rz", tree, "--", ...paths])).map(row => {
    const tab = row.indexOf("\t");
    const file = row.slice(tab + 1);
    const match = /^(100644|100755) blob ([0-9a-f]{40})$/.exec(row.slice(0, tab));
    if (!match) throw Error("Agent inputs must be regular files: " + file);
    return [file, { mode: match[1], hash: match[2] }];
  }));
}

function notes(git, tree) {
  const result = entries(git, tree, ["CHANGELOG.md", "changelog.d"]);
  result.delete("changelog.d/README.md");
  for (const [name, entry] of result) {
    if (entry.mode !== "100644" || (name !== "CHANGELOG.md" && !fragment.test(name)))
      throw Error("Invalid release note: " + name);
  }
  if (!result.has("CHANGELOG.md")) throw Error("Missing Agent changelog");
  return result;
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

// Only version fields and notes are owned by the release bot. The sealed tree
// excludes pending fragments, which are separate inputs to the next release.
function assemble(git, source, version, changelog) {
  platformVersions(version);
  const { pkg, deps } = manifests(git, source);
  pkg.version = deps.packages["apps/desktop"].version = version;
  const updates = [];
  for (const file of notes(git, source).keys()) {
    if (fragment.test(file)) updates.push("0 " + "0".repeat(40) + "\t" + file);
  }
  for (const [file, body] of [[desktop, json(pkg)], [packages, json(deps)], ["CHANGELOG.md", changelog]]) {
    const hash = git(["hash-object", "-w", "--stdin"], body).toString().trim();
    updates.push("100644 " + hash + "\t" + file);
  }
  git(["read-tree", source]);
  git(["update-index", "-z", "--index-info"], updates.join("\0") + "\0");
  return git(["write-tree"]).toString().trim();
}

export function delivery({ git, local }, ref) {
  const engine = local(["rev-parse", ref + ":" + app]).toString().trim();
  const tracked = entries(git, engine);
  for (const file of tracked.keys()) {
    if (!["CHANGELOG.md", "README", ...publicFiles].includes(file) && !fragment.test(file))
      throw Error("Develop application files in Mycellios/agent: " + file);
  }
  const pending = notes(git, engine);
  const pin = JSON.parse(local(["show", ref + ":" + lock]));
  if (pin.repository !== repository || !sha.test(pin.tree)) throw Error("Invalid Agent source pin");
  const source = sourceTree(git, pin.commit);
  if (pin.tree !== source) throw Error("Pinned tree does not match Agent main history");
  for (const [target, name] of mirrors) {
    const entry = git(["ls-tree", source, "--", name]).toString().split("\t")[0];
    if (!entry || entry !== local(["ls-tree", ref, "--", target]).toString().split("\t")[0])
      throw Error("Public file differs from the Agent pin: " + target);
  }
  const { version, tree } = JSON.parse(local(["show", ref + ":" + release]));
  const changelog = local(["show", ref + ":" + app + "/CHANGELOG.md"]);
  if (assemble(git, source, version, changelog) !== tree) throw Error("Agent release tree mismatch");
  const files = entries(git, tree);
  if (files.has("README")) throw Error("README is reserved for the compatibility directory");
  return { pin, version, tree, pending, tracked, files, changelog };
}

function assertClean(local, paths) {
  if (local(["status", "--porcelain", "--untracked-files=all", "--", ...paths]).length)
    throw Error("Save local Agent changes before verifying or syncing");
}

function workspaceFiles(root) {
  const files = [];
  function walk(path) {
    for (const entry of readdirSync(join(root, path), { withFileTypes: true })) {
      const name = path ? path + "/" + entry.name : entry.name;
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile()) files.push(name);
      else throw Error("Unexpected link or special file: " + name);
    }
  }
  if (!lstatSync(root).isDirectory()) throw Error("Expected an ordinary Agent directory");
  walk("");
  return files;
}

function requireSparse(root, tracked) {
  if (!lstatSync(join(root, "src")).isDirectory()) throw Error("Expected an ordinary source directory");
  for (const file of workspaceFiles(join(root, app))) {
    if (!tracked.has(file)) throw Error("Use a clean Engine checkout. Existing file: " + file);
  }
}

function verifyWorkspace({ git, root }, { tree, pending }) {
  const work = ["--work-tree=" + join(root, app)];
  const modified = split(git([...work, "diff", "--name-only", "-z", tree, "--"]));
  const added = split(git([...work, "ls-files", "--others", "--exclude-standard", "-z"]))
    .filter(file => file !== "README" && !pending.has(file));
  if (modified.length || added.length) throw Error("Agent workspace differs from the pin: " + [...modified, ...added].join(", "));
}

function inventoryPath(git) {
  return git(["rev-parse", "--path-format=absolute", "--git-path", "mycellios-agent-files.json"]).toString().trim();
}

export function preparedAgentFiles(root = process.cwd()) {
  if (!existsSync(join(root, app, packages))) return [];
  const inventory = inventoryPath(gitAt(root));
  if (!existsSync(inventory)) throw Error("Run agent-source.mjs --prepare in a clean Engine checkout");
  const { tree, files } = JSON.parse(readFileSync(inventory));
  if (tree !== JSON.parse(readFileSync(join(root, release))).tree || !files.includes(packages))
    throw Error("Prepared Agent inventory belongs to another release");
  return files.map(file => app + "/" + file);
}

function prepare(context, current) {
  const { root, git } = context;
  requireSparse(root, current.tracked);
  const paths = [...current.files.keys()].filter(name => !current.tracked.has(name));
  // Never overwrite a tracked endpoint, local change or previously generated file.
  git(["--work-tree=" + join(root, app), "checkout-index", "-z", "--stdin"], paths.join("\0") + "\0");
  verifyWorkspace(context, current);
  // Keep discovery independent of generated files and dependency installations.
  writeFileSync(inventoryPath(context.local), json({ tree: current.tree, files: [...current.files.keys()] }));
}

function sync(context, current, next) {
  const { root, git, local } = context;
  requireSparse(root, current.tracked);
  const tree = sourceTree(git, next);
  git(["merge-base", "--is-ancestor", current.pin.commit, next]);
  const original = notes(git, current.pin.tree);
  const writes = new Map();
  for (const [name, { hash }] of notes(git, tree)) {
    if (!fragment.test(name) || original.get(name)?.hash === hash) continue;
    if (original.has(name) || current.pending.has(name)) throw Error("Use a fresh release note filename: " + name);
    writes.set(app + "/" + name, git(["cat-file", "blob", hash]));
  }
  const inputs = entries(git, tree);
  for (const [target, name] of mirrors) {
    const entry = inputs.get(name);
    if (!entry || entry.mode !== local(["ls-tree", "HEAD", "--", target]).toString().slice(0, 6))
      throw Error("Review removal or mode change of public file: " + name);
    const data = git(["cat-file", "blob", entry.hash]);
    if (!data.equals(readFileSync(join(root, target)))) writes.set(target, data);
  }
  const pin = { repository, commit: next, tree };
  writes.set(lock, json(pin));
  writes.set(release, json({ version: current.version, tree: assemble(git, tree, current.version, current.changelog) }));
  for (const [file, data] of writes) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), data);
  }
  // The compatibility endpoints are tracked inside otherwise ignored directories.
  // Only the newly submitted fragments need adding to the index.
  const paths = [...writes.keys()];
  const submitted = paths.filter(file => file.startsWith(app + "/changelog.d/"));
  local(["update-index", "--", ...paths.filter(file => !submitted.includes(file))]);
  if (submitted.length) local(["add", "--", ...submitted]);
  delivery(context, local(["write-tree"]).toString().trim());
  return pin;
}

// The bot runs the existing prepare-release in the disposable app first. Seal
// just its version and consolidated notes, never the downloaded workspace.
function seal(context, current) {
  const { root, git } = context;
  const { version } = JSON.parse(readFileSync(join(root, app, desktop)));
  if (platformVersions(version).androidVersionCode <= platformVersions(current.version).androidVersionCode)
    throw Error("Expected a version increase");
  for (const name of current.pending.keys()) {
    if (fragment.test(name) && existsSync(join(root, app, name))) throw Error("Unconsumed release note: " + name);
  }
  const changelog = readFileSync(join(root, app, "CHANGELOG.md"));
  const tree = assemble(git, current.pin.tree, version, changelog);
  verifyWorkspace(context, { tree, pending: new Map() });
  writeFileSync(join(root, release), json({ version, tree }));
}

function archive({ git, local, scratch }, current, destination) {
  const head = local(["rev-parse", "HEAD"]).toString().trim();
  const date = local(["show", "-s", "--format=%cI", head]).toString().trim();
  // Both publishers run on Linux. Start with the real Engine commit so the
  // global PAX header and git get-tar-commit-id keep identifying the release.
  // Append its sealed app tree once, without the compatibility directory.
  const product = join(scratch, "product.tar");
  const application = join(scratch, "application.tar");
  local(["archive", "--format=tar", "--prefix=mycellios/", "--output=" + product, head, "--", ".", ":(exclude)" + app]);
  git(["archive", "--format=tar", "--prefix=mycellios/" + app + "/", "--mtime=" + date, "--output=" + application, current.tree]);
  execFileSync("tar", ["--concatenate", "--file", product, application]);
  const fd = openSync(resolve(destination), "w");
  try {
    execFileSync("gzip", ["-nc", product], { stdio: ["ignore", fd, "pipe"] });
  } finally {
    closeSync(fd);
  }
}

// Tests can supply a local, isolated origin. The command line always uses the
// official repository, including for pull requests from forks.
export function agentSource(root, command, value, origin = repository) {
  return withAgent(root, origin, context => {
    const current = delivery(context, "HEAD");
    assertClean(context.local, command === "--seal" ? [lock, release, atlas, ...publicFiles.map(name => app + "/" + name)]
      : [lock, release, atlas, app]);
    if (command === "--sync") return sync(context, current, value);
    if (command === "--prepare") prepare(context, current);
    else if (command === "--seal") seal(context, current);
    else {
      if (command === "--verify" || existsSync(join(root, app, packages))) verifyWorkspace(context, current);
      else requireSparse(root, current.tracked);
      if (command === "--archive") archive(context, current, value);
    }
    return current.pin;
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, value, ...extra] = process.argv.slice(2);
  if (extra.length || !(command === "--sync" ? sha.test(value) : command === "--archive" ? Boolean(value)
    : [undefined, "--prepare", "--verify", "--seal"].includes(command) && value === undefined))
    throw Error("Usage: node scripts/agent-source.mjs [--prepare | --verify | --sync <full-main-commit> | --seal | --archive <file>]");
  const result = agentSource(fileURLToPath(new URL("../", import.meta.url)), command, value);
  console.log("Verified Mycellios/agent", result.commit, result.tree);
}
