import * as THREE from "three";
import { LAND_GRID_B64 } from "../network-land";

import { hops, routeAt } from "./engine-route";

const rad = Math.PI / 180;
const { lerp, smootherstep } = THREE.MathUtils;

function surface(lon: number, lat: number, radius = 1) {
  return new THREE.Vector3().setFromSphericalCoords(radius, (90 - lat) * rad, lon * rad);
}

const cities = [
  [-74, 40.7], [72.88, 19.08], [-122.4, 37.8], [-99, 19.4], [-46.6, -23.6],
  [-58.4, -34.6], [-77, -12], [-.12, 51.5], [-3.7, 40.4], [13.4, 52.5],
  [18.4, -33.9], [3.4, 6.5], [36.8, -1.3], [31.2, 30], [55.3, 25.2],
  [103.8, 1.3], [139.7, 35.7], [151.2, -33.9], [116.4, 39.9], [28.9, 41],
  [-21.9, 64.1], [-17.4, 14.7], [-79.4, 43.7], [100.5, 13.7], [24.9, 60.2],
] as const;
const links = [
  [2, 0], [0, 9], [9, 15], [15, 2],
  [0, 7], [0, 4], [3, 0], [6, 3], [5, 6], [4, 5], [4, 21], [4, 10],
  [7, 8], [7, 14], [8, 21], [9, 19], [11, 8], [10, 12], [12, 1], [14, 1],
  [13, 12], [11, 13], [19, 1], [1, 15], [15, 17], [16, 15], [18, 16],
  [20, 9], [22, 20], [2, 22], [23, 18], [1, 23], [24, 18], [24, 7], [21, 11],
] as const;

export function createJourney(canvas: HTMLCanvasElement, overlay: SVGSVGElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  const scene = new THREE.Scene();

  const camera = new THREE.PerspectiveCamera(32, 1, .01, 100);
  const earth = new THREE.Group();
  scene.add(earth);
  earth.add(new THREE.Mesh(new THREE.SphereGeometry(1, 160, 96),
    new THREE.MeshBasicMaterial({ color: 0x0c1411, toneMapped: false })));

  function lines(points: THREE.Vector3[], opacity: number) {
    return new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points),
      new THREE.LineBasicMaterial({ color: 0xb5a68a, transparent: true, opacity,
        depthWrite: false, toneMapped: false }));
  }
  const grid: THREE.Vector3[] = [];
  for (let i = -180; i < 180; i += 2) {
    for (let lat = -75; lat <= 75; lat += 15) {
      grid.push(surface(i, lat, 1.001), surface(i + 2, lat, 1.001));
    }
    if (i >= -90 && i < 90) {
      for (let lon = -180; lon < 180; lon += 15) {
        grid.push(surface(lon, i, 1.001), surface(lon, i + 2, 1.001));
      }
    }
  }
  earth.add(lines(grid, .13));
  const rim: THREE.Vector3[] = [];
  for (let i = 0; i < 360; i++) rim.push(surface(90, i), surface(90, i + 1));
  const limb = lines(rim, .55);
  scene.add(limb);

  // Sample at constant distance along parallels, including near the poles.
  const bits = atob(LAND_GRID_B64);
  const land: THREE.Vector3[] = [];
  for (let row = 0; row < 180; row++) {
    const lat = 89.5 - row;
    const count = Math.round(360 * Math.cos(lat * rad));
    for (let i = 0; i < count; i++) {
      const x = (i + .5) * 360 / count;
      const bit = row * 360 + Math.floor(x);
      if (bits.charCodeAt(bit >> 3) & (128 >> (bit & 7))) land.push(surface(x - 180, lat, 1.002));
    }
  }

  // Sizes are in drawing-buffer pixels. Flat concentric discs keep the beacons
  // legible at overview scale without a postprocessing pass.
  const focal = { value: 1 };
  const pixel = { value: 1 };
  function dots(points: THREE.Vector3[], size: string, paint: string) {
    const cloud = new THREE.Points(new THREE.BufferGeometry().setFromPoints(points),
      new THREE.ShaderMaterial({
        uniforms: { focal, pixel }, transparent: true, depthWrite: false,
        vertexShader: `
          uniform float focal, pixel;
          void main(){
            vec4 p = modelViewMatrix * vec4(position, 1.);
            float scale = focal / max(.01, -p.z);
            gl_Position = projectionMatrix * p;
            gl_PointSize = ${size};
          }`,
        fragmentShader: `
          void main(){
            float r = length(gl_PointCoord - .5) * 2.;
            if (r > 1.) discard;
            ${paint}
          }`,
      }));
    earth.add(cloud);
    return cloud;
  }
  const continents = dots(land, "clamp(.008 * scale, 1.15 * pixel, 3.5 * pixel)",
    "gl_FragColor = vec4(.85, .83, .78, .58);");
  continents.renderOrder = 1;
  const hubs = cities.map(([lon, lat]) => surface(lon, lat, 1.006));
  dots(hubs, "4. * pixel", "gl_FragColor = vec4(.71, .65, .54, .6);").renderOrder = 4;

  const paths: THREE.Vector3[] = [];
  const steps = 100;
  const routes = links.map(([a, b], i) => {
    const start = hubs[a]!, end = hubs[b]!;
    const axis = new THREE.Vector3().crossVectors(start, end).normalize();
    const angle = start.angleTo(end);
    const samples = Array.from({ length: steps + 1 }, (_, j) => {
      const t = j / steps;
      return start.clone().applyAxisAngle(axis, t * angle)
        .setLength(1.006 + (i < 4 ? .25 : .08 * angle) * Math.sin(Math.PI * t));
    });
    for (let j = 0; j < steps; j++) paths.push(samples[j]!, samples[j + 1]!);
    return samples;
  });
  earth.add(lines(paths, .11));
  const buffer = new THREE.Vector2();
  const projected = new THREE.Vector3();
  const track = overlay.querySelector(".flight-track")!;
  const progress = overlay.querySelector(".flight-progress")!;
  const marker = overlay.querySelector("circle")!;
  const labels = overlay.querySelectorAll<SVGGElement>(".flight-pin");
  // Frame both endpoints during each flight. Turn toward the next pair
  // while the receiving device is computing, always east across the Pacific.
  const views = routes.slice(0, 4).map((samples, i) => {
    const center = samples[steps / 2]!.clone().normalize();
    const lon = Math.atan2(center.x, center.z);
    return { lon: i === 3 && lon < 0 ? lon + 2 * Math.PI : lon, lat: Math.asin(center.y) };
  });
  views.push({ lon: views[0]!.lon + 2 * Math.PI, lat: views[0]!.lat });

  function draw(seconds: number) {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) return;
    if (canvas.width !== Math.floor(width * renderer.getPixelRatio()) ||
        canvas.height !== Math.floor(height * renderer.getPixelRatio())) renderer.setSize(width, height, false);
    const aspect = width / height;
    const { index, fraction } = routeAt(seconds);
    const leg = Math.max(0, index);
    const end = hops[leg]! + 3;
    const next = hops[leg + 1] ?? 34;
    // Keep the selected leg in full view when seeking to arrival + 2.
    const turn = smootherstep(seconds, Math.max(end + 2, next - 2.4), next);
    const from = views[leg]!, to = views[leg + 1]!;
    earth.rotation.set(lerp(from.lat, to.lat, turn) - .13, -lerp(from.lon, to.lon, turn), 0, "ZXY");
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    const lens = camera.projectionMatrix.elements[5]!;
    const distance = Math.hypot(1, lens / ((width < 240 ? .81 : .74) * Math.min(1, aspect)));

    camera.position.z = distance;
    focal.value = renderer.getDrawingBufferSize(buffer).y * lens / 2;
    pixel.value = renderer.getPixelRatio();
    // The apparent horizon lies on the tangent plane at z = 1 / distance.
    limb.position.z = 1 / distance;
    limb.scale.setScalar(Math.sqrt(1 - limb.position.z ** 2) * 1.001);

    renderer.render(scene, camera);

    // Project the same great-circle samples as the globe into CSS pixels,
    // so the active route stays legible at every pixel density.
    const route = routes[leg]!;
    const path: string[] = [];
    const head = fraction * steps;
    const opacity = String(1 - smootherstep(turn, .1, .4));
    track.setAttribute("opacity", opacity);
    progress.setAttribute("opacity", opacity);
    labels[0]!.style.opacity = opacity;
    marker.setAttribute("opacity", fraction > 0 && fraction < 1 ? "1" : "0");
    for (let j = 0; j <= steps; j++) {
      if (turn >= .4 && j !== steps) continue;
      projected.copy(route[j]!).applyMatrix4(earth.matrixWorld).project(camera);
      const x = (1 + projected.x) * width / 2;
      const y = (1 - projected.y) * height / 2;
      path.push(x.toFixed(1) + "," + y.toFixed(1));
      if (j === 0 || j === steps) {
        labels[j === 0 ? 0 : 1]!.setAttribute("transform", "translate(" + x + " " + y + ")");
      }
      if (j === Math.round(head)) {
        marker.setAttribute("cx", String(x));
        marker.setAttribute("cy", String(y));
      }
    }
    if (turn >= .4) return;
    track.setAttribute("d", "M" + path.join(" L"));
    progress.setAttribute("d", "M" + path.slice(0, Math.round(head) + 1).join(" L"));
  }

  return {
    draw,
    destroy() {
      renderer.dispose();
      scene.traverse(object => {
        if (object instanceof THREE.Mesh || object instanceof THREE.LineSegments || object instanceof THREE.Points) {
          object.geometry.dispose();
          object.material.dispose();
        }
      });
    },
  };
}
