import { lazy, Suspense, type ComponentProps } from "react";
import { PanelLoading } from "./ui/patterns";

const DownloadsPage = lazy(() => import("./Downloads").then((module) => ({ default: module.DownloadsPage })));

export function DeferredDownloads(props: ComponentProps<typeof DownloadsPage>) {
  return <Suspense fallback={<PanelLoading />}>
    <DownloadsPage {...props} />
  </Suspense>;
}
