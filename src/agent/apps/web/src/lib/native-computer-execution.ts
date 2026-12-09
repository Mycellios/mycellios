import { t } from "@lingui/core/macro";
import type { RakazoDesktop } from "@rakazo/contracts";

type Computer = NonNullable<RakazoDesktop["computer"]>;
type Fetch = typeof globalThis.fetch;

/** A Desktop turn must obtain its native execution binding before the API can start it. */
export function nativeComputerFetch(
  send: Fetch,
  computer: Computer,
  origin: string,
  basePath: string,
  admit = nativeComputerAdmission(computer),
): Fetch {
  const prefix = basePath.replace(/\/$/, "");
  return async (input, init) => {
    const request = new Request(input instanceof Request ? input.clone() : input, init);
    request.signal.throwIfAborted();
    const url = new URL(request.url);
    if (
      request.method === "POST" &&
      url.origin === origin &&
      url.pathname === `${prefix}/rpc/threads/send` &&
      computer.connect &&
      computer.connected &&
      computer.projectAvailable
    ) {
      // Invalid RPC input remains the API's responsibility. Never consume the original body.
      const payload = await request
        .clone()
        .json()
        .catch(() => null);
      const botId = payload?.json?.botId;
      if (typeof botId === "string" && botId.length > 0 && botId.length <= 256) {
        try {
          await admit(botId);
        } catch (error) {
          if (!(error instanceof NativeComputerSessionError)) throw error;
          // No message was submitted. Let the normal RPC 401 path recheck the
          // session and selected Space; never retry a send or relax native consent.
          return Response.json(
            { json: { defined: false, code: "UNAUTHORIZED", status: 401, message: error.message } },
            { status: 401 },
          );
        }
        request.signal.throwIfAborted();
      }
    }
    return send(input, init);
  };
}

/** Account/session checks stay in native main; these promises only serialize admission. */
export function nativeComputerAdmission(
  computer: Computer,
  prepareWorkspace: (botId: string) => Promise<void> = async () => undefined,
) {
  const connecting = new Map<string, Promise<void>>();
  let admission: Promise<void> = Promise.resolve();
  return (botId: string): Promise<void> => {
    let pending = connecting.get(botId);
    if (!pending) {
      pending = admission.then(async () => {
        if (!(await computer.projectAvailable?.()))
          throw new Error("Local computer access is unavailable. Reconnect Desktop first.");
        if (!(await computer.requestAccess()))
          throw new Error("Local computer access was not allowed. The message was not sent.");
        await computer.connect!(botId);
        await prepareWorkspace(botId);
        if (!(await computer.connected!(botId)))
          throw new Error("The local computer is disconnected. The message was not sent.");
      }).catch((error: unknown) => { throw nativeComputerError(error); });
      admission = pending.catch(() => undefined);
      pending = pending.finally(() => connecting.delete(botId));
      connecting.set(botId, pending);
    }
    return pending;
  };
}

class NativeComputerSessionError extends Error {}

/** Decode only native-owned failures, not arbitrary server text or Electron internals. */
function nativeComputerError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const message = error.message.replace(
    /^Error invoking remote method 'desktop\.computer\.(?:requestAccess|connect)': (?:Error: )?/,
    "",
  );
  const status = /^MYCELLIOS_DESKTOP_RELAY_HTTP_(\d{3})$/.exec(message)?.[1];
  if (status === "401")
    return new NativeComputerSessionError(t`Sign in again to connect this computer. Your message was not sent.`);
  if (status === "403")
    return new Error(t`Desktop access was refused. Check your account and computer permissions. Your message was not sent.`);
  if (status === "404")
    return new Error(t`This server cannot connect Desktop. Check the server address and Desktop relay configuration.`);
  if (status || message === "Desktop connection is unavailable. Sign in again or reconnect the project.")
    return new Error(t`Could not connect Desktop. Check your connection and try again. Your message was not sent.`);
  return error;
}
