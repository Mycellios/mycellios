// Private seller handler. The host authenticates the peer and supplies a stable
// saleId across retries, never from buyer JSON. No listener or registration.
// https://antseed.com/docs/provide/media/
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";

const image = { kind: "image", id: "qwen-image", cap: 10000 };
const video = { kind: "video", id: "minimax-h3", cap: 50000 };
export const billing = {
  [image.id]: { "openai-images": { version: 1, components: [{ unit: "output_images", priceUsd: 0.012 }] } },
  [video.id]: { "venice-video": { version: 1, components: [{ unit: "video_generations", priceUsd: 0.06 }] } },
};

const json = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const unavailable = () => json({ error: "media_unavailable" }, 503);
const invalid = () => json({ error: "invalid_request" }, 400);
const digest = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const identity = value => typeof value === "string" && value.trim().length > 0 && value.length <= 256;
const only = (body, keys) => Object.keys(body).every(key => keys.includes(key));

function generation(offer, body) {
  if (body.model !== offer.id || typeof body.prompt !== "string" || !body.prompt.trim() || body.prompt.length > 4000) return;
  const request = { kind: offer.kind, model: "mycellios/media/" + offer.id, prompt: body.prompt };
  if (offer === image) {
    if (!only(body, ["model", "prompt", "n", "response_format"]) ||
        ![undefined, 1].includes(body.n) || ![undefined, "b64_json"].includes(body.response_format)) return;
    return request;
  }
  if (!only(body, ["model", "prompt", "duration", "audio"]) ||
      ![5, "5", "5s"].includes(body.duration) || ![undefined, false].includes(body.audio)) return;
  return { ...request, duration: 5 };
}

async function bounded(response, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) throw Error("oversize");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

// One private persistent SQLite file per seller across both protocols.
// authorizeCapacity must check current spare capacity for this exact sale and
// return {allowed:true, expiresAt:<epoch ms>}. Never cache a previous grant.
export function createMediaBridge({ enabled, database, origin, token, authorizeCapacity, transport = fetch } = {}) {
  if (enabled !== true) return async () => unavailable();
  if (!database?.startsWith("/") || new URL(origin).origin !== origin || !origin.startsWith("https://") ||
      !token?.trim() || typeof authorizeCapacity !== "function") throw Error("invalid_media_config");
  const db = new DatabaseSync(database);
  db.exec(`PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS sales (
      sale TEXT PRIMARY KEY, owner TEXT NOT NULL, fingerprint TEXT NOT NULL,
      id TEXT UNIQUE NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','completed','failed'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_pending ON sales(state) WHERE state='pending';`);
  const finish = (id, state) => db.prepare("UPDATE sales SET state=? WHERE id=? AND state='pending'").run(state, id);

  async function post(action, body, key) {
    const response = await transport(origin + "/v1/managed/media/" + action, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
      headers: { authorization: "Bearer " + token, "content-type": "application/json",
        ...(key ? { "idempotency-key": key } : {}) },
      body: JSON.stringify(body),
    });
    const binary = action === "content";
    if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== (binary ? "video/mp4" : "application/json")) {
      await response.body?.cancel();
      throw Error("unconfirmed");
    }
    const bytes = await bounded(response, binary ? 20 * 1024 ** 2 : action === "quote" ? 65536 : 12 * 1024 ** 2);
    return binary ? bytes : JSON.parse(bytes.toString());
  }

  async function deliver(offer, row, result) {
    const key = { idempotencyKey: row.id };
    const deadline = Date.now() + 90000;
    while (!result || ["running", "pending_reconciliation"].includes(result.status)) {
      if (result && offer === video) return json({ status: "PROCESSING" });
      if (Date.now() >= deadline) return unavailable();
      if (result) await sleep(1500);
      result = await post("status", key);
    }
    if (["not_submitted", "released"].includes(result.status)) {
      finish(row.id, "failed");
      return offer === video ? json({ status: "FAILED" }) : unavailable();
    }
    const data = result.response;
    const cost = data?.mycellios?.creditsMicrounits;
    if (result.status !== "completed" || data?.model !== "mycellios/media/" + offer.id ||
        data.kind !== offer.kind || !Number.isSafeInteger(cost) || cost < 0 || cost > offer.cap) return unavailable();
    if (data.status === "failed") {
      finish(row.id, "failed");
      return offer === video ? json({ status: "FAILED" }) : unavailable();
    }
    if (offer === image) {
      const item = data.images?.[0];
      if (!Array.isArray(data.images) || data.images.length !== 1 || item?.media_type !== "image/png" ||
          typeof item.b64_json !== "string") return unavailable();
      const bytes = Buffer.from(item.b64_json, "base64");
      if (bytes.length > 8 * 1024 ** 2 || bytes.toString("base64") !== item.b64_json ||
          bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a") return unavailable();
      finish(row.id, "completed");
      return json({ created: Math.floor(Date.now() / 1000), data: [{ b64_json: item.b64_json }] });
    }
    if (!identity(data.video?.jobId)) return unavailable();
    const bytes = await post("content", key);
    if (bytes.length < 12 || bytes.toString("latin1", 4, 8) !== "ftyp") return unavailable();
    finish(row.id, "completed");
    return new Response(bytes, { headers: { "content-type": "video/mp4", "cache-control": "no-store" } });
  }

  // A buyer may disconnect after queueing. The private host can reconcile
  // without the buyer's prompt, without producing output, and without execute.
  async function reconcile() {
    const row = db.prepare("SELECT id FROM sales WHERE state='pending'").get();
    if (!row) return "idle";
    try {
      const result = await post("status", { idempotencyKey: row.id });
      if (["not_submitted", "released"].includes(result.status)) {
        finish(row.id, "failed");
      } else if (result.status === "completed") {
        const offer = row.id.startsWith("video-") ? video : image;
        const response = await deliver(offer, row, result);
        await response.body?.cancel();
      }
    } catch { /* An unknown result must retain the reservation. */ }
    return db.prepare("SELECT state FROM sales WHERE id=?").get(row.id).state;
  }

  async function handle({ method, path, body, peerId, saleId }) {
    try {
      if (method !== "POST" || !identity(peerId) || !body || typeof body !== "object") return invalid();
      const owner = digest(peerId);
      if (path === "/api/v1/video/retrieve") {
        if (!only(body, ["model", "queue_id"]) || body.model !== video.id || !identity(body.queue_id)) return invalid();
        const row = db.prepare("SELECT * FROM sales WHERE id=? AND owner=? AND id LIKE 'video-%'").get(body.queue_id, owner);
        if (!row) return json({ error: "unknown_job" }, 404);
        if (row.state === "failed") return json({ status: "FAILED" });
        return await deliver(video, row);
      }
      const offer = path === "/v1/images/generations" ? image : path === "/api/v1/video/queue" ? video : null;
      if (!offer || !identity(saleId)) return invalid();
      const request = generation(offer, body);
      if (!request) return invalid();
      const sale = digest(peerId, saleId);
      const fingerprint = digest(request);
      const prior = db.prepare("SELECT * FROM sales WHERE sale=?").get(sale);
      if (prior) {
        if (prior.fingerprint !== fingerprint) return json({ error: "sale_conflict" }, 409);
        if (prior.state === "failed") return unavailable();
        return offer === video ? json({ queue_id: prior.id }) : await deliver(image, prior);
      }
      if (db.prepare("SELECT 1 FROM sales WHERE state='pending'").get()) return unavailable();
      const quote = await post("quote", request);
      if (quote.provider !== "Mycellios" || quote.currency !== "credits" || !Number.isSafeInteger(quote.maximumMicrounits) ||
          quote.maximumMicrounits < 0 || quote.maximumMicrounits > offer.cap || !quote.token?.trim()) return unavailable();
      const grant = await authorizeCapacity({ peerId, saleId, model: request.model, maximumMicrounits: quote.maximumMicrounits });
      const now = Date.now();
      if (grant?.allowed !== true || !Number.isSafeInteger(grant.expiresAt) || grant.expiresAt <= now ||
          !Number.isSafeInteger(quote.expiresAt) || quote.expiresAt <= now) return unavailable();
      const id = offer.kind + "-" + randomUUID();
      // Commit before dispatch. A crash or ambiguous response leaves the slot
      // occupied until status proves the outcome. Never resubmit execute.
      db.prepare("INSERT INTO sales VALUES (?,?,?,?,'pending')").run(sale, owner, fingerprint, id);
      let result;
      try { result = await post("execute", { request, quoteToken: quote.token }, id); }
      catch { /* Reconcile only by the recorded id. */ }
      if (["not_submitted", "released"].includes(result?.status)) {
        finish(id, "failed");
        return unavailable();
      }
      return offer === video ? json({ queue_id: id }) : await deliver(image, { id }, result);
    } catch {
      return unavailable();
    }
  }
  return Object.assign(handle, { reconcile });
}
