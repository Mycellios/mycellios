import { useLayoutEffect, useRef } from "react";
import ModelDevices from "./ModelDevices";
import { prepareEngine } from "./engine-motion";

type Props = {
  onReady: (player: ReturnType<typeof prepareEngine>) => void;
  onStage: (index: number) => void;
};

export default function SharedModel({ onReady, onStage }: Props) {
  const scene = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const player = prepareEngine(scene.current!, onStage);
    onReady(player);
    return () => player.destroy();
  }, [onReady, onStage]);

  return <div ref={scene} className="engine-devices-scene" role="img"
    aria-label="A question from a phone reaches a laptop GPU and a PC CPU. The laptop runs layers 0–13 and the PC runs layers 14–27. Their results return to the phone as a single reply.">
    <ModelDevices />
  </div>;
}
