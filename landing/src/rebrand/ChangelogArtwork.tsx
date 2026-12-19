import { memo, useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { IconButton } from "../ui/primitives";

// Crop each layer to the drawing it contains. Leave a little extra stem below
// the 680 × 360 frame so the base stays planted throughout the sway.
const layers = [
  { name: "sky", x: 0, y: 0, width: 680, height: 360 },
  { name: "center", x: 128, y: 0, width: 440, height: 376 },
  { name: "right", x: 440, y: 140, width: 240, height: 236 },
  { name: "left", x: 40, y: 190, width: 220, height: 186 },
  { name: "ground", x: 0, y: 260, width: 680, height: 100 },
] as const;

// A fixed-size stipple print. Draw once, independent of the number of releases
// and of scroll position. The same seed keeps the spore field stable on reload.
function drawPrint(root: HTMLDivElement) {
  const [sky, middle, right, left, ground] = layers.map(({ name, x, y }) => {
    const canvas = root.querySelector<HTMLCanvasElement>(`[data-layer="${name}"]`);
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.setTransform(2, 0, 0, 2, -2 * x, -2 * y);
    ctx.clearRect(x, y, canvas.width / 2, canvas.height / 2);
    return ctx;
  });
  if (!sky || !middle || !right || !left || !ground) return;

  let seed = 119;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const { PI, sin, cos } = Math;
  const paper = "#102b24";
  const lime = "#d6ff94";
  const mint = "#8ce3bb";
  function point(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, light: number) {
    ctx.globalAlpha = Math.min(1, light);
    ctx.fillRect(x, y, size, size);
  }

  sky.fillStyle = mint;
  for (let x = 20; x < 680; x += 16) {
    for (let y = 4; y < 360; y += 16) point(sky, x, y, 1.2, .23 * Math.min(1, x / 150, y / 52));
  }
  for (let i = 0; i < 2200; i++) {
    const x = random() * 680;
    const y = random() * 360;
    point(sky, x, y, .6 + random() ** 8 * 2, random() * .8 * Math.min(1, x / 210, y / 52));
  }

  function mushroom(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, tilt: number, height: number, color: string) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(tilt);
    ctx.fillStyle = color;
    // Project a rippled bell and its gills from slightly below the rim.
    for (let rib = 0; rib < radius * 2; rib++) {
      const angle = PI * (rib / radius - 1);
      const wave = 1 + .034 * sin(5 * angle) + .025 * cos(9 * angle);
      const edgeX = radius * cos(angle) * wave;
      const edgeY = radius * (-.28 * sin(angle) + .045 * cos(4 * angle) + .023 * sin(11 * angle));
      const light = .42 + random() * .58;
      for (let j = 0; j < radius; j++) {
        const t = j / radius;
        point(ctx, edgeX * t, edgeY * t - radius * .24 * sin(t * PI), .95, light * (.15 + .8 * t));
      }
    }
    // A curved stalk with longitudinal fibres, flaring where it meets the cap.
    for (let j = 0; j < height * 1.6; j++) {
      const t = j / (height * 1.6);
      const width = radius * (.095 + .085 * t ** 2 + .14 * (1 - t) ** 12);
      const center = sin(t * PI) * radius * .12;
      ctx.globalAlpha = 1;
      ctx.fillStyle = paper;
      ctx.fillRect(center - width, height * t, width * 2, 1);
      ctx.fillStyle = color;
      for (let i = -32; i <= 32; i++) {
        const s = i / 32;
        point(ctx, center + s * width, height * t, .85, (.12 + .65 * s ** 2) * (1 + sin(i * 11)) * random());
      }
    }
    // Dense dots catch the light at the crown and the scalloped leading edge.
    for (let i = 0; i < radius * 3; i++) {
      const angle = PI * i / (radius * 3);
      const wave = 1 + .034 * sin(5 * angle) + .025 * cos(9 * angle);
      const edgeX = radius * cos(angle) * wave;
      const edgeY = radius * (-.28 * sin(angle) + .045 * cos(4 * angle) + .023 * sin(11 * angle));
      const light = .6 + random() * .4;
      for (let j = 0; j < radius; j++) {
        const t = random();
        const u = t * PI / 2;
        const px = edgeX * sin(u);
        const py = edgeY * sin(u) ** 3 - radius * .72 * cos(u) ** 1.6;
        point(ctx, px + random(), py + random(), .9 + random() * .65,
          light * (.15 + .65 * (1 - t) + .45 * t ** 8) * (1 - .5 * cos(angle)));
      }
    }
    ctx.restore();
  }

  mushroom(middle, 346, 174, 184, -.19, 290, lime);
  mushroom(right, 560, 242, 94, .36, 200, mint);
  mushroom(left, 149, 277, 79, -.38, 162, mint);

  ground.fillStyle = mint;
  for (let row = 0; row < 35; row++) {
    for (let x = 0; x < 680; x += 2.4) {
      const y = 326 + row * 1.8 + 24 * sin(x / 69 + row * .055) - 28 * cos(x / 105 - row * .04);
      point(ground, x, y, 1.1, .58 * Math.min(1, x / 155));
    }
  }
}

export const ChangelogArtwork = memo(function ChangelogArtwork() {
  const root = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const art = root.current;
    if (!art) return;
    drawPrint(art);

    let inView = typeof IntersectionObserver === "undefined";
    const sync = () => setVisible(inView && !document.hidden);
    const observer = inView ? null : new IntersectionObserver(([entry]) => {
      inView = !!entry?.isIntersecting;
      sync();
    });
    observer?.observe(art);
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  return <div className="changelog-art" ref={root} data-playing={visible && !paused}>
    {layers.map(({ name, x, y, width, height }) => <canvas key={name} data-layer={name} aria-hidden="true"
      width={width * 2} height={height * 2} style={{ left: `${x / 680 * 100}%`, top: `${y / 360 * 100}%`, width: `${width / 680 * 100}%` }} />)}
    <IconButton className="changelog-motion" variant="ghost" aria-label={paused ? "Play mushroom animation" : "Pause mushroom animation"}
      onClick={() => setPaused(value => !value)}>
      {paused ? <Play size={16} /> : <Pause size={16} />}
    </IconButton>
  </div>;
});
