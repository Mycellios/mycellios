import { randomUUID } from "node:crypto";
import type { DirectRotationCommand, DirectRotationReport } from "../contracts/direct-rotation.js";
import type { StoredWorker } from "../storage/store.js";
import { createDirectSessionGrant, type DirectSessionGrant } from "../transport/direct-secure-channel.js";

const MAX_LIFETIME_MS = 4 * 60 * 60 * 1_000;
const HANDSHAKE_MS = 10_000;

interface Peers {
  source: { id: string; transport: NonNullable<Executor["directTransport"]> };
  destination: { id: string; transport: NonNullable<Executor["directTransport"]> };
  grant: DirectSessionGrant;
  allowRenewal?: boolean;
  liveSession(id: string): string | null;
  worker(id: string): Promise<StoredWorker | null | undefined>;
  send(id: string, payload: DirectRotationCommand): boolean;
  expire(reason: string): void;
}

type Executor = NonNullable<StoredWorker["capabilities"]["distributedExecutor"]>;
type Candidate = NonNullable<Executor["directTransport"]>["candidates"][number];

interface Replacement {
  grant: DirectSessionGrant;
  started: number;
  candidates: Candidate[];
  step: "offer" | "connect" | "pause" | "switch";
  seen: Set<string>;
  sent: Map<string, number>;
  timeout: NodeJS.Timeout;
}

/** Keep the route and its logical offsets, never extend a physical channel.
 * Only a new one-use grant, a fresh authenticated connection at both ends
 * and matching delivered offsets can establish another lease. */
export class DirectRouteLifetime {
  private readonly endpoints: [string, string];
  private readonly sessions: (string | null)[];
  private readonly lifetimeMs: number;
  private readonly maxBytes: number;
  private readonly renewable: boolean;
  private connectionId: string;
  private expiry?: NodeJS.Timeout;
  private rotation?: NodeJS.Timeout;
  private pending: Replacement | null = null;
  private starting = false;
  private closed = false;
  private nextTry = 0;
  private baseline = [0, 0];
  private deadline = 0;
  private finishedPeer: string | null = null;

  constructor(private readonly peers: Peers) {
    const a = peers.source.transport;
    const b = peers.destination.transport;
    this.endpoints = [peers.source.id, peers.destination.id];
    this.sessions = this.endpoints.map(id => peers.liveSession(id));
    this.renewable = peers.allowRenewal !== false && a.rotation?.protocol === "drain-v1" && b.rotation?.protocol === "drain-v1"
      && a.maxSessions > 1 && b.maxSessions > 1 && this.sessions.every(Boolean);
    this.lifetimeMs = this.renewable
      ? Math.min(MAX_LIFETIME_MS, a.rotation!.maxSessionMs, b.rotation!.maxSessionMs) : MAX_LIFETIME_MS;
    this.maxBytes = Math.min(a.maxSessionBytes, b.maxSessionBytes);
    this.connectionId = peers.grant.connectionId;
  }

  /** Both senders must apply backpressure at the smaller physical budget. */
  get commitOptions(): { renewalBytes?: number } {
    return this.renewable ? { renewalBytes: this.maxBytes } : {};
  }

  start(started = Date.now()): void {
    if (this.closed) return;
    clearTimeout(this.expiry);
    clearTimeout(this.rotation);
    this.deadline = started + this.lifetimeMs;
    this.expiry = setTimeout(() => this.expire("direct_route_lifetime_exceeded"),
      Math.max(1, this.deadline - Date.now())).unref();
    if (this.renewable) this.schedule(started + Math.floor(this.lifetimeMs * 0.75));
  }

  observe(sent: number, received: number): void {
    if (!this.renewable || this.closed || this.finishedPeer || this.starting || this.pending || Date.now() < this.nextTry) return;
    if (Math.max(sent - this.baseline[0]!, received - this.baseline[1]!) >= this.maxBytes * 0.7) {
      void this.begin();
    }
  }

  /** A clean FIN on one side does not authorize cancelling the peer while
   * it is flushing its downstream socket. An abnormal close still stops both. */
  waitingForPeer(id: string): boolean {
    if (this.finishedPeer) return this.finishedPeer === id;
    this.finishedPeer = id;
    clearTimeout(this.rotation);
    clearTimeout(this.pending?.timeout);
    this.pending = null;
    clearTimeout(this.expiry);
    this.expiry = setTimeout(() => this.expire("direct_peer_close_timeout"),
      Math.min(15_000, Math.max(1, this.deadline - Date.now()))).unref();
    return true;
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.expiry);
    clearTimeout(this.rotation);
    clearTimeout(this.pending?.timeout);
    this.pending = null;
  }

  receive(id: string, report: DirectRotationReport): void {
    const pending = this.pending;
    if (!pending || report.streamId !== this.peers.grant.connectionId || !this.endpoints.includes(id)
      || report.connectionId !== this.connectionId || report.nextId !== pending.grant.connectionId) return;
    if (!this.sameSessions() || report.phase === "declined") return this.cancel();
    const [source, destination] = this.endpoints;
    const identity = this.identity(pending);
    if (pending.step === "offer" && id === destination && report.phase === "ready") {
      pending.step = "connect";
      if (!this.peers.send(source, { ...identity, op: "connect", grant: pending.grant,
        candidates: pending.candidates })) this.cancel();
      return;
    }
    if (pending.step === "connect" && report.phase === "connected") {
      pending.seen.add(id);
      if (pending.seen.size !== 2) return;
      pending.step = "pause";
      pending.seen.clear();
      for (const peer of this.endpoints) {
        if (!this.peers.send(peer, { ...identity, op: "pause" })) return this.cancel();
      }
      return;
    }
    if (pending.step === "pause" && report.phase === "paused") {
      if (pending.sent.has(id)) return;
      pending.sent.set(id, report.bytesTx);
      if (pending.sent.size !== 2) return;
      pending.step = "switch";
      for (const peer of this.endpoints) {
        const expectedRx = pending.sent.get(peer === source ? destination : source)!;
        if (!this.peers.send(peer, { ...identity, op: "switch", expectedRx })) return this.cancel();
      }
      return;
    }
    if (pending.step === "switch" && report.phase === "switched") {
      pending.seen.add(id);
      if (pending.seen.size !== 2) return;
      clearTimeout(pending.timeout);
      this.pending = null;
      this.baseline = this.endpoints.map(peer => pending.sent.get(peer)!);
      this.connectionId = pending.grant.connectionId;
      this.start(pending.started);
      for (const peer of this.endpoints) {
        if (!this.peers.send(peer, { ...identity, op: "resume" })) return this.expire("direct_rotation_incomplete");
      }
    }
  }

  private identity(pending: Replacement) {
    return { streamId: this.peers.grant.connectionId, connectionId: this.connectionId, nextId: pending.grant.connectionId };
  }

  private sameSessions(): boolean {
    return this.endpoints.every((id, i) => this.sessions[i] && this.sessions[i] === this.peers.liveSession(id));
  }

  private schedule(at: number): void {
    clearTimeout(this.rotation);
    this.rotation = setTimeout(() => void this.begin(), Math.max(1, at - Date.now())).unref();
  }

  private async begin(): Promise<void> {
    if (this.closed || this.pending || this.starting || !this.renewable) return;
    this.starting = true;
    clearTimeout(this.rotation);
    try {
      const workers = await Promise.all(this.endpoints.map(id => this.peers.worker(id)));
      const original = this.peers.grant;
      if (this.closed || this.finishedPeer) return;
      if (!this.sameSessions() || workers.some((worker, i) => {
        const executor = worker?.capabilities.distributedExecutor;
        const offer = executor?.directTransport;
        return worker?.status !== "online" || executor?.nodeId !== (i ? original.destinationNodeId : original.sourceNodeId)
          || offer?.rotation?.protocol !== "drain-v1" || offer.maxSessions < 2
          || offer.rotation.maxSessionMs < this.lifetimeMs || offer.maxSessionBytes < this.maxBytes;
      })) return this.retry();
      const candidates = workers[1]!.capabilities.distributedExecutor!.directTransport!.candidates;
      if (!candidates.length) return this.retry();
      const started = Date.now();
      const grant = createDirectSessionGrant({
        connectionId: randomUUID(), sourceNodeId: original.sourceNodeId,
        destinationNodeId: original.destinationNodeId, targetPort: original.targetPort,
        expiresAt: started + HANDSHAKE_MS,
      });
      this.pending = {
        step: "offer", grant, candidates, started, seen: new Set(), sent: new Map(),
        timeout: setTimeout(() => this.cancel(), HANDSHAKE_MS).unref(),
      };
      if (!this.peers.send(this.endpoints[1], { ...this.identity(this.pending), op: "offer", grant })) this.cancel();
    } catch {
      this.cancel();
    } finally {
      this.starting = false;
    }
  }

  private retry(): void {
    if (this.closed) return;
    this.nextTry = Date.now() + Math.min(30_000, Math.floor(this.lifetimeMs / 10));
    if (this.nextTry < this.deadline) this.schedule(this.nextTry);
  }

  private cancel(): void {
    const pending = this.pending;
    if (pending) {
      clearTimeout(pending.timeout);
      this.pending = null;
      // Once either side may have switched, replay or fallback is ambiguous.
      if (pending.step === "switch") return this.expire("direct_rotation_incomplete");
      for (const peer of this.endpoints) this.peers.send(peer, { ...this.identity(pending), op: "cancel" });
    }
    this.retry();
  }

  private expire(reason: string): void {
    if (this.closed) return;
    this.close();
    this.peers.expire(reason);
  }
}
