import { appendFile, mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { CURATED_RELEASES } from "../src/contracts/marketing-changelog.ts";
import { releaseVersions } from "./agent-changelog-recent.mjs";

const batch = 100;
const root = resolve(import.meta.dirname, "..");
const manifest = "landing/src/rebrand/release-prints.json";
const directory = "landing/public/assets/landing/prints";

export function remaining(ids, markdown) {
  return ids.length - releaseVersions(markdown).length - CURATED_RELEASES.length;
}

// Use scenic Photochrom ranges only. Exclude non-landscape plates rejected
// from the first selection. Existing assignments are never reshuffled.
export function candidates(ids) {
  const used = new Set([...ids, "05734", "05878", "07047", "07072", "07104", "07222", "07335", "07440", "07738", "08057", "05849", "07935", "07961", "07963", "07973"]);
  const pool = [];
  for (const [first, last] of [[5700, 5877], [6900, 7467], [7604, 7929], [8000, 8184]]) {
    for (let n = first; n <= last; n++) {
      const id = String(n).padStart(5, "0");
      if (!used.has(id)) pool.push(id);
    }
  }
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
}

async function download(id) {
  const url = `https://tile.loc.gov/storage-services/service/pnp/ppmsc/${id.slice(0, 3)}00/${id}r.jpg`;
  await delay(1000);
  const response = await fetch(url, { signal: AbortSignal.timeout(12000), redirect: "error" });
  if (response.status === 404) return null;
  if (!response.ok) throw Error(`Photochrom source returned HTTP ${response.status}`);
  if (!response.headers.get("content-type")?.startsWith("image/jpeg")) return null;
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > 2_000_000) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Compare the direction of luminance changes, independent of ink palette.
function fingerprint(ctx, image) {
  ctx.drawImage(image, 0, 0, 9, 8);
  const pixels = ctx.getImageData(0, 0, 9, 8).data;
  const light = i => pixels[i] + 2 * pixels[i + 1] + pixels[i + 2];
  let bits = 0n;
  for (let i = 0; i < 72; i++) {
    if (i % 9 !== 8) bits = (bits << 1n) | BigInt(light(i * 4) > light(i * 4 + 4));
  }
  return bits;
}

function similar(a, b) {
  let different = a ^ b;
  for (let i = 0; i < 6 && different; i++) different &= different - 1n;
  return different === 0n;
}

export async function refill({ base = root, get = download, select = candidates, check = false } = {}) {
  const path = resolve(base, manifest);
  const ids = JSON.parse(await readFile(path, "utf8"));
  if (new Set(ids).size !== ids.length || ids.some(id => !/^0\d{4}$/.test(id))) throw Error("Invalid print manifest");
  const left = remaining(ids, await readFile(resolve(base, "src/agent/CHANGELOG.md"), "utf8"));
  if (check || left > 10) return { left, added: 0 };

  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const { print } = await import("./release-prints.mjs");
  const ctx = createCanvas(9, 8).getContext("2d");
  const output = resolve(base, directory);
  const seen = new Set(ids);
  const signatures = [];
  for (const id of ids) {
    signatures.push(fingerprint(ctx, await loadImage(resolve(output, id + ".webp"))));
  }
  const accepted = new Map();
  for (const id of select(ids).slice(0, 300)) {
    if (!/^0\d{4}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const bytes = await get(id);
    if (!bytes) continue;
    const image = await loadImage(bytes).catch(() => null);
    if (!image || image.width < 500 || image.width > 1024 || image.height < 286 || image.height >= image.width) continue;
    const original = fingerprint(ctx, image);
    if (signatures.some(other => similar(other, original))) continue;
    const webp = print(image, ids.length + accepted.size);
    const signature = fingerprint(ctx, await loadImage(webp));
    if (signatures.some(other => similar(other, signature))) continue;
    accepted.set(id, webp);
    signatures.push(original, signature);
    if (accepted.size === batch) break;
  }
  if (accepted.size !== batch) throw Error(`Only ${accepted.size} eligible prints. Keeping existing reserve.`);
  await mkdir(output, { recursive: true });
  for (const [id, webp] of accepted) await writeFile(resolve(output, id + ".webp"), webp);
  await writeFile(path + ".tmp", JSON.stringify([...ids, ...accepted.keys()], null, 2) + "\n");
  await rename(path + ".tmp", path);
  return { left: left + batch, added: batch };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = process.argv.includes("--check");
  const { left, added } = await refill({ check });
  console.log(`Release prints: ${left} available, ${added} added`);
  if (check && process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `needed=${left <= 10}\n`);
  }
}
