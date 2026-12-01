import { describe, expect, it, vi } from "vitest";
import { ManagedAntseedVideo } from "../src/coordinator/managed-antseed-video.js";
import type { ManagedMediaJob } from "../src/coordinator/managed-media.js";

describe("managed AntSeed video", () => {
  const upstreamModel = "example/video/text-to-video";
  const seller = "a".repeat(40);
  const keyId = "key_test";
  const tag = "gw_10000000-0000-4000-8000-000000000000";
  const bytes = Buffer.from("0000ftyp0000");
  const jobId = "accepted-video";

  function setup(advertiseContract = true, loseQueueResponse = false) {
    let readyReceipt = false;
    let deliveryNonce: string | null;
    let createNonce: string | null;
    const fetchMock = vi.fn(async (url: string, opts: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === "/v1/models") return Response.json({
        data: [{ id: upstreamModel, peers: [{ peerId: seller, protocol: "fal-video", serviceId: upstreamModel,
          capabilities: { video: { durationsSeconds: [5], resolutions: ["480p"] } },
          unitBillingModels: { "fal-video": { version: 1, components: [
            { unit: "video_seconds", priceUsd: 0.05, match: { resolution: "480p" } },
          ] } },
        }] }],
      }, { headers: advertiseContract ? { "x-mycellios-video-cost-contract": "video-bounded-v1" } : {} });
      if (path === "/console/api/auth/api-key") return Response.json(
        { kind: "key", me: { key: { id: keyId } } }, { headers: { "set-cookie": "session=isolated; HttpOnly" } },
      );
      if (path === "/mycellios/video/fal/queue") {
        expect(new Headers(opts.headers).get("x-mycellios-max-video-usdc")).toBe("250000");
        createNonce = new Headers(opts.headers).get("x-antseed-end-user");
        if (loseQueueResponse) throw new Error("lost queue response");
        return Response.json({ request_id: jobId });
      }
      if (path === "/fal/v1/video/retrieve") {
        deliveryNonce = new Headers(opts.headers).get("x-antseed-end-user");
        expect(JSON.parse(String(opts.body)).request_id).toBe(jobId);
        return new Response(bytes, { headers: {
          "content-type": "video/mp4", "x-antseed-gateway-tag": tag,
          "x-antseed-request-id": "retrieve-test", "x-antseed-peer-id": seller,
        } });
      }
      if (path === "/console/api/requests" && new URL(url).searchParams.get("q") === createNonce) return Response.json({ requests: [{
        keyId, tag, sellerPeerId: seller, endUser: createNonce, model: upstreamModel,
        method: "POST", path: "/fal/v1/video/queue", video: { action: "create", jobId }, status: 200, finishedAt: 1,
      }] });
      if (path === "/console/api/requests") return Response.json({ requests: [{
        keyId, tag, sellerPeerId: seller, endUser: deliveryNonce, model: upstreamModel,
        method: "POST", path: "/fal/v1/video/retrieve", video: { action: "delivery", jobId },
        status: 200, finishedAt: 1, ...(readyReceipt ? { spent: "0.25" } : { costPending: true, spent: null }),
      }] });
      throw new Error(path);
    });
    const provider = new ManagedAntseedVideo("https://gateway.invalid", "antseed_" + "a".repeat(32), upstreamModel, 0,
      fetchMock as typeof fetch);
    return { provider, fetchMock, settle: () => { readyReceipt = true; } };
  }

  it("withholds offers when the gateway does not enforce the approved maximum", async () => {
    const { provider, fetchMock } = setup(false);
    await provider.ensureFresh();
    expect(provider.catalog()).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stores the intent and MP4 once and reuses a single receipt on repeat polling", async () => {
    const { provider, fetchMock, settle } = setup();
    await provider.ensureFresh();
    const quote = provider.quote({ kind: "video", model: provider.catalog()[0]!.id, duration: 5, prompt: "clouds" });
    expect(quote.maximumMicrounits).toBe(260_000);
    let job!: ManagedMediaJob;
    const save = vi.fn(async (value: ManagedMediaJob) => { job = structuredClone(value); });
    await expect(provider.execute(quote, undefined, job => save(job as ManagedMediaJob))).rejects.toThrow("antseed_video_pending");
    expect(save.mock.calls[0]![0].id).toBe("");
    expect(job.id).toBe(jobId);
    expect(await provider.poll(job, save)).toBeNull();
    settle();
    const result = await provider.poll(job, save);
    expect(result?.receiptId).toBe("antseed-video:" + keyId + ":" + tag);
    expect(result?.usd).toBe("0.25");
    expect(await provider.poll(job, save)).toEqual(result);
    expect(await provider.content(job.id, job)).toEqual(bytes);
    const paths = fetchMock.mock.calls.map(([url]) => new URL(url).pathname);
    expect(paths.filter(path => path === "/mycellios/video/fal/queue")).toHaveLength(1);
    expect(paths.filter(path => path === "/fal/v1/video/retrieve")).toHaveLength(1);
  });

  it("recovers an accepted job when the create response was lost", async () => {
    const { provider, fetchMock, settle } = setup(true, true);
    await provider.ensureFresh();
    const quote = provider.quote({ kind: "video", model: provider.catalog()[0]!.id, duration: 5, prompt: "clouds" });
    let job!: ManagedMediaJob;
    const save = async (value: unknown) => { job = structuredClone(value) as ManagedMediaJob; };
    await expect(provider.execute(quote, undefined, save)).rejects.toThrow("lost queue response");
    expect(job.id).toBe("");
    settle();
    expect((await provider.poll(job, save))?.usd).toBe("0.25");
    expect(job.id).toBe(jobId);
    expect(fetchMock.mock.calls.filter(([url]) => new URL(url).pathname === "/mycellios/video/fal/queue")).toHaveLength(1);
  });
});
