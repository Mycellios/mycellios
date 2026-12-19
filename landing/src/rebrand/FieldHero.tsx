import { useEffect, useRef, type ReactNode } from "react";
import { makeRandom } from "./seeded-random";
import "./field-hero.css";

type Motif = "book" | "rings" | "chip" | "credits" | "bloom" | "links" | "spore" | "download" | "signal";

// A two-ink print. Trace the contours once, then move the printed layer in CSS.
// The dimensions and point counts stay fixed even on high-DPI displays.
function print(ctx: CanvasRenderingContext2D, motif: Motif) {
  const { sin, cos, PI } = Math;
  const tau = 2 * PI;
  const random = makeRandom(72);
  const lime = "#d7ff90", jade = "#78e7c5", gold = "#ffd48b";
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  ctx.clearRect(0, 0, 600, 360);
  function dot(x: number, y: number, light: number, size = 1.25) {
    ctx.globalAlpha = Math.min(1, light);
    ctx.fillRect(x, y, size, size);
  }
  ctx.fillStyle = jade;
  for (let i = 0; i < 1550; i++) dot(random() * 600, random() * 360, random() * .58, .65 + random() ** 7 * 1.7);
  for (let i = 0; i < 600; i += 16) for (let j = 0; j < 360; j += 16) dot(i, j, .18);

  // Fan the leaves from a shared spine, with the outer corners turning upwards.
  if (motif === "book") {
    for (const side of [-1, 1]) {
      for (let page = 0; page <= 24; page++) {
        const turn = (page / 24) ** 2;
        ctx.fillStyle = page < 12 ? jade : lime;
        for (let i = 0; i < 300; i++) {
          const t = i / 300;
          const x = 310 + side * (216 - 90 * turn) * t;
          const y = 303 - (45 + 88 * turn) * t - 43 * sin(t * PI) - turn * 15 * sin(t * tau);
          for (let j = 0; j <= 90; j++) {
            const v = j / 90;
            const edge = i === 0 || i === 299 || j === 0 || j === 90;
            if (edge || page === 24 || random() < .024)
              dot(x + v * (22 - side * t * 46), y - v * (139 - t * 17), edge ? .84 : .12 + random() * .46, edge ? 1.5 : 1.1);
          }
        }
      }
    }
  } else if (motif === "rings" || motif === "links") {
    // Two distinct toroidal meshes, interwoven at the intersection.
    for (const side of [-1, 1]) {
      ctx.fillStyle = side === 1 ? jade : lime;
      for (let rib = 0; rib < 104; rib++) {
        const a = tau * rib / 104;
        for (let j = 0; j < 430; j++) {
          const t = tau * j / 430;
          const twist = a + t * (motif === "links" ? 4 : 1);
          const radius = 110 + 36 * cos(twist) + (motif === "links" ? 16 * sin(t * 3) : 0);
          const x = radius * cos(t), y = radius * sin(t);
          dot(309 + side * 83 + x * .8 - side * y * .25 + 27 * sin(twist),
            180 + y * .88 + side * x * .31, .22 + .56 * (.5 + .5 * cos(a - t)), 1.45);
        }
      }
    }
  } else if (motif === "spore") {
    // Golden-angle seed head surrounded by thin, tilted orbits.
    for (let i = 0; i < 4200; i++) {
      const angle = i * PI * (3 - Math.sqrt(5)), r = Math.sqrt(i / 4200);
      ctx.fillStyle = i % 13 === 0 ? lime : gold;
      dot(308 + cos(angle) * r * 139, 178 + sin(angle) * r * 139, 1 - r * .45, 4.1 - 2 * r);
    }
    for (let i = 0; i < 25; i++) {
      ctx.fillStyle = i % 2 ? lime : gold;
      for (let j = 0; j < 800; j++) {
        const t = tau * j / 800;
        if (sin(t) < 0 && Math.abs(cos(t)) < .58) continue;
        dot(310 + (170 + 3 * i) * cos(t), 180 + (50 + 1.6 * i) * sin(t) - 80 * cos(t), .68);
      }
    }
  } else if (motif === "bloom") {
    const petals = 6;
    for (let i = 0; i < 240; i++) {
      ctx.fillStyle = i % 3 ? gold : lime;
      const start = tau * i / 240;
      for (let j = 0; j < 280; j++) {
        const t = j / 280, angle = start + t * .98;
        const r = (28 + 128 * t) * (1 + .26 * cos(start * petals) * sin(t * 2.5));
        dot(310 + 1.27 * r * cos(angle), 178 + .91 * r * sin(angle), .22 + .64 * t, 1.4);
      }
    }
  } else if (motif === "signal") {
    for (let i = 0; i < 64; i++) {
      ctx.fillStyle = i < 32 ? jade : lime;
      for (let x = 0; x < 600; x += 2) {
        const t = x / 600;
        dot(x, 180 + sin(t * 10 + i * .065) * (30 + 105 * sin(t * PI)), .2 + .7 * sin(t * PI), 2);
      }
    }
  } else if (motif === "download") {
    // Folded ribbons point to the platform picker.
    for (let band = 0; band < 3; band++) {
      ctx.fillStyle = band === 2 ? lime : jade;
      for (let i = 0; i < 50; i++) {
        for (let j = -175; j <= 175; j++) {
          const t = j / 175;
          dot(305 + j, 133 + band * 71 + i * 1.15 - 102 * Math.abs(t) + 10 * sin(6 * t + i / 12), .35 + .6 * (i / 50), 1.22);
        }
      }
    }
  } else {
    // Stacked elliptical Credit tokens or isometric layers of a device.
    const round = motif === "credits";
    const layers = round ? 3 : 4;
    // Evenly sample the rounded corners, including the sides parallel to an axis.
    const contour = Array.from({ length: 630 }, (_, j) => {
      const a = tau * j / 630;
      const x = cos(a), y = sin(a);
      const scale = round ? 1 : (x ** 10 + y ** 10) ** (-1 / 10);
      return { x: x * scale, y: y * scale };
    });
    for (let layer = 0; layer < layers; layer++) {
      ctx.fillStyle = round ? gold : layer === layers - 1 ? lime : jade;
      const cy = 252 - layer * (layers === 4 ? 47 : 69);
      for (let row = 0; row < 66; row++) {
        const r = row < 15 ? 1 : 1 - (row - 15) / 54;
        const h = Math.max(0, 15 - row) * 1.45;
        for (const { x, y } of contour) {
          dot(310 + r * (round ? x * 168 : (x - y) * 106),
            cy + h + r * (round ? y * 60 : (x + y) * 42), row <= 15 ? .72 : .2 + .42 * r, 1.35);
        }
      }
    }
  }
}

export function FieldPrint({ motif }: { motif: Motif }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const draw = () => {
      const ctx = canvas.getContext("2d");
      if (ctx) print(ctx, motif);
    };
    if (typeof IntersectionObserver === "undefined") return draw();
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        draw();
        canvas.dataset.ready = "true";
      }
    }, { rootMargin: "180px" });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [motif]);
  return <canvas className="field-print" width="1200" height="720" data-motif={motif} ref={ref} aria-hidden="true" />;
}

export function FieldHero({ motif, children }: { motif: Motif; children: ReactNode }) {
  return <div className="field-hero" data-print={motif}>
    <div className="field-copy">{children}</div>
    <FieldPrint motif={motif} />
  </div>;
}
