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

export function drawGlobe(
  ctx: CanvasRenderingContext2D, w: number, h: number, time: number, longitude: number, latitude: number,
  activity: GlobeActivity,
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
  ctx.strokeStyle = "#ffce74";
  ctx.lineWidth = 1.6 * scale;
  for (const marker of activity.markers) {
    const p = project(marker.vector, 0);
    if (p[2] <= 0) continue;
    const x = radius * p[0], y = -radius * p[1];
    const opacity = Math.min(1, p[2] * 6);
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
