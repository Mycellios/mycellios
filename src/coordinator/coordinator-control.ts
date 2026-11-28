import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { CoordinatorDrain } from "./coordinator-drain.js";

export interface CoordinatorControlOptions {
  host: string;
  port: number;
  /** Bearer secret for the drain command; never logged. */
  token: string;
  drain: CoordinatorDrain;
  readiness: () => Promise<{ ready: boolean; body: Record<string, unknown> }>;
}

export interface CoordinatorControlListener {
  address: string;
  close(): Promise<void>;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function authorized(request: IncomingMessage, expected: Buffer): boolean {
  const header = request.headers.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  return timingSafeEqual(digest(header.slice("Bearer ".length).trim()), expected);
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

/**
 * Private control listener for a start-first release (separate port, loopback by default):
 *
 * - `GET /ready`: the same answer as the public `/ready`.
 * - `GET /drain`: drain status and in-flight counts (bearer token).
 * - `POST /drain`: start draining (bearer token); `?wait=1` answers once drained.
 *
 * `SIGUSR2` starts the same drain where signals are available (coordinator main).
 */
export async function startCoordinatorControlListener(options: CoordinatorControlOptions): Promise<CoordinatorControlListener> {
  if (options.token.length < 32) throw new Error("coordinator_control_token_too_short");
  const expected = digest(options.token);
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://control.invalid");
      if (url.pathname === "/ready" && request.method === "GET") {
        const { ready, body } = await options.readiness();
        return send(response, ready ? 200 : 503, body);
      }
      if (url.pathname !== "/drain") return send(response, 404, { error: { code: "not_found" } });
      if (!authorized(request, expected)) return send(response, 401, { error: { code: "invalid_control_token" } });
      if (request.method === "GET") return send(response, 200, options.drain.status());
      if (request.method !== "POST") return send(response, 405, { error: { code: "method_not_allowed" } });
      const completion = options.drain.start();
      if (url.searchParams.get("wait") === "1") return send(response, 200, await completion);
      return send(response, 202, options.drain.status());
    })().catch(() => {
      if (!response.headersSent) send(response, 500, { error: { code: "coordinator_control_failed" } });
      else response.destroy();
    });
  });
  server.requestTimeout = 0;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => { server.off("error", reject); resolve(); });
  });
  const address = server.address() as AddressInfo;
  const host = address.family === "IPv6" ? `[${address.address}]` : address.address;
  return {
    address: `http://${host}:${address.port}`,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}
