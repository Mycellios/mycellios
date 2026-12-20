// The three island silhouettes share the original 1200px illustration as a texture.
const outlines = [
  "M252 269 Q263 239 306 231 L304 199 331 198 327 169 350 158 348 132 391 123 442 159 473 177 C448 65 580 10 648 19 C769 24 833 174 764 207 L810 212 829 183 862 214 862 240 Q903 248 911 272 L908 299 598 415 255 298Z",
  "M215 580 Q249 540 312 530 L289 495 343 492 Q390 429 448 441 L382 496 444 474 522 500 523 482 597 451 672 483 675 501 751 479 800 496 734 444 Q798 429 844 502 L904 496 865 535 Q935 539 975 579 L972 608 598 745 216 606Z",
  "M139 903 L185 859 209 818 231 817 256 794 292 801 307 763 365 784 368 757 399 746 432 759 433 795 475 786 545 767 554 796 615 787 657 799 663 772 721 790 761 794 761 760 801 747 836 758 837 806 881 791 903 833 941 817 970 858 1043 902 1038 931 598 1131 142 931Z",
];

type Point = [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
function sample(points: Point[], progress: number): Point {
  const position = Math.max(0, Math.min(1, progress)) * (points.length - 1);
  const i = Math.min(Math.floor(position), points.length - 2);
  const [x, y] = points[i]!, [u, v] = points[i + 1]!;
  return [mix(x, u, position - i), mix(y, v, position - i)];
}

export async function prepareEngine(canvas: HTMLCanvasElement, artwork: HTMLImageElement, onStage: (index: number) => void) {
  const forest = new Image();
  forest.src = "/assets/landing/engine-forest.webp";
  await Promise.all([forest.decode(), artwork.decode()]);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  const masks = outlines.map(path => new Path2D(path));
  const clock = { time: 0, last: 0, frame: 0, stage: -1 };
  const size = Math.min(1200, Math.max(640, Math.ceil(artwork.clientWidth * Math.min(devicePixelRatio, 2))));
  canvas.width = canvas.height = size;

  function paint(c: CanvasRenderingContext2D, t: number) {
    const stage = t < 4 ? 0 : t < 8 ? 1 : 2;
    if (stage !== clock.stage) { clock.stage = stage; onStage(stage); }
    const reply = t >= 10;
    const leg = reply ? "reply" : t >= 8 ? "compute" : "request";
    if (canvas.dataset.leg !== leg) canvas.dataset.leg = leg;
    const color = reply ? "#71ffce" : "#ffca52";
    const phase = t * Math.PI / 4;
    const offsets: Point[] = [
      [18 * Math.sin(phase), -20 - 23 * Math.cos(phase)],
      [-24 * Math.sin(phase), 28 * Math.cos(phase - 1.4)],
      [14 * Math.sin(phase + 1), 29 + 26 * Math.cos(phase)],
    ];
    // Rigid islands move independently. Both ends of each filament follow their sockets.
    const at = (layer: number, x: number, y: number): Point => {
      const [dx, dy] = offsets[layer]!;
      return [600 + (x - 600) * .91 + dx, 600 + (y - 600) * .91 + dy];
    };
    c.setTransform(size / 1200, 0, 0, size / 1200, 0, 0);
    c.drawImage(forest, 0, 0, 1200, 1200);
    c.lineCap = "round";
    for (let i = 2; i >= 0; i--) {
      c.save();
      c.translate(...at(i, 0, 0));
      c.scale(.91, .91);
      c.clip(masks[i]!);
      c.drawImage(artwork, 0, 0, 1200, 1200);
      c.restore();
      if (i === 0) break;
      for (const side of [-1, 1]) {
        for (let k = 1; k <= 4; k++) {
          const [x, y] = at(i - 1, 598 + side * k * 15, (i === 1 ? 394 : 724) - 5 * k);
          const [u, v] = at(i, 598 + side * k * (i === 1 ? 39 : 43), (i === 1 ? 492 : 793) + k * 4);
          c.beginPath();
          c.moveTo(x, y);
          c.bezierCurveTo(x, y + 74, u, v - 60, u, v);
          c.strokeStyle = "#ffac3844"; c.lineWidth = 10; c.stroke();
          c.strokeStyle = "#ffd382"; c.lineWidth = 2; c.stroke();
        }
      }
    }
    const laptop = at(0, 508, 282), cube = at(1, 597, 519), node = at(2, 599, 900);
    const first = [laptop, at(0, 548, 356), at(0, 596, 395), at(1, 597, 455), cube];
    const second = [cube, at(1, 598, 613), at(1, 598, 722), at(2, 598, 794), node];
    const path = reply ? [...first.slice(0, -1), ...second].reverse() : stage === 0 ? first : second;
    const progress = reply ? (t - 10) / 5 : stage === 0 ? t / 4 : (t - 4) / 4;
    const [x, y] = sample(path, progress);
    if (leg === "compute") {
      const pulse = (t - 8) % 1;
      c.beginPath();
      c.ellipse(...node, pulse * 395, pulse * 145, 0, 0, Math.PI * 2);
      c.strokeStyle = "#fff5ad"; c.lineWidth = 6;
      c.globalAlpha = 1 - pulse; c.stroke(); c.globalAlpha = 1;
    }
    const dot = (point: Point, r: number, fill: string) => {
      c.beginPath(); c.arc(...point, r, 0, Math.PI * 2); c.fillStyle = fill; c.fill();
    };
    for (let k = 14; k > 0; k--) {
      dot(sample(path, progress - k * (reply ? .012 : .02)), 15 - k, color);
    }
    dot([x, y], 46 + 7 * Math.sin(phase * 6), color + "44");
    dot([x, y], 30, "#102d2c"); dot([x, y], 25, color); dot([x, y], 15, "#fffef4");

    // Keep the direction legible even where the packet crosses bright gold circuitry.
    c.beginPath(); c.moveTo(270, y); c.lineTo(x - 34, y);
    c.setLineDash([7, 10]); c.lineWidth = 4; c.strokeStyle = color; c.stroke(); c.setLineDash([]);
    c.fillStyle = color; c.beginPath(); c.roundRect(28, y - 36, 246, 72, 36); c.fill();
    c.fillStyle = "#092929"; c.textAlign = "center"; c.textBaseline = "middle";
    c.font = '600 37px "Geist Variable", sans-serif';
    c.fillText(reply ? "↑ Reply" : t >= 8 ? "Thinking" : "↓ Request", 151, y);
    [at(0, 904, 272), at(1, 969, 581), at(2, 1035, 904)].forEach(([a, b], i) => {
      const pin = [186, 505, 906][i]!;
      c.beginPath(); c.moveTo(a, b); c.lineTo(1040, b); c.lineTo(1040, pin); c.lineTo(1092, pin);
      c.strokeStyle = i === stage ? "#ffe19b" : "#fff8dc99"; c.lineWidth = 3; c.stroke();
    });
  }

  function tick(now: number) {
    if (clock.last && now - clock.last < 30) {
      clock.frame = requestAnimationFrame(tick);
      return;
    }
    if (clock.last) clock.time = (clock.time + Math.min(now - clock.last, 100) / 1000) % 16;
    clock.last = now;
    paint(ctx!, clock.time);
    clock.frame = requestAnimationFrame(tick);
  }
  return {
    play() { if (!clock.frame) clock.frame = requestAnimationFrame(tick); },
    pause() { cancelAnimationFrame(clock.frame); clock.frame = clock.last = 0; },
    seek(index: number) { clock.time = index * 4; paint(ctx, clock.time); },
  };
}
