import { useRef, useState } from "react";
import { ChevronsLeftRight } from "lucide-react";
import { Input, Text } from "../ui/primitives";
import "./mycelium-print.css";

// Render a single two-ink impression at a bounded resolution. Only the CSS
// clipping edge moves during a drag, including on devices without WebGL.
function print(canvas: HTMLCanvasElement, image: HTMLImageElement) {
  const context = canvas.getContext("2d");
  if (!context) return false;
  const { width, height } = canvas;
  context.drawImage(image, 0, 0, width, height);
  const frame = context.getImageData(0, 0, width, height);
  const pixels = frame.data;
  const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (!pixels[i + 3]) continue;
      const light = .299 * pixels[i]! + .587 * pixels[i + 1]! + .114 * pixels[i + 2]!;
      const paper = light > (bayer[(y % 4) * 4 + x % 4]! + .5) * 16;
      pixels[i] = paper ? 252 : 23;
      pixels[i + 1] = paper ? 251 : 48;
      pixels[i + 2] = paper ? 249 : 35;
    }
  }
  context.putImageData(frame, 0, 0);
  return true;
}

export default function MyceliumPrint() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [position, setPosition] = useState(62);
  const [ready, setReady] = useState(false);
  return <figure className="mycelium-print">
    <div className="mycelium-space" style={{ ["--reveal" as string]: position + "%" }}>
      <canvas ref={canvas} width="1200" height="511" aria-hidden="true" />
      <img src="/assets/landing/mycelium-bridge.webp" width="1922" height="818" loading="lazy"
        alt="A vision of phones, laptops, servers and desktop computers connected by golden mycelium."
        style={ready ? { clipPath: "inset(0 calc(100% - var(--reveal)) 0 0)" } : undefined}
        onLoad={event => {
          if (canvas.current) setReady(print(canvas.current, event.currentTarget));
        }} />
      {ready && <>
        <span className="mycelium-handle" aria-hidden="true"><ChevronsLeftRight size={22} /></span>
        <Input type="range" min={0} max={100} value={position} aria-label="Reveal the network in color"
          aria-valuetext={`${position}% in color`} onChange={event => setPosition(event.currentTarget.valueAsNumber)} />
      </>}
    </div>
    <figcaption>
      <Text as="span">Network concept</Text>
      {ready && <Text as="span">Drag to reveal the colors</Text>}
    </figcaption>
  </figure>;
}
