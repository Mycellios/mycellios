// Stages the release folder that a node's speech launcher (deploy/speech-start.ps1)
// starts its workers from (specs/speech-replica/spec.md): the compiled dist tree,
// its production dependencies, package.json, REVISION and the sealed native build
// provenance, which the workers fold into the buildSourceId they report.
//
//   npm run build   (or: npx tsc -p tsconfig.build.json)
//   node scripts/stage-speech-worker-runtime.mjs --output=<new folder> --revision=<HEAD sha>
//
// The revision must be the clean checkout's HEAD, so the provenance and REVISION
// describe the tree that produced dist. The output folder must not exist yet.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { NATIVE_BUILD_PROVENANCE_FILE, buildNativeSourceProvenance } from "./native-build-provenance.mjs";

/** Same production closure as the node app (stage-node-installer.mjs). */
export const SPEECH_WORKER_DEPENDENCIES = Object.freeze(["ws", "zod"]);
/** Worker entries a speech launcher may start, relative to the staged root. */
export const SPEECH_WORKER_ENTRIES = Object.freeze({
  kokoroGpu: "dist/worker/kokoro-gpu-main.js",
  transcription: "dist/worker/transcription-main.js",
  zonosGpu: "dist/worker/zonos-gpu-main.js",
});

export async function stageSpeechWorkerRuntime({ sourceRoot, output, revision, git = gitOutput }) {
  const source = resolve(sourceRoot);
  const target = resolve(output);
  const sha = String(revision ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("speech_worker_revision_must_be_exact_sha");
  if (git(source, ["rev-parse", "HEAD"]).trim() !== sha) throw new Error("speech_worker_revision_is_not_head");
  if (git(source, ["status", "--porcelain", "--untracked-files=no"]).trim()) throw new Error("speech_worker_source_tree_is_dirty");
  if (await lstat(target).catch(() => null)) throw new Error("speech_worker_output_exists");
  const inside = relative(source, target);
  if (!inside || (!inside.startsWith("..") && !isAbsolute(inside))) throw new Error("speech_worker_output_must_be_outside_source");
  for (const entry of Object.values(SPEECH_WORKER_ENTRIES)) {
    if (!(await lstat(join(source, entry)).catch(() => null))?.isFile()) throw new Error(`speech_worker_entry_missing:${entry}`);
  }
  const provenance = buildNativeSourceProvenance(source);
  await mkdir(target, { recursive: true });
  await cp(join(source, "dist"), join(target, "dist"), { recursive: true, errorOnExist: true, force: false });
  for (const dependency of SPEECH_WORKER_DEPENDENCIES) {
    await cp(join(source, "node_modules", dependency), join(target, "node_modules", dependency),
      { recursive: true, errorOnExist: true, force: false });
  }
  // readNativeRuntimeBuildMetadata reads <root>/package.json, REVISION and the provenance.
  await writeFile(join(target, "package.json"), `${JSON.stringify({
    name: "mycellios-speech-workers", version: provenance.version, private: true, type: "module",
  }, null, 2)}\n`, { flag: "wx" });
  await writeFile(join(target, "REVISION"), `${sha}\n`, { flag: "wx" });
  await writeFile(join(target, NATIVE_BUILD_PROVENANCE_FILE), `${JSON.stringify(provenance, null, 2)}\n`, { flag: "wx" });
  const entries = {};
  for (const [name, entry] of Object.entries(SPEECH_WORKER_ENTRIES)) {
    entries[name] = { entry: entry.replaceAll("/", "\\"), entrySha256: createHash("sha256").update(await readFile(join(target, entry))).digest("hex") };
  }
  return { output: target, revision: sha, version: provenance.version, sourceId: provenance.sourceId, entries };
}

function gitOutput(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function argument(name) {
  return process.argv.slice(2).find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const output = argument("output");
  if (!output) throw new Error("speech_worker_output_required");
  const staged = await stageSpeechWorkerRuntime({ sourceRoot: resolve(import.meta.dirname, ".."), output, revision: argument("revision") });
  process.stdout.write(`${JSON.stringify(staged, null, 2)}\n`);
}
