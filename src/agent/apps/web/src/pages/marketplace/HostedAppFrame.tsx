import { Trans } from "@lingui/react/macro";
import type { HostedWebCard } from "@mycellios/contracts";
import { useEffect, useRef, useState } from "react";
import { appPath } from "../../lib/app-path";
import { useQueryUserId } from "../../lib/query";
import type { createSpaceRpc } from "../../lib/rpc";
import { useAppStorageBridge } from "./app-storage-bridge";
import { useHostedAppConsent } from "./hosted-app-consent";
import { hostedFrameAttributes, publishedWebPath } from "./hosted-web-files";

type WebsClient = Pick<
  ReturnType<typeof createSpaceRpc>["webs"],
  "data" | "files" | "viewer" | "profiles" | "open"
>;

/**
 * Where the frame loads the app from. Public apps (and servers from before sharing, which send
 * no role) keep their public URL; every other app gets a short-lived address bound to this
 * viewer, which the server checks again for each file. Neither carries a session.
 */
function useFrameSource(
  site: Pick<HostedWebCard, "id" | "slug" | "role" | "visibility">,
  client: WebsClient,
) {
  const shared = site.role !== undefined && site.visibility !== "public";
  const [source, setSource] = useState<{ path: string } | "loading" | "failed">(
    shared ? "loading" : { path: publishedWebPath(site.slug) },
  );
  const latest = useRef(client);
  latest.current = client;
  useEffect(() => {
    if (!shared) {
      setSource({ path: publishedWebPath(site.slug) });
      return;
    }
    let active = true;
    setSource("loading");
    latest.current
      .open({ id: site.id })
      .then((opened) => {
        if (active) setSource({ path: appPath(opened.path) });
      })
      .catch(() => {
        if (active) setSource("failed");
      });
    return () => {
      active = false;
    };
  }, [shared, site.id, site.slug]);
  return source;
}

/**
 * The published revision of one app in its opaque sandbox, with the host capability bridge
 * and its consent prompt. Shared by the Hifa Store page and the chrome-free run route, so
 * both answer exactly the iframe they render and grant only the frozen revision's rights.
 */
export function HostedAppFrame({
  site,
  client,
  className = "hw-site-frame",
}: {
  site: Pick<HostedWebCard, "id" | "slug" | "title" | "capabilities" | "role" | "visibility">;
  client: WebsClient;
  className?: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const userId = useQueryUserId();
  const capabilities = site.capabilities ?? [];
  const { consent, dialog } = useHostedAppConsent(site.id, userId, site.title);
  const source = useFrameSource(site, client);
  useAppStorageBridge(
    frame,
    {
      id: site.id,
      preview: false,
      storage: capabilities.includes("storage"),
      files: capabilities.includes("files"),
      downloads: capabilities.includes("downloads"),
      user: capabilities.includes("user"),
    },
    client,
    consent,
  );
  if (source === "failed")
    return (
      <p className={className} role="alert">
        <Trans>The app could not be opened. You may no longer have access to it.</Trans>
      </p>
    );
  return (
    <>
      {/* Mounted from the start so the bridge sees this frame's loads; empty until ready. */}
      <iframe
        ref={frame}
        className={className}
        title={site.title}
        src={source === "loading" ? undefined : source.path}
        {...hostedFrameAttributes(capabilities)}
        referrerPolicy="no-referrer"
      />
      {dialog}
    </>
  );
}
