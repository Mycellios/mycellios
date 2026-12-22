import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { directRotationCommand, directRotationReport, type DirectRotationCommand } from "../src/contracts/direct-rotation.js";
import { DirectRouteLifetime } from "../src/coordinator/direct-route-lifetime.js";
import type { StoredWorker } from "../src/storage/store.js";
import { createDirectSessionGrant } from "../src/transport/direct-secure-channel.js";

const hour = 3_600_000;
const limit = 512 * 1024 ** 2;
type Peers = ConstructorParameters<typeof DirectRouteLifetime>[0];

function fixture(legacy = false, allowRenewal = true) {
  const transport: Peers["source"]["transport"] = {
    protocol: "mycellios-direct/1", commitAck: "destination-v1",
    maxSessionBytes: limit, maxSessions: 4,
    rotation: { protocol: "drain-v1", maxSessionMs: 4 * hour },
    candidates: [{ host: "127.0.0.1", port: 12000, scope: "lan" }],
  };
  const sent: Array<{ id: string; command: DirectRotationCommand }> = [];
  const sessions = new Map([["a", "session-a"], ["b", "session-b"]]);
  const grant = createDirectSessionGrant({
    connectionId: "logical", sourceNodeId: "node-a", destinationNodeId: "node-b",
    targetPort: 4150, expiresAt: Date.now() + 10_000,
  });
  const expire = vi.fn();
  const route = new DirectRouteLifetime({
    grant, allowRenewal, source: { id: "a", transport },
    destination: { id: "b", transport: legacy ? { ...transport, rotation: undefined } : transport },
    liveSession: id => sessions.get(id) ?? null,
    worker: async id => ({
      id, status: "online",
      capabilities: { distributedExecutor: { nodeId: "node-" + id, directTransport: transport } },
    } as unknown as StoredWorker),
    send: (id, command) => {
      sent.push({ id, command: directRotationCommand.parse(command) });
      return true;
    },
    expire,
  });
  route.start();
  function negotiation() {
    const offer = sent.at(-1);
    if (offer?.id !== "b" || offer.command.op !== "offer") throw new Error("expected_new_offer");
    const { streamId, connectionId, nextId } = offer.command;
    const reply = (id: string, phase: string, bytesTx?: number) => route.receive(id, directRotationReport.parse({
      streamId, connectionId, nextId, phase, ...(bytesTx === undefined ? {} : { bytesTx }),
    }));
    function drain(bytesA: number, bytesB: number) {
      reply("b", "ready");
      expect(sent.at(-1)).toMatchObject({ id: "a", command: { op: "connect", nextId } });
      reply("a", "connected");
      reply("a", "connected");
      expect(sent.at(-1)?.command.op).toBe("connect");
      reply("b", "connected");
      expect(sent.slice(-2).map(e => e.command.op)).toEqual(["pause", "pause"]);
      reply("b", "paused", bytesB);
      reply("a", "paused", bytesA);
      expect(sent.slice(-2)).toMatchObject([
        { id: "a", command: { op: "switch", expectedRx: bytesB } },
        { id: "b", command: { op: "switch", expectedRx: bytesA } },
      ]);
    }
    return { offer: offer.command, reply, drain };
  }
  return { route, sent, sessions, expire, negotiation };
}

beforeEach(() => { vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) }); });
afterEach(() => { vi.useRealTimers(); });

describe("direct route lifetime", () => {
  it("renews an idle route for twelve simulated hours with independent grants and the same endpoints", async () => {
    const { route, sent, expire, negotiation } = fixture();
    let current = "logical";
    const ids = new Set<string>();
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(3 * hour);
      const { offer, drain, reply } = negotiation();
      expect(offer).toMatchObject({
        streamId: "logical", connectionId: current,
        grant: { connectionId: offer.nextId, sourceNodeId: "node-a", destinationNodeId: "node-b", targetPort: 4150 },
      });
      ids.add(offer.nextId);
      current = offer.nextId;
      drain(23, 31);
      reply("b", "switched");
      reply("a", "switched");
      expect(sent.slice(-2).map(e => e.command.op)).toEqual(["resume", "resume"]);
      reply("b", "declined");
    }
    expect(ids.size).toBe(4);
    expect(expire).not.toHaveBeenCalled();
    route.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("counts bytes per channel and direction and preserves the deadline following a declined replacement", async () => {
    const { route, sent, expire, negotiation } = fixture();
    route.observe(limit / 2, limit / 2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(0);
    route.observe(limit / 2, limit * 0.75);
    await vi.advanceTimersByTimeAsync(1);
    const one = negotiation();
    one.drain(limit / 2, limit * 0.75);
    one.reply("a", "switched");
    one.reply("b", "switched");
    route.observe(limit, limit * 1.25);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent.at(-1)?.command.op).toBe("resume");
    route.observe(limit * 1.25, limit * 1.25);
    await vi.advanceTimersByTimeAsync(1);
    one.reply("a", "declined");
    negotiation().reply("b", "declined");
    expect(sent.slice(-2).map(e => e.command.op)).toEqual(["cancel", "cancel"]);
    await vi.advanceTimersByTimeAsync(4 * hour);
    expect(expire).toHaveBeenCalledExactlyOnceWith("direct_route_lifetime_exceeded");
  });

  it("keeps the physical limit with legacy peers, seed streams or a changed worker session", async () => {
    const legacy = fixture(true);
    const seed = fixture(false, false);
    const moved = fixture();
    expect(seed.route.commitOptions).toEqual({});
    expect(legacy.route.commitOptions).toEqual({});
    expect(moved.route.commitOptions).toEqual({ renewalBytes: limit });
    moved.sessions.set("b", "another-session");
    for (const f of [legacy, seed, moved]) f.route.observe(limit, 0);
    await vi.advanceTimersByTimeAsync(4 * hour);
    for (const f of [legacy, seed, moved]) {
      expect(f.sent).toHaveLength(0);
      expect(f.expire).toHaveBeenCalledExactlyOnceWith("direct_route_lifetime_exceeded");
    }
  });

  it("fails closed on an ambiguous switch instead of resuming one participant", async () => {
    const { expire, negotiation, sent } = fixture();
    await vi.advanceTimersByTimeAsync(3 * hour);
    const { drain, reply } = negotiation();
    drain(938, 1121);
    reply("a", "switched");
    await vi.advanceTimersByTimeAsync(10_000);
    reply("b", "switched");
    expect(sent.some(e => e.command.op === "resume")).toBe(false);
    expect(expire).toHaveBeenCalledExactlyOnceWith("direct_rotation_incomplete");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits briefly for the second FIN and stops issuing offers", async () => {
    const { route, sent, expire } = fixture();
    expect(route.waitingForPeer("a")).toBe(true);
    expect(route.waitingForPeer("a")).toBe(true);
    route.observe(limit, 0);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(sent).toHaveLength(0);
    expect(expire).not.toHaveBeenCalled();
    expect(route.waitingForPeer("b")).toBe(false);
    route.close();
    expect(vi.getTimerCount()).toBe(0);
  });
});
