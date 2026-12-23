import { sphere, type Vec3 } from "./network-globe";

// Build a sparse geographic grid once, using the same projection as the coastlines.
const grid: Vec3[][] = [];
for (let lat = -60; lat <= 60; lat += 30) {
  grid.push(Array.from({ length: 121 }, (_, i) => sphere(i * 3, lat)));
}
for (let lon = 0; lon < 360; lon += 30) {
  grid.push(Array.from({ length: 61 }, (_, i) => sphere(lon, i * 3 - 90)));
}

export function drawAtmosphere(ctx: CanvasRenderingContext2D, x: number, y: number, r: number,
  project: (point: Vec3, offset: number) => Vec3, ocean = "#0d2223", gridInk = "#74edcc") {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = ocean;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, 2 * Math.PI);
  ctx.fill();
  ctx.strokeStyle = gridInk;
  for (const [width, alpha] of [[14, .025], [6, .05], [1, .46]] as const) {
    ctx.lineWidth = width;
    ctx.globalAlpha = alpha;
    ctx.stroke();
  }
  ctx.globalAlpha = .28;
  ctx.beginPath();
  for (let i = 0; i < 180; i++) {
    const angle = i * Math.PI / 90;
    const dx = Math.cos(angle), dy = Math.sin(angle);
    const end = r + (i % 15 === 0 ? 14 : i % 5 === 0 ? 9 : 6);
    ctx.moveTo(dx * (r + 4), dy * (r + 4));
    ctx.lineTo(dx * end, dy * end);
  }
  ctx.stroke();
  ctx.globalAlpha = .13;
  ctx.lineWidth = .75;
  ctx.beginPath();
  for (const line of grid) {
    let pen = false;
    for (const point of line) {
      const [px, py, z] = project(point, 0);
      if (z >= 0) {
        if (pen) ctx.lineTo(px * r, -py * r);
        else ctx.moveTo(px * r, -py * r);
      }
      pen = z >= 0;
    }
  }
  ctx.stroke();
  ctx.restore();
}
