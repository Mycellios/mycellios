import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

// Three top-floor rooms face each other over a night city. The camera swings
// between them, always the same way round, so the last frame meets the first.
// Everything derives from `progress`: any frame can be drawn in any order.

const NIGHT = 0x0b0a08;
const GOLD = 0xe9ad48;
const IVORY = 0xf6ead2;
const RADIUS = 19;
// Negative, so the next room is always to the right.
const TURN = -(Math.PI * 2) / 3;
const TAU = Math.PI * 2;

// Camera legs: phone to laptop, laptop to desktop, desktop to phone.
const legs = [[.2, .42], [.55, .7], [.79, .9]] as const;

const { lerp, clamp } = THREE.MathUtils;
const ramp = (value: number, from: number, to: number) => THREE.MathUtils.smoothstep(value, from, to);
const glide = (value: number, from: number, to: number) => THREE.MathUtils.smootherstep(value, from, to);
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function randomFrom(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Place = {
  at?: [number, number, number];
  turn?: [number, number, number];
  scale?: [number, number, number];
};

const placer = new THREE.Object3D();
function matrixOf({ at = [0, 0, 0], turn = [0, 0, 0], scale = [1, 1, 1] }: Place) {
  placer.position.set(...at);
  placer.rotation.set(...turn);
  placer.scale.set(...scale);
  placer.updateMatrix();
  return placer.matrix.clone();
}

// Collects static parts and merges them into one mesh per material.
class Kit {
  readonly parts = new Map<THREE.Material, THREE.BufferGeometry[]>();
  private parent = new THREE.Matrix4();

  within(place: Place, build: () => void) {
    const outer = this.parent;
    this.parent = outer.clone().multiply(matrixOf(place));
    build();
    this.parent = outer;
  }
  add(material: THREE.Material, geometry: THREE.BufferGeometry, place: Place = {}) {
    const flat = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    geometry.dispose();
    flat.applyMatrix4(matrixOf(place)).applyMatrix4(this.parent);
    const list = this.parts.get(material);
    if (list) list.push(flat);
    else this.parts.set(material, [flat]);
  }
  box(material: THREE.Material, size: [number, number, number], at: [number, number, number], radius = 0, turn: [number, number, number] = [0, 0, 0]) {
    const geometry = radius
      ? new RoundedBoxGeometry(...size, 3, Math.min(radius, Math.min(...size) / 2 - .001))
      : new THREE.BoxGeometry(...size);
    this.add(material, geometry, { at, turn });
  }
  rod(material: THREE.Material, from: THREE.Vector3, to: THREE.Vector3, radius: number) {
    this.add(material, new THREE.TubeGeometry(new THREE.LineCurve3(from, to), 1, radius, 10));
  }
  flush(group: THREE.Group, shadowless: ReadonlySet<THREE.Material>) {
    for (const [material, list] of this.parts) {
      const mesh = new THREE.Mesh(mergeGeometries(list), material);
      list.forEach(part => part.dispose());
      mesh.castShadow = mesh.receiveShadow = !shadowless.has(material);
      group.add(mesh);
    }
  }
}

function roundedShape(width: number, height: number, radius: number) {
  const x = width / 2;
  const y = height / 2;
  const shape = new THREE.Shape();
  shape.moveTo(-x + radius, -y);
  shape.lineTo(x - radius, -y);
  shape.absarc(x - radius, -y + radius, radius, -Math.PI / 2, 0, false);
  shape.lineTo(x, y - radius);
  shape.absarc(x - radius, y - radius, radius, 0, Math.PI / 2, false);
  shape.lineTo(-x + radius, y);
  shape.absarc(-x + radius, y - radius, radius, Math.PI / 2, Math.PI, false);
  shape.lineTo(-x, -y + radius);
  shape.absarc(-x + radius, -y + radius, radius, Math.PI, Math.PI * 1.5, false);
  return shape;
}
const panel = (width: number, height: number, radius: number) =>
  new THREE.ShapeGeometry(roundedShape(width, height, radius), 8);

function slab(width: number, height: number, depth: number, radius: number, bevel: number) {
  const geometry = new THREE.ExtrudeGeometry(roundedShape(width - bevel * 2, height - bevel * 2, radius - bevel), {
    depth: depth - bevel * 2, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 4, curveSegments: 12,
  });
  return geometry.translate(0, 0, -depth / 2 + bevel);
}

function dataTexture(width: number, height: number, paint: (x: number, y: number) => readonly [number, number, number]) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    data.set([...paint(x, y), 255], (y * width + x) * 4);
  }
  const texture = new THREE.DataTexture(data, width, height);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

// Long, irregular fibres running along the board.
function woodTexture() {
  const random = randomFrom(7);
  const rows = Array.from({ length: 128 }, () => random());
  const waves = Array.from({ length: 5 }, () => random() * TAU);
  return dataTexture(256, 128, (x, y) => {
    const bend = Math.sin(x / 256 * TAU + waves[0]!) * 3 + Math.sin(x / 128 * TAU + waves[1]!) * 1.4;
    const row = (y + bend + 128) % 128;
    const a = rows[Math.floor(row)]!;
    const b = rows[(Math.floor(row) + 1) % 128]!;
    const grain = lerp(a, b, row % 1);
    const ring = .5 + .5 * Math.sin((row / 128) * TAU * 5 + waves[2]!);
    const tone = .62 + grain * .26 + ring * .16;
    return [235 * tone, 222 * tone, 205 * tone];
  });
}

// One window per 4 × 4 texels; the building geometry sets how many it shows.
function windowsTexture() {
  const random = randomFrom(21);
  const lit = Array.from({ length: 32 * 32 }, () => {
    const on = random();
    const level = on > .7 ? .35 + random() * .65 : on > .55 ? .12 : 0;
    return [255 * level, (178 + random() * 40) * level, (92 + random() * 60) * level] as const;
  });
  const dark = [0, 0, 0] as const;
  return dataTexture(128, 128, (x, y) =>
    x % 4 > 0 && x % 4 < 3 && y % 4 > 0 && y % 4 < 3 ? lit[(y >> 2) * 32 + (x >> 2)]! : dark);
}

function createMaterials(wood: THREE.Texture, windows: THREE.Texture) {
  const solid = (color: number, roughness: number, metalness = 0, extra: THREE.MeshStandardMaterialParameters = {}) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
  const glow = (color: number, strength = 1) => {
    const material = new THREE.MeshBasicMaterial({ color });
    material.color.multiplyScalar(strength);
    return material;
  };
  return {
    desk: solid(0x725338, .42, 0, { map: wood }),
    timber: solid(0x57412c, .62, 0, { map: wood }),
    plaster: solid(0x5c5144, .94),
    dark: solid(0x15130f, .55, .2),
    metal: solid(0x8d867b, .27, 1),
    graphite: solid(0x38342e, .34, .9),
    aluminium: solid(0x9a9388, .5, .85),
    brass: solid(0xc79d57, .26, 1),
    glass: solid(0x050504, .07, .1),
    ceramic: solid(0xe4d8c2, .38),
    fabric: solid(0x8c7a60, .96, 0, { side: THREE.DoubleSide }),
    felt: solid(0x211c16, .98),
    leaf: solid(0x4c5732, .62, 0, { side: THREE.DoubleSide }),
    paper: solid(0xc9b893, .85),
    rust: solid(0x7c4322, .82),
    lamp: glow(0xffd391, 1.7),
    strip: glow(0xffb95e, 1.25),
    screen: glow(0x1d1812),
    city: solid(0x17140f, .82, .1, { emissive: 0xffffff, emissiveMap: windows, emissiveIntensity: 1.15 }),
  };
}
type Materials = ReturnType<typeof createMaterials>;

function books(kit: Kit, m: Materials, x: number, y: number, z: number, count: number, seed: number) {
  const random = randomFrom(seed);
  const covers = [m.paper, m.rust, m.felt, m.ceramic, m.timber, m.brass];
  let offset = x;
  for (let i = 0; i < count; i++) {
    const width = .16 + random() * .2;
    const height = 1 + random() * .55;
    kit.box(covers[Math.floor(random() * covers.length)]!, [width, height, .95], [offset + width / 2, y + height / 2, z], .02,
      [0, 0, i === count - 1 ? -.13 : 0]);
    offset += width + .025;
  }
}

function plant(kit: Kit, m: Materials, at: [number, number, number], size: number, seed: number) {
  const random = randomFrom(seed);
  kit.within({ at, scale: [size, size, size] }, () => {
    kit.add(m.ceramic, new THREE.LatheGeometry([
      new THREE.Vector2(0, 0), new THREE.Vector2(.38, 0), new THREE.Vector2(.52, .75),
      new THREE.Vector2(.56, .8), new THREE.Vector2(.49, .8), new THREE.Vector2(.46, .68), new THREE.Vector2(0, .68),
    ], 32));
    for (let i = 0; i < 17; i++) {
      const angle = i * 2.4 + random() * .4;
      const reach = .45 + random() * .75;
      const height = 1.3 + random() * 1.35;
      const tip = v(Math.cos(angle) * reach, height, Math.sin(angle) * reach);
      const stem = new THREE.QuadraticBezierCurve3(v(0, .65, 0), v(tip.x * .25, height * .8, tip.z * .25), tip);
      kit.add(m.leaf, new THREE.TubeGeometry(stem, 8, .014, 5));
      const leaf = new THREE.SphereGeometry(.3, 12, 8);
      leaf.scale(.62, 1.35, .1);
      kit.add(m.leaf, leaf, { at: [tip.x, tip.y, tip.z], turn: [.5 + random() * .7, -angle + Math.PI / 2, random() - .5] });
    }
  });
}

function mug(kit: Kit, m: Materials, x: number, z: number) {
  kit.within({ at: [x, 0, z], turn: [0, -.5, 0] }, () => {
    kit.add(m.ceramic, new THREE.LatheGeometry([
      new THREE.Vector2(0, 0), new THREE.Vector2(.27, 0), new THREE.Vector2(.31, .05), new THREE.Vector2(.32, .72),
      new THREE.Vector2(.3, .74), new THREE.Vector2(.28, .72), new THREE.Vector2(.27, .6), new THREE.Vector2(0, .6),
    ], 36));
    kit.add(m.ceramic, new THREE.TorusGeometry(.19, .04, 10, 24), { at: [.36, .38, 0] });
    kit.add(m.dark, new THREE.CircleGeometry(.275, 28), { at: [0, .615, 0], turn: [-Math.PI / 2, 0, 0] });
  });
}

function deskLamp(kit: Kit, m: Materials, x: number, z: number, lean: number) {
  kit.within({ at: [x, 0, z] }, () => {
    kit.add(m.brass, new THREE.CylinderGeometry(.55, .6, .1, 40), { at: [0, .05, 0] });
    const elbow = v(-lean * .5, 2.25, -.1);
    const head = v(lean, 3.6, .25);
    kit.rod(m.brass, v(0, .1, 0), elbow, .045);
    kit.rod(m.brass, elbow, head, .045);
    kit.add(m.brass, new THREE.SphereGeometry(.1, 16, 12), { at: [elbow.x, elbow.y, elbow.z] });
    kit.within({ at: [head.x, head.y, head.z], turn: [0, 0, lean * .22] }, () => {
      kit.add(m.brass, new THREE.LatheGeometry([
        new THREE.Vector2(.74, -.52), new THREE.Vector2(.7, -.42), new THREE.Vector2(.42, .02), new THREE.Vector2(.15, .16), new THREE.Vector2(0, .17),
      ], 40));
      kit.add(m.lamp, new THREE.SphereGeometry(.34, 24, 16), { at: [0, -.36, 0], scale: [1, .7, 1] });
    });
  });
}

function curtain(kit: Kit, m: Materials, x: number, width: number) {
  const geometry = new THREE.PlaneGeometry(width, 13.4, 60, 1);
  const position = geometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const across = position.getX(i);
    position.setZ(i, Math.sin(across * 8.5) * .16 + Math.sin(across * 3.1 + 1) * .09);
  }
  geometry.computeVertexNormals();
  kit.add(m.fabric, geometry, { at: [x, .1, -4.45] });
}

type Room = { window: [number, number, number, number]; slats?: [number, number] };

// Desk top at y = 0, wall behind it, open towards the city on +z.
function room(kit: Kit, m: Materials, { window: [x0, x1, y0, y1], slats }: Room) {
  const wall = new THREE.Shape([[-11, -7], [11, -7], [11, 7], [-11, 7]].map(([x, y]) => new THREE.Vector2(x, y)));
  wall.holes.push(new THREE.Path([[x0, y0], [x0, y1], [x1, y1], [x1, y0]].map(([x, y]) => new THREE.Vector2(x, y))));
  kit.add(m.plaster, new THREE.ExtrudeGeometry(wall, { depth: .5, bevelEnabled: false }), { at: [0, 0, -5.5] });
  kit.box(m.plaster, [.5, 14, 6.5], [-11.2, 0, -2.2]);
  kit.box(m.plaster, [.5, 14, 6.5], [11.2, 0, -2.2]);

  // Floorboards, ceiling, and a warm cove above the window.
  for (let i = 0; i < 12; i++) kit.box(m.timber, [22.8, .3, .98], [0, -7.15, -5 + i], .02);
  kit.box(m.dark, [23.4, .7, 12.6], [0, -7.66, .3]);
  kit.box(m.brass, [23.45, .07, 12.65], [0, -7.33, .3]);
  kit.box(m.plaster, [22.9, .5, 7.2], [0, 7.2, -1.9]);
  kit.box(m.timber, [22.2, .5, .3], [0, 6.75, -4.05]);
  kit.box(m.strip, [21.6, .07, .12], [0, 6.86, -4.3]);
  for (const x of [-7.6, 0, 7.6]) kit.box(m.timber, [.42, .55, 6.8], [x, 6.72, -1.6], .03);
  kit.box(m.brass, [22.9, .09, .12], [0, 6.96, 1.72]);

  // Deep window reveal with slim bars.
  const width = x1 - x0;
  const height = y1 - y0;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  for (const y of [y0, y1]) kit.box(m.timber, [width + .5, .22, .85], [cx, y, -5.05], .03);
  for (const x of [x0, x1]) kit.box(m.timber, [.22, height, .75], [x, cy, -5.05], .03);
  const columns = Math.max(2, Math.round(width / 2.4));
  for (let i = 1; i < columns; i++) kit.box(m.dark, [.09, height, .13], [x0 + width * i / columns, cy, -5.2]);
  kit.box(m.dark, [width, .09, .13], [cx, y0 + height * .7, -5.2]);

  if (slats) {
    for (let x = slats[0]; x < slats[1]; x += .4) kit.box(m.timber, [.22, 13.6, .22], [x, 0, -4.85], .03);
  } else {
    kit.box(m.timber, [21.8, .1, .12], [0, -.4, -4.92]);
  }

  // Desk
  kit.box(m.desk, [15.5, .3, 6.7], [0, -.15, -.5], .07);
  kit.box(m.dark, [14.7, .5, 5.8], [0, -.55, -.6]);
  for (const x of [-7, 7]) for (const z of [-3.2, 2.2]) kit.box(m.brass, [.18, 6.3, .18], [x, -3.9, z], .03);
}

function shelf(kit: Kit, m: Materials, x: number, y: number, width: number) {
  kit.box(m.desk, [width, .16, 1.25], [x, y, -4.3], .03);
  for (const side of [-1, 1]) kit.box(m.brass, [.06, .5, 1.05], [x + side * width * .4, y - .28, -4.4]);
  kit.box(m.strip, [width - .3, .04, .06], [x, y - .11, -4.6]);
}

type Cells = {
  mesh: THREE.InstancedMesh;
  update: (level: number, sweep: number) => void;
};

// The working screen: raised tiles fire as a wave crosses the display.
function screenCells(columns: number, rows: number, width: number, height: number, seed: number): Cells {
  const random = randomFrom(seed);
  const cellX = width / columns;
  const cellY = height / rows;
  const material = new THREE.MeshBasicMaterial({ toneMapped: false });
  const mesh = new THREE.InstancedMesh(new RoundedBoxGeometry(cellX * .76, cellY * .72, .03, 2, .012), material, columns * rows);
  const traits = Array.from({ length: columns * rows }, () => [random(), random()] as const);
  const rest = new THREE.Color(0x1c1812);
  const gold = new THREE.Color(GOLD);
  const ivory = new THREE.Color(IVORY);
  const color = new THREE.Color();
  const position = new THREE.Matrix4();
  mesh.frustumCulled = false;
  return {
    mesh,
    update(level, sweep) {
      for (let i = 0; i < traits.length; i++) {
        const x = i % columns;
        const y = Math.floor(i / columns);
        const [chance, phase] = traits[i]!;
        // Whole sweeps only, so a paused frame still shows a full wave.
        const distance = (((sweep - x / columns - chance * .16) % 1) + 1) % 1;
        const wave = Math.exp(-distance * 4.2);
        const flicker = .72 + .28 * Math.sin(sweep * TAU * 2 + phase * TAU);
        const power = clamp((chance > .22 ? wave : wave * .25) * flicker, 0, 1) * level;
        color.copy(rest).multiplyScalar(.45 + level * .55).lerp(gold, Math.min(1, power * 1.6));
        color.lerp(ivory, clamp((power - .55) * 1.9, 0, 1));
        mesh.setColorAt(i, color);
        position.makeTranslation((x + .5) * cellX - width / 2, height / 2 - (y + .5) * cellY, .015 + power * .07);
        mesh.setMatrixAt(i, position);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    },
  };
}

function keyboard(kit: Kit, m: Materials, width: number, depth: number, y: number, z: number) {
  const rows = [14, 14, 13, 12, 8];
  const pitch = depth / rows.length;
  rows.forEach((count, row) => {
    const wide = row === 4 ? 3.2 : 1;
    const unit = width / (count - 1 + wide);
    let x = -width / 2;
    for (let i = 0; i < count; i++) {
      const size = row === 4 && i === 3 ? unit * wide : unit;
      kit.box(m.felt, [size - .045, .07, pitch - .045], [x + size / 2, y, z - depth / 2 + (row + .5) * pitch], .022);
      x += size;
    }
  });
}

function buildPhone(kit: Kit, m: Materials, group: THREE.Group) {
  const place: Place = { at: [0, 1.26, .55], turn: [-.17, .1, 0] };
  kit.within(place, () => {
    kit.add(m.metal, slab(1.12, 2.3, .13, .19, .03));
    kit.add(m.glass, slab(1.06, 2.24, .03, .165, .008), { at: [0, 0, .058] });
    kit.add(m.screen, panel(1.01, 2.19, .15), { at: [0, 0, .0745] });
    kit.add(m.glass, panel(.29, .075, .037), { at: [0, .985, .079] });
    kit.box(m.metal, [.025, .3, .05], [.565, .4, 0], .01);
    kit.box(m.metal, [.025, .17, .05], [-.565, .55, 0], .01);
    kit.box(m.metal, [.025, .17, .05], [-.565, .32, 0], .01);
  });
  // A machined brass cradle holds the phone upright.
  kit.add(m.brass, new THREE.CylinderGeometry(.72, .76, .09, 56), { at: [0, .045, .35] });
  kit.box(m.brass, [.42, 1.35, .07], [0, .72, .22], .03, [-.17, .1, 0]);
  kit.box(m.brass, [.7, .07, .36], [0, .11, .73], .03, [-.17, .1, 0]);
  kit.box(m.brass, [.7, .13, .05], [.02, .15, .9], .02, [-.17, .1, 0]);

  const face = new THREE.Group();
  face.applyMatrix4(matrixOf(place));
  group.add(face);
  const flat = (color: number) => new THREE.MeshBasicMaterial({ color, toneMapped: false, transparent: true });
  const chrome = flat(0x6d5f49);
  const header = new THREE.Mesh(mergeGeometries([
    new THREE.CircleGeometry(.055, 24).translate(-.36, .82, 0),
    panel(.3, .035, .017).translate(-.12, .835, 0),
    panel(.18, .024, .012).translate(-.18, .785, 0),
    panel(.72, .13, .065).translate(-.07, -.94, 0),
  ]), chrome);
  header.position.z = .078;
  const send = new THREE.Mesh(new THREE.CircleGeometry(.065, 28).translate(.4, -.94, 0), flat(GOLD));
  send.position.z = .079;
  face.add(header, send);

  // A bubble slides in from its own side; its bars stand in for words.
  function bubble(width: number, height: number, y: number, own: boolean, bars: readonly number[]) {
    const holder = new THREE.Group();
    const side = own ? 1 : -1;
    const x = side * (.45 - width / 2);
    const back = new THREE.Mesh(slab(width, height, .035, .075, .008), flat(own ? GOLD : 0x342c20));
    const lines = bars.map((length, i) => {
      const line = new THREE.Mesh(panel(1, .036, .018), flat(own ? 0x3b270b : IVORY));
      // Scale from the left edge without distorting the row height.
      line.geometry.translate(.5, 0, 0);
      line.position.set(-width / 2 + .075, height / 2 - .085 - i * .083, .024);
      line.userData.length = length;
      holder.add(line);
      return line;
    });
    holder.add(back);
    face.add(holder);
    return (shown: number, typed: number) => {
      holder.visible = shown > .002;
      if (!holder.visible) return;
      holder.position.set(x, y - (1 - shown) * .14, .1 + (1 - shown) * .16);
      back.material.opacity = shown;
      lines.forEach((line, i) => {
        const part = clamp(typed * lines.length - i, 0, 1);
        line.visible = part > .01;
        line.scale.x = Math.max(.01, part * (line.userData.length as number));
        line.material.opacity = shown;
      });
    };
  }
  const question = bubble(.7, .25, .55, true, [.53, .36]);
  const answer = bubble(.8, .76, -.02, false, [.64, .58, .65, .49, .62, .55, .63, .3]);
  const extra = bubble(.62, .25, -.58, false, [.45, .33]);
  const dots = [0, 1, 2].map(i => {
    const dot = new THREE.Mesh(new THREE.SphereGeometry(.03, 16, 12), flat(GOLD));
    dot.position.set(-.36 + i * .1, .28, .1);
    face.add(dot);
    return dot;
  });

  return (progress: number) => {
    question(ramp(progress, .035, .075), ramp(progress, .05, .15));
    answer(ramp(progress, .895, .915), clamp((progress - .905) / .06, 0, 1));
    extra(ramp(progress, .963, .975), clamp((progress - .968) / .022, 0, 1));
    const press = ramp(progress, .155, .17) * (1 - ramp(progress, .175, .195));
    send.scale.setScalar(1 + press * .35);
    const waiting = ramp(progress, .19, .21) * (1 - ramp(progress, .885, .9));
    dots.forEach((dot, i) => {
      dot.visible = waiting > .01;
      dot.scale.setScalar(Math.max(.01, waiting * (.75 + .35 * Math.sin(progress * 150 - i))));
    });
  };
}

function buildLaptop(kit: Kit, m: Materials, group: THREE.Group) {
  kit.add(m.aluminium, slab(4.7, 3.15, .15, .17, .035), { at: [0, .115, .75], turn: [-Math.PI / 2, 0, 0] });
  kit.add(m.dark, panel(4.12, 1.52, .07), { at: [0, .193, .38], turn: [-Math.PI / 2, 0, 0] });
  keyboard(kit, m, 4, 1.42, .215, .38);
  kit.add(m.graphite, panel(1.6, .92, .07), { at: [0, .194, 1.72], turn: [-Math.PI / 2, 0, 0] });
  kit.add(m.graphite, new THREE.CylinderGeometry(.075, .075, 3.7, 20), { at: [0, .19, -.79], turn: [0, 0, Math.PI / 2] });
  for (const side of [-1, 1]) kit.box(m.felt, [.16, .012, 1.4], [side * 2.2, .193, .38], .005);

  const lid: Place = { at: [0, 1.68, -1.2], turn: [-.28, 0, 0] };
  kit.within(lid, () => {
    kit.add(m.aluminium, slab(4.7, 3.02, .1, .15, .025));
    kit.add(m.glass, slab(4.62, 2.94, .02, .13, .005), { at: [0, 0, .045] });
    kit.add(m.screen, panel(4.42, 2.7, .07), { at: [0, .02, .057] });
    kit.add(m.metal, new THREE.CircleGeometry(.022, 16), { at: [0, 1.425, .058] });
  });
  const cells = screenCells(16, 9, 4.14, 2.42, 31);
  const face = new THREE.Group();
  face.applyMatrix4(matrixOf(lid));
  cells.mesh.position.set(0, .02, .06);
  face.add(cells.mesh);
  group.add(face);
  return cells;
}

function buildDesktop(kit: Kit, m: Materials, group: THREE.Group) {
  // Monitor on a brass-jointed arm
  const monitor: Place = { at: [-1.9, 2.95, -1.3], turn: [-.04, .1, 0] };
  kit.within(monitor, () => {
    kit.add(m.graphite, slab(7.1, 4.1, .2, .13, .03));
    kit.add(m.glass, slab(7, 4, .02, .1, .005), { at: [0, 0, .1] });
    kit.add(m.screen, panel(6.84, 3.82, .06), { at: [0, .02, .112] });
    kit.box(m.brass, [.55, .025, .02], [0, -2, .113], .008);
  });
  kit.add(m.graphite, new THREE.CylinderGeometry(.16, .16, 2.1, 28), { at: [-1.9, 1.05, -1.75] });
  kit.add(m.graphite, slab(2.7, 1.7, .11, .3, .03), { at: [-1.9, .06, -1.5], turn: [-Math.PI / 2, 0, 0] });
  kit.add(m.brass, new THREE.TorusGeometry(.17, .03, 10, 30), { at: [-1.9, .14, -1.75], turn: [Math.PI / 2, 0, 0] });

  // Mat, keyboard, mouse
  kit.add(m.felt, slab(7.2, 2.3, .04, .14, .01), { at: [-1.6, .02, 1.35], turn: [-Math.PI / 2, 0, 0] });
  kit.within({ at: [-2.2, 0, 0] }, () => {
    kit.box(m.graphite, [4.3, .18, 1.62], [0, .13, 1.35], .06);
    keyboard(kit, m, 4.1, 1.45, .25, 1.35);
  });
  kit.add(m.graphite, new THREE.SphereGeometry(.32, 28, 18), { at: [1, .1, 1.4], scale: [.8, .62, 1.25] });
  kit.box(m.brass, [.05, .07, .17], [1, .29, 1.2], .02);

  // Tower: a glass chamber with the working parts visible
  const tower: Place = { at: [4.35, 2.42, -.75], turn: [0, -.2, 0] };
  const fans: THREE.Mesh[] = [];
  const holder = new THREE.Group();
  holder.applyMatrix4(matrixOf(tower));
  group.add(holder);
  const lit = new THREE.MeshBasicMaterial({ toneMapped: false });
  const glowing: THREE.BufferGeometry[] = [];
  kit.within(tower, () => {
    kit.box(m.graphite, [4, .14, 2.2], [0, 2.27, 0], .05);
    kit.box(m.graphite, [4, .2, 2.2], [0, -2.24, 0], .05);
    kit.box(m.graphite, [4, 4.5, .12], [0, 0, -1.04], .04);
    kit.box(m.graphite, [.1, 4.5, 2.15], [-1.95, 0, 0], .04);
    kit.box(m.graphite, [.1, 4.5, 2.15], [1.95, 0, 0], .04);
    for (const x of [-1.93, 1.93]) kit.box(m.metal, [.09, 4.4, .09], [x, 0, 1.05], .03);
    for (const x of [-1.6, 1.6]) kit.box(m.dark, [.45, .13, 1.7], [x, -2.36, 0], .03);
    kit.box(m.dark, [2.35, 3.7, .08], [-.6, .12, -.9], .03);
    // Cooler, memory, graphics card, power shroud
    kit.add(m.metal, new THREE.CylinderGeometry(.44, .44, .4, 40), { at: [-.75, .95, -.65], turn: [Math.PI / 2, 0, 0] });
    for (let i = 0; i < 9; i++) kit.box(m.metal, [.92, .025, .5], [-.75, 1.72 - i * .045, -.6]);
    for (let i = 0; i < 4; i++) kit.box(m.dark, [.07, 1.05, .32], [.02 + i * .14, .95, -.7], .015);
    kit.box(m.metal, [2.55, .52, 1.05], [-.55, -.42, -.28], .07);
    kit.box(m.dark, [2.4, .3, .03], [-.55, -.42, .26], .01);
    kit.box(m.dark, [3.8, .85, 1.7], [0, -1.7, -.1], .05);
    kit.box(m.brass, [.7, .045, .02], [-1.25, -1.62, .76], .008);
    for (const y of [1.48, .22, -1.04]) {
      kit.add(m.dark, new THREE.TorusGeometry(.56, .055, 10, 44), { at: [1.24, y, -.2] });
      kit.add(m.graphite, new THREE.CylinderGeometry(.15, .15, .12, 24), { at: [1.24, y, -.18], turn: [Math.PI / 2, 0, 0] });
    }
  });
  for (const y of [1.48, .22, -1.04]) {
    glowing.push(new THREE.TorusGeometry(.5, .024, 8, 52).translate(1.24, y, -.14).toNonIndexed());
    const blades = mergeGeometries(Array.from({ length: 9 }, (_, i) =>
      new THREE.BoxGeometry(.32, .13, .015).rotateX(.55).translate(.3, 0, 0).rotateZ(i / 9 * TAU)));
    const fan = new THREE.Mesh(blades, m.graphite);
    fan.position.set(1.24, y, -.2);
    fans.push(fan);
    holder.add(fan);
  }
  glowing.push(new THREE.TorusGeometry(.36, .028, 8, 48).translate(-.75, .95, -.43).toNonIndexed());
  glowing.push(new THREE.BoxGeometry(2.1, .045, .02).translate(-.55, -.3, .28).toNonIndexed());
  for (let i = 0; i < 4; i++) glowing.push(new THREE.BoxGeometry(.05, .07, .3).translate(.02 + i * .14, 1.5, -.68).toNonIndexed());
  holder.add(new THREE.Mesh(mergeGeometries(glowing), lit));
  glowing.forEach(part => part.dispose());
  const pane = new THREE.Mesh(new THREE.PlaneGeometry(3.82, 4.36), new THREE.MeshStandardMaterial({
    color: 0x120f0b, roughness: .04, metalness: .2, transparent: true, opacity: .16, depthWrite: false,
  }));
  pane.position.z = 1.08;
  holder.add(pane);

  const cells = screenCells(24, 12, 6.5, 3.5, 77);
  const face = new THREE.Group();
  face.applyMatrix4(matrixOf(monitor));
  cells.mesh.position.set(0, .02, .115);
  face.add(cells.mesh);
  group.add(face);

  const low = new THREE.Color(0x4a3010);
  const high = new THREE.Color(0xffc566);
  return {
    cells,
    update(level: number, spin: number) {
      lit.color.copy(low).lerp(high, level);
      fans.forEach((fan, i) => { fan.rotation.z = -spin + i; });
    },
  };
}

function building(width: number, height: number, depth: number, x: number, z: number, base: number, shift: number) {
  const geometry = new THREE.BoxGeometry(width, height, depth).toNonIndexed();
  const uv = geometry.getAttribute("uv");
  const normal = geometry.getAttribute("normal");
  for (let i = 0; i < uv.count; i++) {
    const roof = Math.abs(normal.getY(i)) > .5;
    const across = Math.abs(normal.getX(i)) > .5 ? depth : width;
    // Whole windows per facade; roofs sample a dark corner.
    uv.setXY(i, roof ? 0 : (Math.round(across * 1.7) * uv.getX(i) + shift) / 32,
      roof ? 0 : (Math.round(height * 1.25) * uv.getY(i) + shift * 3) / 32);
  }
  return geometry.translate(x, base + height / 2, z);
}

const angleOf = (index: number) => index * TURN;
function around(angle: number, radius: number, y: number) {
  return v(Math.sin(angle) * radius, y, Math.cos(angle) * radius);
}
// A point in a room, from its own axes to the shared world.
function inRoom(index: number, x: number, y: number, z: number) {
  return v(x, y, z).applyAxisAngle(THREE.Object3D.DEFAULT_UP, angleOf(index) + Math.PI)
    .add(around(angleOf(index), RADIUS, 0));
}

function buildCity(scene: THREE.Scene, material: THREE.Material) {
  const random = randomFrom(404);
  const ground = -30;
  const blocks: THREE.BufferGeometry[] = [];
  const roofs: THREE.Vector3[] = [];
  for (let gx = -13; gx <= 13; gx++) for (let gz = -13; gz <= 13; gz++) {
    const x = gx * 5.4 + (random() - .5) * 1.6;
    const z = gz * 5.4 + (random() - .5) * 1.6;
    const distance = Math.hypot(x, z);
    if (distance > 70) continue;
    const nearRoom = [0, 1, 2].some(i => {
      const c = around(angleOf(i), RADIUS, 0);
      return Math.hypot(x - c.x, z - c.z) < 14.5;
    });
    if (nearRoom) continue;
    // Low in the middle, so the camera and the light pass above the roofs.
    const top = distance < 30 ? -11 + random() * 6 : -9 + random() * random() * 21;
    const width = 2.5 + random() * 1.9;
    const depth = 2.5 + random() * 1.9;
    blocks.push(building(width, top - ground, depth, x, z, ground, Math.floor(random() * 32)));
    if (random() > .6) blocks.push(building(width * .5, 1.4, depth * .5, x, z, top, 0));
    if (distance < 59) roofs.push(v(x, top, z));
  }
  // Each room is the top floor of its own tower.
  for (let i = 0; i < 3; i++) {
    const tower = building(21.5, 22, 11.2, 0, 0, ground, i * 7).rotateY(angleOf(i) + Math.PI);
    const c = inRoom(i, 0, 0, .2);
    blocks.push(tower.translate(c.x, 0, c.z));
  }
  scene.add(new THREE.Mesh(mergeGeometries(blocks), material));
  blocks.forEach(block => block.dispose());
  return roofs;
}

const lineVertex = `
  attribute float along;
  varying float vAlong;
  varying float vDepth;
  void main() {
    vAlong = along;
    vec4 view = modelViewMatrix * vec4(position, 1.0);
    vDepth = -view.z;
    gl_Position = projectionMatrix * view;
  }`;

// Rooftop computers, joined to their nearest neighbours.
function buildNetwork(scene: THREE.Scene, roofs: THREE.Vector3[]) {
  const radius = (p: THREE.Vector3) => Math.hypot(p.x, p.z);
  roofs.sort((a, b) => radius(a) - radius(b));
  const nodes = roofs.map((roof, i) => v(roof.x, roof.y + 1.5 + (i * 7 % 5) * .35, roof.z));
  const gem = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(.16, 1), new THREE.MeshBasicMaterial({ toneMapped: false }), nodes.length + 8);
  const glow = new THREE.InstancedMesh(gem.geometry, new THREE.MeshBasicMaterial({
    color: GOLD, transparent: true, opacity: .24, depthWrite: false, blending: THREE.AdditiveBlending,
  }), 17);
  const paths = new THREE.BufferGeometry();
  const vertices = new THREE.BufferAttribute(new Float32Array(8 * 16 * 6), 3);
  paths.setAttribute("position", vertices);
  const rays = new THREE.LineSegments(paths, new THREE.LineBasicMaterial({
    color: 0xffc456, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  rays.frustumCulled = glow.frustumCulled = false;
  scene.add(glow, rays);
  const positions: number[] = [];
  const along: number[] = [];
  const links = new Set<string>();
  nodes.forEach((node, i) => {
    positions.push(node.x, node.y, node.z, node.x, roofs[i]!.y, node.z);
    along.push(-1, -1);
    const near = nodes.map((other, j) => ({ j, d: node.distanceTo(other) })).sort((a, b) => a.d - b.d).slice(1, 4);
    for (const { j, d } of near) {
      const key = i < j ? `${i}-${j}` : `${j}-${i}`;
      if (d > 13 || links.has(key)) continue;
      links.add(key);
      const end = nodes[j]!;
      const middle = node.clone().lerp(end, .5).add(v(0, d * .17, 0));
      const points = new THREE.QuadraticBezierCurve3(node, middle, end).getPoints(14);
      const offset = (i * 37 % 100) / 100;
      for (let k = 1; k < points.length; k++) {
        const a = points[k - 1]!;
        const b = points[k]!;
        positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
        along.push(offset + (k - 1) / 14, offset + k / 14);
      }
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("along", new THREE.Float32BufferAttribute(along, 1));
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uLevel: { value: 1 } },
    vertexShader: lineVertex,
    fragmentShader: `
      uniform float uTime;
      uniform float uLevel;
      varying float vAlong;
      varying float vDepth;
      void main() {
        float spark = vAlong < 0.0 ? 0.0 : pow(1.0 - fract(vAlong - uTime), 14.0);
        float fade = 1.0 - smoothstep(38.0, 87.0, vDepth);
        gl_FragColor = vec4(vec3(0.95, 0.66, 0.27) * (0.42 + spark * 1.3) * fade * uLevel, 1.0);
      }`,
  });
  const lines = new THREE.LineSegments(geometry, material);
  gem.frustumCulled = false;
  scene.add(gem, lines);
  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();
  const point = v(0, 0, 0);
  const reunion = v(0, 0, 0);
  const lit = new Float32Array(9);
  return (progress: number, pulse: THREE.Vector3, power: number, wide: number) => {
    const [start, spread, gather, end] = progress < .5
      ? [.25, .285, .335, .38] as const : [.58, .606, .64, .67] as const;
    const incoming = progress < spread;
    const returning = progress >= gather;
    const active = progress >= start && progress < end;
    const count = active ? incoming ? 1 : 8 : 0;
    gem.count = nodes.length + count;
    glow.count = 9 + count;
    rays.visible = active;
    lit.fill(0);
    lit[0] = ramp(progress, spread - .008, spread) * (1 - ramp(progress, gather, end));
    const hub = nodes[0]!;
    if (returning) reunion.lerpVectors(hub, pulse, ramp(progress, gather, end));
    let cursor = 0;
    for (let i = 0; i < count; i++) {
      const roof = nodes[i + 1]!;
      const from = incoming ? pulse : returning ? roof : hub;
      const to = incoming ? hub : returning ? reunion : roof;
      const delay = i * (gather - spread) * .035;
      const head = incoming ? ramp(progress, start, spread) : returning
        ? ramp(progress, gather + delay, end)
        : ramp(progress, spread + delay, gather - (gather - spread) * .28 + delay);
      if (!incoming) lit[i + 1] = returning ? 1 - head : ramp(head, .8, 1);
      // Draw only the travelled arc, shrinking it towards the pulse on return.
      for (let k = 0; k <= 16; k++) {
        const t = returning ? lerp(1, head, k / 16) : head * k / 16;
        point.lerpVectors(from, to, t);
        point.y += 13 * t * (1 - t);
        if (k) vertices.setXYZ(cursor++, point.x, point.y, point.z);
        if (k < 16) vertices.setXYZ(cursor++, point.x, point.y, point.z);
      }
      gem.setMatrixAt(nodes.length + i, matrix.makeScale(1.4, 1.4, 1.4).setPosition(point));
      gem.setColorAt(nodes.length + i, color.setHex(IVORY));
      const shine = 3 * ramp(head, 0, .1) * (1 - ramp(head, .9, 1));
      glow.setMatrixAt(9 + i, matrix.makeScale(shine, shine, shine).setPosition(point));
    }
    paths.setDrawRange(0, cursor);
    if (active) vertices.needsUpdate = true;
    // Whole cycles keep the city in step when the journey loops.
    material.uniforms.uTime!.value = progress * 9 + 3 * ramp(progress, .30, .33);
    material.uniforms.uLevel!.value = 1 + wide * 1.6;
    nodes.forEach((node, i) => {
      const near = Math.exp(-node.distanceToSquared(pulse) / 60) * power + (lit[i] ?? 0);
      const beat = .5 + .5 * Math.sin(progress * TAU * 6 + i * 2.1);
      const size = (i < 9 ? 1.8 : .75 + wide * 1.05) + beat * .3 + near * 1.3;
      gem.setMatrixAt(i, matrix.makeScale(size, size, size).setPosition(node));
      gem.setColorAt(i, color.setHex(GOLD).multiplyScalar((i < 9 ? 1 : .45 + wide * .55) + beat * .3 + near * 1.1));
      if (i < 9) glow.setMatrixAt(i, matrix.scale(point.setScalar(2)));
    });
    glow.instanceMatrix.needsUpdate = true;
    gem.instanceMatrix.needsUpdate = true;
    gem.instanceColor!.needsUpdate = true;
  };
}

// Soft light without post-processing: a sphere that fades towards its rim.
function halo(radius: number, color: number) {
  return new THREE.Mesh(new THREE.SphereGeometry(radius, 32, 20), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uColor: { value: new THREE.Color(color) }, uPower: { value: 1 } },
    vertexShader: `
      varying vec3 vNormalView;
      varying vec3 vView;
      void main() {
        vec4 view = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vView = normalize(-view.xyz);
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uPower;
      varying vec3 vNormalView;
      varying vec3 vView;
      void main() {
        float core = pow(max(dot(normalize(vNormalView), normalize(vView)), 0.0), 5.0);
        gl_FragColor = vec4(uColor * core * uPower, 1.0);
      }`,
  }));
}

// The golden route between two devices, with a stream of beads behind its head.
function buildRoute(scene: THREE.Scene, points: THREE.Vector3[], seed: number) {
  const curve = new THREE.CatmullRomCurve3(points, false, "centripetal");
  curve.arcLengthDivisions = 400;
  const material = (soft: boolean) => new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uHead: { value: 0 }, uFlow: { value: 0 }, uReply: { value: 0 }, uSoft: { value: soft ? 1 : 0 } },
    vertexShader: `
      varying float vAlong;
      varying float vFacing;
      void main() {
        vAlong = uv.x;
        vec4 view = modelViewMatrix * vec4(position, 1.0);
        vFacing = abs(dot(normalize(normalMatrix * normal), normalize(-view.xyz)));
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: `
      uniform float uHead;
      uniform float uFlow;
      uniform float uReply;
      uniform float uSoft;
      varying float vAlong;
      varying float vFacing;
      void main() {
        float behind = uHead - vAlong;
        float passed = smoothstep(-0.002, 0.004, behind);
        float tail = passed * exp(-max(behind, 0.0) * 9.0) * (1.0 - smoothstep(0.94, 1.0, uHead) * 0.75);
        float flow = pow(fract(vAlong * 5.0 - uFlow), 8.0) * uReply;
        float level = 0.09 + passed * 0.34 + tail * 1.7 + flow * 0.9;
        float edge = uSoft > 0.5 ? pow(vFacing, 3.0) * 0.2 : 1.0;
        vec3 color = mix(vec3(0.92, 0.58, 0.19), vec3(1.0, 0.88, 0.62), clamp(tail + flow, 0.0, 1.0));
        float ends = smoothstep(0.0, 0.02, vAlong) * smoothstep(1.0, 0.98, vAlong);
        gl_FragColor = vec4(color * level * edge * ends, 1.0);
      }`,
  });
  const core = material(false);
  const soft = material(true);
  scene.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 260, .022, 8), core));
  scene.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 260, .17, 12), soft));

  const random = randomFrom(seed);
  const beads = Array.from({ length: 110 }, () => ({
    lag: random() ** 1.7 * .26, angle: random() * TAU, reach: .05 + random() ** 2 * .75, size: .3 + random() * .9,
  }));
  const mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(.05, 1), new THREE.MeshBasicMaterial({ color: 0xffcf80, toneMapped: false }), beads.length);
  mesh.frustumCulled = false;
  scene.add(mesh);
  const position = v(0, 0, 0);
  const matrix = new THREE.Matrix4();
  return {
    curve,
    update(head: number, reply: number, flow: number) {
      for (const { uniforms } of [core, soft]) {
        uniforms.uHead!.value = head;
        uniforms.uReply!.value = reply;
        uniforms.uFlow!.value = flow;
      }
      mesh.visible = head > 0 && head < 1;
      if (!mesh.visible) return;
      beads.forEach((bead, i) => {
        const at = head - bead.lag;
        const live = ramp(at, 0, .05) * (1 - ramp(head, .93, 1));
        curve.getPointAt(clamp(at, 0, 1), position);
        const angle = bead.angle + at * 16;
        const reach = bead.reach * (.3 + bead.lag * 5);
        position.x += Math.cos(angle) * reach;
        position.y += Math.sin(angle) * reach;
        position.z += Math.sin(angle * 1.3) * reach;
        const size = Math.max(.001, live * bead.size * (1 - bead.lag * 2.6));
        mesh.setMatrixAt(i, matrix.makeScale(size, size, size).setPosition(position));
      });
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

// Warm panels reflected by the metal, glass and brass.
function reflections(renderer: THREE.WebGLRenderer) {
  const studio = new THREE.Scene();
  studio.background = new THREE.Color(0x0d0b08);
  const card = new THREE.BoxGeometry(1, 1, 1);
  const materials: THREE.Material[] = [];
  const place = (color: number, power: number, at: [number, number, number], scale: [number, number, number]) => {
    const material = new THREE.MeshBasicMaterial({ color });
    material.color.multiplyScalar(power);
    materials.push(material);
    const mesh = new THREE.Mesh(card, material);
    mesh.position.set(...at);
    mesh.scale.set(...scale);
    studio.add(mesh);
  };
  place(0xffe2b4, 7, [0, 9, 0], [9, .1, 2]);
  place(0xffc67a, 6, [-9, 2, 4], [.1, 7, 1.4]);
  place(0xfff0d8, 4, [9, 3, -3], [.1, 6, 1]);
  place(0xffc67a, 5, [3, 3, 9], [1.2, 6, .1]);
  place(0xffd9a0, 3, [-4, 4, -9], [4, 1, .1]);
  const generator = new THREE.PMREMGenerator(renderer);
  const target = generator.fromScene(studio, .025);
  generator.dispose();
  card.dispose();
  materials.forEach(material => material.dispose());
  return target;
}

// What each close shot must contain, in its own room's axes.
const shots = [
  { target: [0, 1.3, .4], side: .24, rise: .15, width: 2.5, height: 3.1 },
  { target: [0, 1.22, .25], side: -.34, rise: .27, width: 6.1, height: 5 },
  { target: [.85, 2.25, -.5], side: .22, rise: .15, width: 11.4, height: 7 },
] as const;

export function createJourney(canvas: HTMLCanvasElement, createFlight: typeof import("./engine-flight").createFlight): { draw: (progress: number, flightTime: number) => void; destroy: () => void } {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  // Nothing that casts a shadow moves, so the maps are drawn once.
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(NIGHT);
  scene.fog = new THREE.Fog(NIGHT, 26, 82);
  const environment = reflections(renderer);
  scene.environment = environment.texture;
  scene.environmentIntensity = .5;
  const camera = new THREE.PerspectiveCamera(30, 1, .3, 130);

  const wood = woodTexture();
  const windows = windowsTexture();
  const materials = createMaterials(wood, windows);
  const m = materials;
  const shadowless = new Set<THREE.Material>([m.lamp, m.strip, m.screen]);

  const rooms = shots.map((_, i) => {
    const group = new THREE.Group();
    group.position.copy(around(angleOf(i), RADIUS, 0));
    group.rotation.y = angleOf(i) + Math.PI;
    scene.add(group);
    return { group, kit: new Kit() };
  });
  const [home, studio, workshop] = rooms as [typeof rooms[0], typeof rooms[0], typeof rooms[0]];

  room(home.kit, m, { window: [-5.4, 4.2, .5, 6.1] });
  curtain(home.kit, m, -6.5, 2.6);
  curtain(home.kit, m, 5.3, 2.3);
  deskLamp(home.kit, m, -3.75, -.9, .75);
  mug(home.kit, m, 2.25, -.7);
  plant(home.kit, m, [3.9, 0, -1.7], 1.05, 5);
  home.kit.box(m.rust, [1.7, .2, 1.25], [-1.95, .1, -.85], .03, [0, .25, 0]);
  home.kit.box(m.paper, [1.5, .16, 1.1], [-1.9, .28, -.85], .03, [0, .05, 0]);
  const phone = buildPhone(home.kit, m, home.group);

  room(studio.kit, m, { window: [-1.2, 8.6, .4, 6.1], slats: [-10.7, -1.7] });
  curtain(studio.kit, m, 9.6, 2.1);
  shelf(studio.kit, m, -5.6, 3.25, 6.4);
  books(studio.kit, m, -8.4, 3.33, -4.3, 11, 12);
  plant(studio.kit, m, [-4.1, 3.33, -4.2], .72, 9);
  deskLamp(studio.kit, m, 4.6, -1.3, -.8);
  mug(studio.kit, m, 3.75, -.5);
  studio.kit.box(m.paper, [1.5, .08, 2], [-3.9, .04, -.5], .02, [0, .2, 0]);
  studio.kit.rod(m.brass, v(-3.6, .12, -1.1), v(-4, .12, .1), .035);
  const laptop = buildLaptop(studio.kit, m, studio.group);

  room(workshop.kit, m, { window: [-9.4, -1.6, .8, 6.1], slats: [-1, 10.8] });
  shelf(workshop.kit, m, 4.9, 5.3, 7.4);
  books(workshop.kit, m, 1.7, 5.38, -4.3, 12, 44);
  plant(workshop.kit, m, [-6.7, 0, -1.3], 1.15, 18);
  deskLamp(workshop.kit, m, 7.1, -1.5, .5);
  mug(workshop.kit, m, 1.9, .5);
  const desktop = buildDesktop(workshop.kit, m, workshop.group);

  for (const { group, kit } of rooms) kit.flush(group, shadowless);

  // One shadowed key and one warm wall light per room.
  const lamps = [[-3.75 + .75, 3.25, -.65], [4.6 - .8, 3.25, -1.05], [7.1 + .5, 3.25, -1.25]] as const;
  rooms.forEach(({ group }, i) => {
    const key = new THREE.SpotLight(0xffdcb2, 640, 26, .62, .75, 2);
    key.position.set(i === 0 ? -6 : 6.5, 9.2, 7.5);
    key.target.position.set(0, .8, -.4);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 4;
    key.shadow.camera.far = 24;
    key.shadow.bias = -.0006;
    key.shadow.normalBias = .03;
    const [x, y, z] = lamps[i]!;
    const warm = new THREE.PointLight(0xffbd7a, 34, 17, 1.7);
    warm.position.set(x, y - .55, z + .25);
    const bloom = halo(1.5, 0xffb566);
    bloom.material.uniforms.uPower!.value = .34;
    bloom.position.set(x, y, z);
    group.add(key, key.target, warm, bloom);
  });
  scene.add(new THREE.HemisphereLight(0xffecd2, 0x33261a, .75));
  const rim = new THREE.DirectionalLight(0xffedd0, .35);
  rim.position.set(6, 14, -4);
  scene.add(rim);

  const flight = createFlight();
  const network = buildNetwork(scene, buildCity(scene, m.city));
  // The route runs along each desk, in from the left and out to the right,
  // so it never crosses a screen. `rest` is where the light works.
  type Point = [number, number, number];
  const ports: { into: Point; out: Point; rest: Point }[] = [
    { into: [-.72, .1, .5], out: [.72, .1, .5], rest: [0, .75, 1.9] },
    { into: [-2.36, .1, 1], out: [2.36, .1, 1], rest: [0, 1.15, .6] },
    { into: [-3.25, .09, -1.1], out: [6.2, .14, -.2], rest: [4, 2.75, .25] },
  ];
  const routes = legs.map((_, i) => {
    const next = (i + 1) % 3;
    const from = ports[i]!;
    const to = ports[next]!;
    const middle = angleOf(i) + TURN / 2;
    return buildRoute(scene, [
      inRoom(i, ...from.out), inRoom(i, from.out[0] + 1.6, .14, from.out[2] + .9), inRoom(i, 9.2, 1.1, 5.2),
      around(middle, 12.5, -1),
      inRoom(next, -9.2, 1.1, 5.2), inRoom(next, to.into[0] - 1.6, .14, to.into[2] + .9), inRoom(next, ...to.into),
    ], 60 + i);
  });

  const rests = ports.map((port, i) => inRoom(i, ...port.rest));
  const pulse = v(0, 0, 0);
  const spark = new THREE.Mesh(new THREE.SphereGeometry(.09, 24, 16), new THREE.MeshBasicMaterial({ color: 0xfff1cf, toneMapped: false }));
  const aura = halo(1, 0xffbb62);
  const pulseLight = new THREE.PointLight(0xffb14e, 0, 15, 1.8);
  scene.add(spark, aura, pulseLight);

  const position = v(0, 0, 0);
  const target = v(0, 0, 0);
  // `drift` runs 0..1 through a shot: a slow arc with a slight push in.
  function closeShot(index: number, drift: number, aspect: number) {
    const shot = shots[index]!;
    const half = Math.tan(THREE.MathUtils.degToRad(15));
    const distance = Math.max(shot.height / 2 / half, shot.width / 2 / half / aspect) * lerp(1.07, .97, drift);
    const side = shot.side + lerp(-.1, .1, drift);
    const [x, y, z] = shot.target;
    return {
      target: inRoom(index, x, y, z),
      position: inRoom(index, x + Math.sin(side) * Math.cos(shot.rise) * distance,
        y + Math.sin(shot.rise) * distance, z + Math.cos(side) * Math.cos(shot.rise) * distance),
    };
  }
  const bezier = (a: number, b: number, c: number, d: number, t: number) => {
    const u = 1 - t;
    return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
  };

  function frame(progress: number, aspect: number) {
    let fov = 30;
    const leg = legs.findIndex(([from, to]) => progress >= from && progress < to);
    if (leg < 0) {
      // The phone shot spans the loop point without a cut.
      const index = progress < legs[0][0] || progress >= legs[2][1] ? 0 : progress < legs[1][0] ? 1 : 2;
      const drift = index === 0
        ? glide((progress + (progress < .5 ? 1 : 0) - legs[2][1]) / (1 - legs[2][1] + legs[0][0]), 0, 1)
        : glide(progress, legs[index - 1]![1], legs[index]![0]);
      const shot = closeShot(index, drift, aspect);
      position.copy(shot.position);
      target.copy(shot.target);
    } else {
      const next = (leg + 1) % 3;
      // Linger above the rooftops as the light branches out, preserving both close shots.
      const travel = glide(progress, legs[leg]![0], legs[leg]![1]);
      const t = travel + (leg === 2 ? 0 : .081 * Math.sin(TAU * travel));
      const altitude = leg === 2 ? 15 : 23;
      const a = closeShot(leg, 1, aspect);
      const b = closeShot(next, 0, aspect);
      const middle = angleOf(leg) + TURN / 2;
      const outward = around(middle, 1, 0);
      const across = around(middle + Math.PI / 2, 1, 0);
      const c0 = outward.clone().multiplyScalar(-15).addScaledVector(across, 7).setY(altitude);
      const c1 = outward.clone().multiplyScalar(-15).addScaledVector(across, -7).setY(altitude);
      for (const axis of ["x", "y", "z"] as const) {
        position[axis] = bezier(a.position[axis], c0[axis], c1[axis], b.position[axis], t);
      }
      const gap = outward.multiplyScalar(RADIUS * .8).setY(-5);
      const u = 1 - t;
      target.set(0, 0, 0).addScaledVector(a.target, u * u).addScaledVector(gap, 2 * u * t).addScaledVector(b.target, t * t);
      if (leg !== 2) target.lerp(v(0, -4, 0), .94 * Math.sin(t * Math.PI) ** 4);
      fov = lerp(30, aspect < 1.6 ? 60 : 52, Math.sin(t * Math.PI) ** 2);
    }
    camera.fov = fov;
    camera.aspect = aspect;
    camera.position.copy(position);
    camera.lookAt(target);
    camera.updateProjectionMatrix();
  }

  let size = "";
  function resize() {
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    // Small stages keep crisp edges; large ones stay within a fixed pixel budget.
    const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(950_000 / (width * height)));
    const next = `${width}/${height}/${ratio}`;
    if (next !== size) {
      size = next;
      renderer.setPixelRatio(ratio);
      renderer.setSize(width, height, false);
    }
    return width / height;
  }

  function draw(value: number, time: number) {
    const progress = clamp(value, 0, 1);
    const aspect = resize();
    frame(progress, aspect);
    const wide = flight.frame(camera, time, aspect);
    if (flight.worldOnly(time)) {
      flight.draw(renderer, scene, camera, time, aspect);
      return;
    }

    phone(progress);
    const reply = ramp(progress, .88, .92);
    const laptopOn = ramp(progress, .4, .435) * lerp(1, .5, ramp(progress, .56, .64)) + reply * .5;
    const desktopOn = ramp(progress, .68, .715) * lerp(1, .5, ramp(progress, .8, .87)) + reply * .5;
    laptop.update(.07 + laptopOn * .93, (progress - .4) * 16);
    desktop.cells.update(.07 + desktopOn * .93, (progress - .68) * 20);
    desktop.update(.12 + desktopOn * .88, progress * 60 + ramp(progress, .67, .8) * 40);

    // The light leaves with the camera and rests on each device while it works.
    let power = 0;
    let arrived = 1;
    let device = 0;
    legs.forEach(([from, to], i) => {
      const head = glide(progress, from - .012, to - .008);
      routes[i]!.update(head, reply, progress * 40);
      if (head > 0) {
        routes[i]!.curve.getPointAt(head, pulse);
        const leaving = ramp(head, 0, .04);
        const settled = ramp(head, .96, 1);
        arrived = settled;
        device = (i + 1) % 3;
        power = leaving * (1 - settled * .45);
      }
    });
    if (progress < legs[0][0] - .012) routes[0]!.curve.getPointAt(0, pulse);
    const resting = ramp(progress, .9, .95);
    power *= 1 - resting * .55;
    const travelling = legs.some(([from, to]) => progress > from - .012 && progress < to - .008) ? 1 : 0;
    const breath = 1 + Math.sin(progress * TAU * 24) * .08;
    spark.position.copy(pulse);
    spark.visible = travelling > 0;
    aura.position.copy(pulse);
    aura.visible = spark.visible;
    // Keep the glow a similar size on screen when the camera is close.
    const near = clamp(camera.position.distanceTo(pulse) * .05, .3, 1);
    spark.scale.setScalar(.5 + near * .5);
    aura.scale.setScalar(near * breath);
    aura.material.uniforms.uPower!.value = power * lerp(.4, .95, near);
    pulseLight.position.copy(pulse).setY(pulse.y + .3).lerp(rests[device]!, arrived);
    pulseLight.intensity = power * lerp(9, 16, Math.max(near, arrived * .6)) * breath;
    network(progress, pulse, travelling, wide);
    flight.draw(renderer, scene, camera, time, aspect);
  }

  return {
    draw,
    destroy() {
      flight.destroy();
      scene.traverse(object => {
        if (object instanceof THREE.InstancedMesh) object.dispose();
        if (object instanceof THREE.SpotLight) object.dispose();
        if (object instanceof THREE.Mesh || object instanceof THREE.LineSegments) {
          object.geometry.dispose();
          for (const material of [object.material].flat() as THREE.Material[]) material.dispose();
        }
      });
      Object.values(materials).forEach(material => material.dispose());
      wood.dispose();
      windows.dispose();
      environment.dispose();
      renderer.dispose();
    },
  };
}
