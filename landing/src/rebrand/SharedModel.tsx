import { lazy, Suspense, useCallback, useEffect, useState } from "react";

const still = <img alt="" src="/assets/landing/engine-devices/world.webp"/>;
const World = lazy(() => import("./engine-motion").catch(() => ({ default: () => still })));

export default function SharedModel({ seconds, visible }: { seconds: number; visible: boolean }) {
  const [mounted, setMounted] = useState(false);
  const [failed, setFailed] = useState(false);
  const fail = useCallback(() => setFailed(true), []);
  useEffect(() => {
    if (visible) setMounted(true);
  }, [visible]);

  if (!mounted || failed) return still;
  return <Suspense fallback={still}>
    <World seconds={seconds} visible={visible} fail={fail}/>
  </Suspense>;
}
