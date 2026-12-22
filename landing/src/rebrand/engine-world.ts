import * as THREE from "three";
import { LAND_GRID_B64 } from "../network-land";

import { routeAt } from "./engine-route";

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

export function createJourney(canvas: HTMLCanvasElement) {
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
      new THREE.LineBasicMaterial({ color: 0xe5c990, transparent: true, opacity,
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
    "gl_FragColor = vec4(.96, .86, .67, .77);");
  continents.renderOrder = 1;
  const hubs = cities.map(([lon, lat]) => surface(lon, lat, 1.006));
  const beacon = `
    if (r < .16) gl_FragColor = vec4(1., .98, .82, 1.);
    else if (r < .29) gl_FragColor = vec4(1., .68, .19, .95);
    else if (r < .52) gl_FragColor = vec4(1., .55, .08, .26);
    else if (r > .72 && r < .78) gl_FragColor = vec4(1., .77, .32, .52);
    else gl_FragColor = vec4(1., .58, .12, .09);
  `;
  dots(hubs, "min(100. * pixel, 18. * pixel + .052 * scale)", beacon).renderOrder = 4;

  // Great-circle paths lifted off the surface. Each packet and its short
  // luminous wake follow the same sampled arc, even when seeking backwards.
  const paths: THREE.Vector3[] = [];
  const steps = 100;
  const routes = links.map(([a, b], i) => {
    const start = hubs[a]!, end = hubs[b]!;
    const axis = new THREE.Vector3().crossVectors(start, end).normalize();
    const angle = start.angleTo(end);
    const samples = Array.from({ length: steps + 1 }, (_, j) => {
      const t = j / steps;
      return start.clone().applyAxisAngle(axis, t * angle)
        .setLength(1.006 + .118 * angle * Math.sin(Math.PI * t));
    });
    for (let j = 0; j < steps; j++) paths.push(samples[j]!, samples[j + 1]!);
    return { samples, phase: (i * .618034) % 1, speed: 4.6 / (.55 + angle) };
  });
  const wires = lines(paths, .34);
  wires.material.color.setHex(0xf2ad43);
  wires.renderOrder = 2;
  earth.add(wires);
  const tails = lines(paths.slice(0, routes.length * 16), 1);
  tails.material.color.setHex(0xffdc87);
  tails.renderOrder = 3;
  tails.frustumCulled = false;
  earth.add(tails);
  const sparks = dots(routes.map(route => route.samples[0]!), "15. * pixel", beacon);
  sparks.renderOrder = 5;
  sparks.frustumCulled = false;
  const point = new THREE.Vector3();
  const buffer = new THREE.Vector2();

  const signal = dots([new THREE.Vector3()], "47. * pixel", beacon);
  signal.frustumCulled = false;
  signal.renderOrder = 7;
  const trace = lines(paths.slice(0, 4 * steps * 2), 1);
  trace.material.color.setHex(0xffde8f);
  trace.renderOrder = 6;
  earth.add(trace);
  // Unwrap the last longitude so the return leg crosses the Pacific.
  const stops = [[-122.4, 37.8], [-74, 40.7], [13.4, 52.5], [103.8, 1.3], [237.6, 37.8]];
  function draw(seconds: number) {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) return;
    if (canvas.width !== Math.floor(width * renderer.getPixelRatio()) ||
        canvas.height !== Math.floor(height * renderer.getPixelRatio())) renderer.setSize(width, height, false);
    const aspect = width / height;
    const { index, fraction } = routeAt(seconds);
    const leg = Math.max(0, index);
    const t = smootherstep(fraction, 0, 1);
    const from = stops[leg]!, to = stops[leg+1]!;
    const lon = lerp(from[0]!, to[0]!, t) + 14;
    const lat = lerp(from[1]!, to[1]!, t) - 12;
    earth.rotation.set(lat * rad, -lon * rad, -.09, "ZXY");
    const step = Math.min(steps - 1, Math.floor(t * steps));
    const route = routes[leg]!.samples;
    signal.position.lerpVectors(route[step]!, route[step+1]!, t * steps - step);
    trace.geometry.setDrawRange(0, 2 * (steps * leg + Math.round(t * steps)));
    const progress = seconds / 30;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    const lens = camera.projectionMatrix.elements[5]!;
    const distance = Math.hypot(1, lens / (.84 * Math.min(1, aspect)));

    camera.position.z = distance;
    focal.value = renderer.getDrawingBufferSize(buffer).y * lens / 2;
    pixel.value = renderer.getPixelRatio();
    // The apparent horizon lies on the tangent plane at z = 1 / distance.
    limb.position.z = 1 / distance;
    limb.scale.setScalar(Math.sqrt(1 - limb.position.z ** 2) * 1.001);

    const trail = tails.geometry.getAttribute("position");
    const heads = sparks.geometry.getAttribute("position");
    routes.forEach(({ samples, phase, speed }, i) => {
      const head = ((phase + progress * speed) % 1) * steps;
      for (let j = 0; j <= 8; j++) {
        const t = Math.max(0, head - j);
        const k = Math.floor(t);
        point.lerpVectors(samples[k]!, samples[k + 1]!, t - k);
        const index = i * 16 + j * 2;
        if (j === 0) heads.setXYZ(i, point.x, point.y, point.z);
        if (j > 0) trail.setXYZ(index - 1, point.x, point.y, point.z);
        if (j < 8) trail.setXYZ(index, point.x, point.y, point.z);
      }
    });
    trail.needsUpdate = heads.needsUpdate = true;
    renderer.render(scene, camera);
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
