// Signs the headless server package for automatic updates (specs/headless-server-auto-update/spec.md).
//
//   node scripts/sign-server-release.mjs --tarball <file> --revision <sha> --out <dir>
//
// Reads the private key (PEM) from SERVER_RELEASE_SIGNING_KEY, refuses to run without it, and refuses
// a key that does not match the public key pinned in config/server-update-key.pub. Writes
// server-release.json and its detached Ed25519 signature next to each other in <dir>. The
// updater on each host verifies those exact bytes against the same public key.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const PINNED_KEY_FILE = "config/server-update-key.pub";

export function sameKey(privatePem, publicPem) {
  const derived = createPublicKey(createPrivateKey(privatePem)).export({ type: "spki", format: "der" });
  return derived.equals(createPublicKey(publicPem).export({ type: "spki", format: "der" }));
}

export function buildReleaseDocument({ tarballName, tarballBytes, revision, packaged }) {
  const match = /^mycellios-server-(\d+\.\d+\.\d+)-linux-x64\.tar\.gz$/.exec(tarballName);
  if (!match) throw new Error("Unexpected tarball name");
  if (packaged?.version !== match[1]) throw new Error("Package version differs from the tarball name");
  if (!/^[a-f0-9]{40}$/.test(revision) || packaged.revision !== revision) {
    throw new Error("Package revision differs from the release revision");
  }
  return {
    schema: "mycellios-server-release/1",
    version: match[1],
    revision,
    tarball: { name: tarballName, sha256: createHash("sha256").update(tarballBytes).digest("hex"), bytes: tarballBytes.length },
  };
}

export function signDocument(documentBytes, privatePem, publicPem) {
  if (!sameKey(privatePem, publicPem)) throw new Error("Signing key does not match the pinned public key");
  const signature = sign(null, documentBytes, createPrivateKey(privatePem));
  if (!verify(null, documentBytes, createPublicKey(publicPem), signature)) throw new Error("Signature self-check failed");
  return signature.toString("base64");
}

function flag(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

export async function main(args, env = process.env, { publicKeyFile = PINNED_KEY_FILE } = {}) {
  const tarball = flag(args, "--tarball");
  const revision = flag(args, "--revision");
  const out = flag(args, "--out");
  if (!tarball || !revision || !out) throw new Error("Usage: --tarball <file> --revision <sha> --out <dir>");
  const privatePem = env.SERVER_RELEASE_SIGNING_KEY;
  if (!privatePem) throw new Error("SERVER_RELEASE_SIGNING_KEY is required; stable server releases fail closed without it");
  const publicPem = await readFile(publicKeyFile, "utf8");
  const read = spawnSync("tar", ["-xzOf", tarball, "./lib/server-version.json"], { encoding: "utf8" });
  if (read.status !== 0) throw new Error("The package has no lib/server-version.json");
  const document = buildReleaseDocument({
    tarballName: path.basename(tarball),
    tarballBytes: await readFile(tarball),
    revision,
    packaged: JSON.parse(read.stdout),
  });
  const bytes = Buffer.from(`${JSON.stringify(document)}\n`);
  const signature = signDocument(bytes, privatePem, publicPem);
  await mkdir(out, { recursive: true });
  await writeFile(path.join(out, "server-release.json"), bytes);
  await writeFile(path.join(out, "server-release.json.sig"), `${signature}\n`);
  console.log(JSON.stringify({ version: document.version, sha256: document.tarball.sha256, bytes: document.tarball.bytes }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
