// Shared by manual regeneration and the release reserve.
// npm's locked optional @napi-rs/canvas package provides the JPEG/WebP codecs.
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const output = resolve(root, "landing/public/assets/landing/prints");
const manifest = resolve(root, "landing/src/rebrand/release-prints.json");
const width = 608, height = 286;
const palettes = [
  "151330 39306d 86438a de596d ff9a60 ffd586 fff4ce",
  "082938 105161 197f80 48ac9c b2d290 ffdb81 fff3cd",
  "241438 51225a 974268 e36357 ffa554 ffe799 fff7dc",
  "121937 223f78 306aa0 6ebac0 e2d597 ffa96e fff4cb",
  "131e35 263d47 476a57 99a952 f7bd55 ffdb88 fff5dd",
  "191332 372476 6353ae 9e88ce fe9b91 ffd09a fff2cd",
  "231531 66334b b74e46 e3874e f5c467 b7d9c8 fff1ce",
].map(line => line.split(" ").map(hex => [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16))));

export function print(image, number) {
  if (image.width < image.height) throw Error("Choose a landscape print");
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const crop = image.width * .94;
  const h = crop * height / width;
  ctx.drawImage(image, image.width * .03, (image.height - h) * .45, crop, h, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height);
  const data = pixels.data;
  const tones = new Uint8Array(width * height);
  const counts = new Uint32Array(256);
  for (let i = 0; i < tones.length; i++) {
    const k = i * 4;
    const tone = Math.round(.28 * data[k] + .58 * data[k + 1] + .14 * data[k + 2]);
    counts[tone]++;
    tones[i] = tone;
  }
  for (let i = 1; i < counts.length; i++) counts[i] += counts[i - 1];
  const ink = palettes[number % palettes.length];
  for (let i = 0; i < tones.length; i++) {
    const x = i % width, y = Math.floor(i / width);
    const t = tones[i];
    const local = ((tones[i - 2] ?? t) + (tones[i + 2] ?? t) +
      (tones[i - width] ?? t) + (tones[i + width] ?? t)) / 4;
    const hatch = Math.sin(x * 1.2 + y * 1.55 + local * .035);
    const light = .54 * counts[t] / tones.length + .46 * t / 255;
    const level = Math.max(0, Math.min(6, light * 6 + (t - local) * .026 + hatch * .22));
    const a = Math.min(5, Math.floor(level));
    const mix = Math.round((level - a) * 4) / 4;
    for (let ch = 0; ch < 3; ch++) {
      const k = i * 4 + ch;
      data[k] = ink[a][ch] * (1 - mix) + ink[a + 1][ch] * mix + (data[k] - t) * .52;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas.toBuffer("image/webp", 84);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ids = JSON.parse(await readFile(manifest, "utf8"));
  if (new Set(ids).size !== ids.length) throw Error("Duplicate print in manifest");
  await mkdir(output, { recursive: true });
  for (const [index, id] of ids.entries()) {
    if (!/^0\d{4}$/.test(id)) throw Error("Invalid photochrom ID");
    const destination = resolve(output, id + ".webp");
    if (!process.argv[2] && existsSync(destination)) continue;
    const url = `https://tile.loc.gov/storage-services/service/pnp/ppmsc/${id.slice(0, 3)}00/${id}r.jpg`;
    const bytes = process.argv[2] ? await readFile(resolve(process.argv[2], id + ".jpg")) : await fetch(url).then(response => {
      if (!response.ok) throw Error(`${url} returned ${response.status}`);
      return response.arrayBuffer().then(data => Buffer.from(data));
    });
    await writeFile(destination, print(await loadImage(bytes), index));
  }
}
