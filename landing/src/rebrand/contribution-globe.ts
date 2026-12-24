import type { NetworkSnapshot } from "../NetworkPage";
import { drawAtmosphere } from "../globe-atmosphere";
import { placeByCountry } from "../network-country";
import { BORDER_LINES, LAND_POINTS, placeWorker, rotatePoint, sphere, type Vec3 } from "../network-globe";

interface GlobeMarker {
  vector: Vec3;
  busy: boolean;
  muse: boolean;
}

export interface GlobeActivity {
  markers: GlobeMarker[];
}

export function globeActivity(snapshot: NetworkSnapshot | null, muse: number | null): GlobeActivity {
  const markers: GlobeMarker[] = [];
  if (snapshot) {
    const busy = new Set<string>();
    for (const job of snapshot.jobs) {
      if (job.workerId && ["leasing", "running", "streaming"].includes(job.status)) {
        busy.add(job.workerId);
      }
    }
    for (const worker of snapshot.workers) {
      if (!worker.connected) continue;
      const point = placeWorker(worker.region) ?? placeByCountry(worker.country, worker.id);
      if (point) {
        markers.push({ vector: sphere(point.lon, point.lat), busy: busy.has(worker.id), muse: false });
      }
    }
  }
  if (muse !== null) {
    // Approximate country location. Zero means available and idle.
    markers.push({ vector: sphere(104.2, 35.9), busy: muse > 0, muse: true });
  }
  return { markers };
}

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

interface GlobePin {
  x: number;
  y: number;
  depth: number;
  marker: GlobeMarker;
}

// Like Stats, these arcs connect locations schematically, never measured routes.
function drawLinks(
  ctx: CanvasRenderingContext2D, pins: GlobePin[], radius: number, w: number, h: number,
  time: number, animate: boolean, scale: number,
) {
  const visible = pins.filter(pin => pin.depth > .02);
  const anchor = visible.find(pin => pin.marker.muse) ?? visible[0];
  if (!anchor) return;
  const linked = [anchor];
  ctx.save();
  for (const pin of visible) {
    if (linked.some(other => Math.hypot(pin.x - other.x, pin.y - other.y) < 10 * scale)) continue;
    const i = linked.length - 1;
    const length = Math.hypot(pin.x - anchor.x, pin.y - anchor.y);
    const lift = Math.min(radius * .68, 22 + length * (.2 + .09 * i));
    const edge = w / 2 - 5;
    const cx = Math.max(-edge, Math.min(edge, (pin.x + anchor.x) / 2 + (i % 2 ? -12 : 12)));
    // A quadratic can rise above both endpoints. Bound its peak including the light halo.
    const top = -h / 2 + 5;
    const minY = top - Math.sqrt(Math.max(0, (pin.y - top) * (anchor.y - top)));
    const cy = Math.max(minY, (pin.y + anchor.y) / 2 - lift);
    ctx.beginPath();
    ctx.moveTo(pin.x, pin.y);
    ctx.quadraticCurveTo(cx, cy, anchor.x, anchor.y);
    ctx.strokeStyle = i === 0 ? "#c8ff85" : "#73eacf";
    ctx.globalAlpha = i === 0 ? .9 : .55;
    ctx.lineWidth = 1.25;
    ctx.stroke();
    if (animate && length > 45) {
      const t = (time / (5.3 + .6 * i) + i * .37) % 1;
      const u = 1 - t;
      const x = u * u * pin.x + 2 * u * t * cx + t * t * anchor.x;
      const y = u * u * pin.y + 2 * u * t * cy + t * t * anchor.y;
      ctx.fillStyle = "#e5ffb0";
      ctx.globalAlpha = .22;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, 2 * Math.PI);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillRect(x - 1.75, y - 1.75, 3.5, 3.5);
    }
    linked.push(pin);
    if (linked.length === 6) break;
  }
  ctx.restore();
}

export function drawGlobe(
  ctx: CanvasRenderingContext2D, w: number, h: number, time: number, longitude: number, latitude: number,
  activity: GlobeActivity, animate = true,
): void {
  const radius = .436 * Math.min(w, h);
  if (radius <= 0) return;
  const yaw = longitude - Math.PI * 50 / 180 + time * .055;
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
  const pins: GlobePin[] = [];
  for (const marker of activity.markers) {
    const p = project(marker.vector, 0);
    if (p[2] <= 0) continue;
    const x = radius * p[0], y = -radius * p[1];
    pins.push({ marker, x, y, depth: p[2] });
  }
  drawLinks(ctx, pins, radius, w, h, time, animate, scale);
  ctx.strokeStyle = "#ffce74";
  ctx.lineWidth = 1.6 * scale;
  for (const { marker, x, y, depth } of pins) {
    const opacity = Math.min(1, depth * 6);
    if (marker.busy) {
      const pulse = (time / 1.8) % 1;
      ctx.globalAlpha = opacity * (1 - pulse);
      ctx.beginPath();
      ctx.arc(x, y, (8 + pulse * 14) * scale, 0, Math.PI * 2);
      ctx.stroke();
    }
    light(ctx, x, y, (marker.busy ? 4 : 2.65) * scale, opacity);
    if (marker.muse) {
      ctx.font = `600 ${Math.max(11, 13 * scale)}px sans-serif`;
      ctx.textAlign = x > 0 ? "right" : "left";
      ctx.textBaseline = "middle";
      const labelX = x + (x > 0 ? -12 : 12) * scale;
      ctx.save();
      ctx.strokeStyle = "#10271f";
      ctx.lineWidth = 3;
      ctx.strokeText("Muse", labelX, y);
      ctx.fillText("Muse", labelX, y);
      ctx.restore();
    }
  }
  ctx.restore();
}
