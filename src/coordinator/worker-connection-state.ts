import type WebSocket from "ws";
import type { StoredWorker } from "../storage/store.js";
import { parseWorkerEnvelope } from "../contracts/worker-protocol.js";

export interface AuthorizedWorkerSession {
  workerId: string;
  identityKind: "device" | "cell";
  identityId: string;
  credentialFingerprint: string;
  generation: number | null;
}

export interface ConnectionState {
  socket: WebSocket;
  workerId: string | null;
  authorizedWorkerId?: string | null;
  authorizedSession?: AuthorizedWorkerSession | null;
  recoveryDenied?: boolean;
  ready: boolean;
  /** Last validated heartbeat. A live socket can still decline new work. */
  draining?: boolean;
  closed?: boolean;
  helloTimer: NodeJS.Timeout;
  pending: boolean;
  messageWindowStartedAt: number;
  messagesInWindow: number;
  sessionId: string;
  /** Client address of the socket, for chunk dispersion by network. */
  networkAddress?: string | null;
  /** Coarse ISO country from the edge (Cloudflare), shown publicly instead of a city or address. */
  country?: string | null;
  /** X25519 key this connection announced for sealed lease offers. */
  sealingPublicKey?: string | null;
}


export interface WorkerDisconnectDetails { recoverable: boolean; nodeId?: string; }

export function connectionIsReady(state: ConnectionState | undefined): state is ConnectionState {
  return state?.ready === true && !state.closed && state.socket.readyState === state.socket.OPEN;
}
export function connectedWorkerIdentifiers(connections: ReadonlyMap<string, ConnectionState>): ReadonlySet<string> {
  return new Set([...connections].filter(([, state]) => connectionIsReady(state)).map(([id]) => id));
}
export async function authenticatedConnectionAuthority(connections: ReadonlyMap<string, ConnectionState>, workerId: string,
  check?: (session: AuthorizedWorkerSession) => boolean | Promise<boolean>): Promise<AuthorizedWorkerSession | null> {
  const state = connections.get(workerId), session = state?.authorizedSession;
  try {
    if (!connectionIsReady(state) || !session) return null;
    if (check && !(await check(session))) return null;
    return connections.get(workerId) === state && connectionIsReady(state) && state.authorizedSession === session ? { ...session } : null;
  } catch { return null; }
}

const WORKER_HEARTBEAT_GRACE_MS = 10_000;

export function workerConnectionIsHeartbeatStale(
  worker: Pick<StoredWorker, "status" | "lastSeenAt"> | null,
  now = Date.now(),
  lastValidatedHeartbeatAt?: number,
): boolean {
  if (!worker) return true;
  if (lastValidatedHeartbeatAt !== undefined && Number.isFinite(lastValidatedHeartbeatAt)
    && lastValidatedHeartbeatAt <= now && now - lastValidatedHeartbeatAt <= WORKER_HEARTBEAT_GRACE_MS) return false;
  if (worker.status !== "suspect" && worker.status !== "offline") return false;
  return worker.lastSeenAt < now - WORKER_HEARTBEAT_GRACE_MS;
}

export function workerHeartbeatArrival(
  state: ConnectionState,
  raw: string,
  current: ConnectionState | undefined,
  now = Date.now(),
): number | undefined {
  if (!connectionIsReady(state) || !state.workerId || current !== state
    || Buffer.byteLength(raw, "utf8") > 2_200_000 || !raw.includes('"worker.heartbeat"')) return;
  try {
    const envelope = parseWorkerEnvelope(JSON.parse(raw));
    if (envelope?.type === "worker.heartbeat" && envelope.workerId === state.workerId) return now;
  } catch { /* Invalid frames never extend an authenticated worker's liveness. */ }
}

/**
 * Start-first release handoff: asks connected workers outside `busy` (and outside relayed
 * runtime streams, unless `all`) to reconnect with close code 1012; the ingress routes them
 * to the new coordinator. `released` marks them so the hub leaves their row online: the
 * next heartbeat reaches the new instance and a missed one still ages it out.
 */
export function releaseConnectionsForHandoff(
  connections: Iterable<ConnectionState>,
  streams: Iterable<{ sourceWorkerId: string | null; destinationWorkerId: string }>,
  released: WeakSet<ConnectionState>,
  busy: ReadonlySet<string>,
  all: boolean,
): number {
  const relayed = new Set<string>();
  if (!all) {
    for (const stream of streams) {
      if (stream.sourceWorkerId) relayed.add(stream.sourceWorkerId);
      relayed.add(stream.destinationWorkerId);
    }
  }
  let count = 0;
  for (const state of [...connections]) {
    if (released.has(state)) continue;
    if (!all && state.workerId && (busy.has(state.workerId) || relayed.has(state.workerId))) continue;
    released.add(state);
    count += 1;
    try { state.socket.close(1012, "coordinator draining"); } catch { /* already closing */ }
  }
  return count;
}
export { edgeCountry } from "./worker-edge-country.js";
