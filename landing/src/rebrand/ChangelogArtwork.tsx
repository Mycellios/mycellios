import { memo, useEffect, useRef } from "react";

// A fixed-size stipple print. Draw once, independent of the number of releases
// and of scroll position. The same seed keeps the spore field stable on reload.
function drawPrint(ctx: CanvasRenderingContext2D) {
  let seed = 119;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const { PI, sin, cos } = Math;
  const paper = "#102b24";
  const lime = "#d6ff94";
  const mint = "#8ce3bb";
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, 680, 360);
  function point(x: number, y: number, size: number, light: number) {
    ctx.globalAlpha = Math.min(1, light);
    ctx.fillRect(x, y, size, size);
  }

  ctx.fillStyle = mint;
  for (let x = 20; x < 680; x += 16) {
    for (let y = 4; y < 360; y += 16) point(x, y, 1.2, .23 * Math.min(1, x / 150, y / 52));
  }
  for (let i = 0; i < 2200; i++) {
    const x = random() * 680;
    const y = random() * 360;
    point(x, y, .6 + random() ** 8 * 2, random() * .8 * Math.min(1, x / 210, y / 52));
  }

  function mushroom(x: number, y: number, radius: number, tilt: number, height: number, color: string) {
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
        point(edgeX * t, edgeY * t - radius * .24 * sin(t * PI), .95, light * (.15 + .8 * t));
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
        point(center + s * width, height * t, .85, (.12 + .65 * s ** 2) * (1 + sin(i * 11)) * random());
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
        point(px + random(), py + random(), .9 + random() * .65,
          light * (.15 + .65 * (1 - t) + .45 * t ** 8) * (1 - .5 * cos(angle)));
      }
    }
    ctx.restore();
  }

  mushroom(346, 174, 184, -.19, 290, lime);
  mushroom(560, 242, 94, .36, 200, mint);
  mushroom(149, 277, 79, -.38, 162, mint);

  ctx.fillStyle = mint;
  for (let row = 0; row < 35; row++) {
    for (let x = 0; x < 680; x += 2.4) {
      const y = 326 + row * 1.8 + 24 * sin(x / 69 + row * .055) - 28 * cos(x / 105 - row * .04);
      point(x, y, 1.1, .58 * Math.min(1, x / 155));
    }
  }
}

export const ChangelogArtwork = memo(function ChangelogArtwork() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    drawPrint(ctx);
  }, []);
  return <canvas ref={canvas} width="1360" height="720" className="changelog-art" aria-hidden="true" />;
});
