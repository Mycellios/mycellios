import assert from "node:assert/strict";
import { generateKeyPairSync, createPublicKey, verify } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildReleaseDocument, main, sameKey, signDocument } from "./sign-server-release.mjs";

const pem = (key, type) => key.export({ type, format: "pem" });
const pair = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { priv: pem(privateKey, "pkcs8"), pub: pem(publicKey, "spki") };
};
const REV = "d".repeat(40);

test("the pinned public key in the repository is a valid Ed25519 key", async () => {
  const key = createPublicKey(await readFile("config/server-update-key.pub", "utf8"));
  assert.equal(key.asymmetricKeyType, "ed25519");
});

test("key matching and signing", () => {
  const a = pair();
  const b = pair();
  assert.equal(sameKey(a.priv, a.pub), true);
  assert.equal(sameKey(a.priv, b.pub), false);
  const bytes = Buffer.from("document");
  const signature = signDocument(bytes, a.priv, a.pub);
  assert.equal(verify(null, bytes, createPublicKey(a.pub), Buffer.from(signature, "base64")), true);
  assert.throws(() => signDocument(bytes, a.priv, b.pub), /does not match/);
});

test("release document binds name, version, revision and digest", () => {
  const doc = buildReleaseDocument({
    tarballName: "mycellios-server-0.104.6-linux-x64.tar.gz",
    tarballBytes: Buffer.from("abc"),
    revision: REV,
    packaged: { version: "0.104.6", revision: REV },
  });
  assert.equal(doc.tarball.bytes, 3);
  assert.equal(doc.tarball.sha256, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  const bad = (over) =>
    buildReleaseDocument({ tarballName: "mycellios-server-0.104.6-linux-x64.tar.gz", tarballBytes: Buffer.from("x"), revision: REV, packaged: { version: "0.104.6", revision: REV }, ...over });
  assert.throws(() => bad({ tarballName: "evil.tar.gz" }), /Unexpected tarball name/);
  assert.throws(() => bad({ packaged: { version: "0.104.7", revision: REV } }), /version differs/);
  assert.throws(() => bad({ packaged: { version: "0.104.6", revision: "e".repeat(40) } }), /revision differs/);
  assert.throws(() => bad({ revision: "short" }), /revision differs/);
});

test("main fails closed without the key and writes a verifiable pair with it", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "sign-server-"));
  await mkdir(path.join(dir, "lib"));
  await writeFile(path.join(dir, "lib", "server-version.json"), JSON.stringify({ version: "0.104.6", revision: REV }));
  const tarball = path.join(dir, "mycellios-server-0.104.6-linux-x64.tar.gz");
  assert.equal(spawnSync("tar", ["-czf", tarball, "-C", dir, "./lib"]).status, 0);
  await assert.rejects(() => main(["--tarball", tarball, "--revision", REV, "--out", path.join(dir, "out")], {}), /SERVER_RELEASE_SIGNING_KEY is required/);

  // The signing key must be the one pinned in the repository: a stranger's key is refused.
  const stranger = pair();
  await assert.rejects(
    () => main(["--tarball", tarball, "--revision", REV, "--out", path.join(dir, "out")], { SERVER_RELEASE_SIGNING_KEY: stranger.priv }),
    /does not match the pinned public key/,
  );
});

test("main writes a document and detached signature that verify against the public key", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "sign-server-ok-"));
  await mkdir(path.join(dir, "lib"));
  await writeFile(path.join(dir, "lib", "server-version.json"), JSON.stringify({ version: "0.104.6", revision: REV }));
  const tarball = path.join(dir, "mycellios-server-0.104.6-linux-x64.tar.gz");
  assert.equal(spawnSync("tar", ["-czf", tarball, "-C", dir, "./lib"]).status, 0);
  const keys = pair();
  const publicKeyFile = path.join(dir, "pub.pem");
  await writeFile(publicKeyFile, keys.pub);
  const out = path.join(dir, "out");
  await main(["--tarball", tarball, "--revision", REV, "--out", out], { SERVER_RELEASE_SIGNING_KEY: keys.priv }, { publicKeyFile });
  const bytes = await readFile(path.join(out, "server-release.json"));
  const signature = Buffer.from((await readFile(path.join(out, "server-release.json.sig"), "utf8")).trim(), "base64");
  assert.equal(verify(null, bytes, createPublicKey(keys.pub), signature), true);
  assert.equal(JSON.parse(bytes).version, "0.104.6");
  assert.equal(verify(null, Buffer.concat([bytes, Buffer.from(" ")]), createPublicKey(keys.pub), signature), false);
});

test("the installer pins the same public key as the repository", async () => {
  const body = (await readFile("config/server-update-key.pub", "utf8")).trim();
  const installer = await readFile("deploy/linux/install-server.sh", "utf8");
  assert.ok(installer.includes(body), "install-server.sh must embed config/server-update-key.pub");
});
