import { drawAtmosphere } from "../globe-atmosphere";
import { BORDER_LINES, LAND_POINTS, buildArc, rotatePoint, sphere, type Vec3 } from "../network-globe";

// Illustrative peers only. Keep the geometry independent of live network activity.
const peers = {
  madrid: sphere(-3.7, 40.4),
  stockholm: sphere(18, 59.3),
  istanbul: sphere(29, 41),
  lagos: sphere(3.4, 6.5),
  nairobi: sphere(36.8, -1.3),
  capeTown: sphere(18.4, -33.9),
  mumbai: sphere(72.9, 19.1),
  singapore: sphere(103.8, 1.3),
  tokyo: sphere(139.7, 35.7),
  sydney: sphere(151.2, -33.9),
  vancouver: sphere(-123.1, 49.3),
  sanFrancisco: sphere(-122.4, 37.8),
  newYork: sphere(-74, 40.7),
  mexicoCity: sphere(-99.1, 19.4),
  saoPaulo: sphere(-46.6, -23.5),
  santiago: sphere(-70.7, -33.4),
};
const markers = Object.values(peers);
const steps = 64;
function route(from: keyof typeof peers, to: keyof typeof peers, lift = .105) {
  return buildArc(peers[from], peers[to], steps + 1, lift);
}
const routes = [
  route("newYork", "madrid"), route("stockholm", "newYork", .13),
  route("madrid", "stockholm", .055), route("stockholm", "istanbul", .07),
  route("istanbul", "mumbai"), route("madrid", "lagos", .08),
  route("lagos", "saoPaulo"), route("saoPaulo", "madrid", .13),
  route("lagos", "nairobi", .065), route("nairobi", "capeTown"),
  route("capeTown", "saoPaulo"), route("mumbai", "nairobi"),
  route("mumbai", "singapore"), route("singapore", "tokyo"),
  route("tokyo", "sydney", .13), route("sydney", "singapore"),
  route("vancouver", "tokyo", .13), route("sydney", "sanFrancisco"),
  route("sanFrancisco", "newYork"), route("newYork", "mexicoCity"),
  route("mexicoCity", "sanFrancisco", .06), route("vancouver", "newYork"),
  route("mexicoCity", "santiago"), route("santiago", "saoPaulo", .06),
];

function light(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, opacity: number) {
  ctx.fillStyle = "#ffcb61";
  ctx.globalAlpha = .12 * opacity;
  ctx.beginPath();
  ctx.arc(x, y, size * 3.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = .38 * opacity;
  ctx.beginPath();
  ctx.arc(x, y, size * 1.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#fff5c8";
  ctx.globalAlpha = opacity;
  ctx.beginPath();
  ctx.arc(x, y, size, 0, Math.PI * 2);
  ctx.fill();
}

export function drawGlobe(
  ctx: CanvasRenderingContext2D, w: number, h: number, time: number, longitude: number, latitude: number,
): void {
  const radius = .436 * Math.min(w, h);
  if (radius <= 0) return;
  const yaw = longitude - Math.PI / 15 + time * .055;
  const tilt = latitude + .15 * Math.PI;
  const sinYaw = Math.sin(yaw), cosYaw = Math.cos(yaw);
  const sinTilt = Math.sin(tilt), cosTilt = Math.cos(tilt);
  const scratch: Vec3 = [0, 0, 0];
  const project = (source: ArrayLike<number>, offset: number) =>
    rotatePoint(source, offset, sinYaw, cosYaw, sinTilt, cosTilt, scratch);

  ctx.save();
  ctx.clearRect(0, 0, w, h);
  ctx.translate(w / 2, h / 2);
  drawAtmosphere(ctx, 0, 0, radius, project, "#10271f", "#a0dec0");

  const dot = Math.min(3, Math.max(1.25, radius / 135));
  ctx.fillStyle = "#d8f4d6";
  for (let i = 0; i < LAND_POINTS.length; i += 3) {
    const p = project(LAND_POINTS, i);
    ctx.globalAlpha = p[2] < 0 ? .055 : .16 + .65 * p[2];
    ctx.fillRect(radius * p[0] - dot / 2, -radius * p[1] - dot / 2, dot, dot);
  }

  ctx.globalAlpha = .26;
  ctx.strokeStyle = "#d8f4d6";
  ctx.lineWidth = .65;
  ctx.beginPath();
  for (const line of BORDER_LINES) {
    let pen = false;
    for (let i = 0; i < line.length; i += 3) {
      const p = project(line, i);
      if (p[2] > .02) {
        if (pen) ctx.lineTo(radius * p[0], -radius * p[1]);
        else ctx.moveTo(radius * p[0], -radius * p[1]);
      }
      pen = p[2] > .02;
    }
  }
  ctx.stroke();

  const scale = Math.min(1.25, Math.max(.75, radius / 280));
  ctx.strokeStyle = "#ffce74";
  ctx.lineWidth = scale;
  for (let index = 0; index < routes.length; index++) {
    const path = routes[index]!;
    const head = ((time / (3.8 + index % 5 * .45) + index * .618) % 1) * steps;
    let pen = false;
    let lastX = 0, lastY = 0;
    let headX = 0, headY = 0, visible = false;
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const p = project(path, i * 3);
      // Raised arcs can extend past the limb even when behind the equator of the view.
      if (p[2] < 0 && p[0] * p[0] + p[1] * p[1] < 1) {
        pen = false;
        continue;
      }
      const x = radius * p[0], y = -radius * p[1];
      if (pen) {
        ctx.lineTo(x, y);
        if (head >= i - 1 && head < i) {
          headX = x + (lastX - x) * (i - head);
          headY = y + (lastY - y) * (i - head);
          visible = true;
        }
      } else ctx.moveTo(x, y);
      lastX = x;
      lastY = y;
      pen = true;
    }
    ctx.globalAlpha = .68;
    ctx.stroke();
    if (visible) light(ctx, headX, headY, 1.65 * scale, 1);
  }

  for (const marker of markers) {
    const p = project(marker, 0);
    if (p[2] > 0) light(ctx, radius * p[0], -radius * p[1], 2.65 * scale, Math.min(1, p[2] * 6));
  }
  ctx.restore();
}
