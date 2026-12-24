import type { Socket } from "node:net";
import type { DirectRotationCommand, DirectRotationReport } from "../contracts/direct-rotation.js";
import type { DirectRuntimeMux, DirectRuntimeStream } from "../transport/direct-runtime-mux.js";
import type { DirectSecureChannel, DirectSessionGrant } from "../transport/direct-secure-channel.js";

export interface RotatableStream {
  role: "source" | "destination";
  socket: Socket;
  stream: DirectRuntimeStream;
  mux: DirectRuntimeMux;
  channel: DirectSecureChannel;
  channelId: string;
  bytesTx: number;
  bytesRx: number;
  baseTx: number;
  baseRx: number;
  writeQueue: Promise<void>;
  closed: boolean;
  rotation?: DirectRotation;
}

interface Hooks {
  send(report: DirectRotationReport): void;
  discard(resume: boolean): void;
  switched(start: number): void;
  fail(): void;
}

/** A temporary second channel for the same pair of supervised TCP sockets.
 * Before both acknowledgements the old channel remains authoritative. After
 * changing channels, failure must close the stream without byte replay. */
export class DirectRotation {
  private readonly identity;
  private readonly timer: NodeJS.Timeout;
  private readonly released = Promise.withResolvers<void>();
  private readonly started = Date.now();
  private state: "connecting" | "connected" | "pausing" | "paused" | "switched" | "done" = "connecting";
  private standby: DirectSecureChannel | undefined;
  private retired: DirectSecureChannel | undefined;

  constructor(
    private readonly record: RotatableStream,
    readonly grant: DirectSessionGrant,
    private readonly hooks: Hooks,
  ) {
    this.identity = { streamId: record.stream.id, connectionId: record.channelId, nextId: grant.connectionId };
    this.timer = setTimeout(() => this.cancel(true), 12_000).unref();
  }

  get frozen(): boolean {
    return this.state === "pausing" || this.state === "paused" || this.state === "switched";
  }

  get destinationOffer(): DirectSessionGrant | null {
    return this.record.role === "destination" && this.state === "connecting" ? this.grant : null;
  }

  get active(): boolean { return this.state !== "done"; }

  afterResume(): Promise<void> {
    return this.frozen ? this.released.promise : Promise.resolve();
  }

  ready(): void {
    this.hooks.send({ ...this.identity, phase: "ready" });
  }

  connected(channel: DirectSecureChannel): void {
    if (this.state !== "connecting" || this.record.closed || Date.now() >= this.grant.expiresAt) {
      channel.destroy();
      return;
    }
    this.state = "connected";
    this.standby = channel;
    // The authenticated standby must stay silent until both peers have
    // stopped the writers and accounted for every byte on the old channel.
    channel.on("data", this.unexpected);
    channel.on("close", this.unexpected);
    channel.on("error", this.unexpected);
    this.hooks.send({ ...this.identity, phase: "connected" });
  }

  async handle(command: DirectRotationCommand): Promise<void> {
    const r = this.record;
    if (command.nextId !== this.identity.nextId || command.connectionId !== this.identity.connectionId
      || command.streamId !== this.identity.streamId || r.closed || !this.active) return;
    if (command.op === "cancel") return this.cancel(false);
    if (command.op === "pause" && this.state === "connected") {
      this.state = "pausing";
      r.socket.pause();
      try {
        await r.writeQueue;
        await r.stream.whenAcknowledged();
        if (!this.active || r.closed) return;
        this.state = "paused";
        this.hooks.send({ ...this.identity, phase: "paused", bytesTx: r.bytesTx });
      } catch { this.cancel(true); }
      return;
    }
    if (command.op === "switch" && this.state === "paused" && this.standby) {
      if (r.bytesRx !== command.expectedRx) return this.cancel(true, true);
      const next = this.standby;
      this.detach(next);
      try {
        r.mux.replaceIdleChannel(r.channel, next);
      } catch {
        this.cancel(true, true);
        return;
      }
      this.retired = r.channel;
      this.standby = undefined;
      r.channel = next;
      r.channelId = this.grant.connectionId;
      r.baseTx = r.bytesTx;
      r.baseRx = r.bytesRx;
      this.state = "switched";
      this.hooks.switched(this.started);
      this.hooks.send({ ...this.identity, phase: "switched" });
      return;
    }
    if (command.op === "resume" && this.state === "switched") {
      this.finish(true);
      return;
    }
    this.cancel(true, command.op === "switch");
  }

  cancel(report: boolean, switchRequested = false): void {
    if (!this.active) return;
    const switched = this.state === "switched" || switchRequested;
    if (report && !this.record.closed) this.hooks.send({ ...this.identity, phase: "declined" });
    this.finish(!switched);
    if (switched && !this.record.closed) this.hooks.fail();
  }

  private readonly unexpected = () => this.cancel(true);

  private detach(channel: DirectSecureChannel): void {
    channel.off("data", this.unexpected);
    channel.off("close", this.unexpected);
    channel.off("error", this.unexpected);
  }

  private finish(resume: boolean): void {
    const wasFrozen = this.frozen;
    this.state = "done";
    clearTimeout(this.timer);
    if (this.standby) {
      this.detach(this.standby);
      this.standby.destroy();
    }
    this.retired?.destroy();
    this.hooks.discard(resume);
    this.released.resolve();
    if (wasFrozen && resume && !this.record.closed) this.record.socket.resume();
  }
}
