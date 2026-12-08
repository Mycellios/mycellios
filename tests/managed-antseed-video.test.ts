import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readManagedProviderConfig } from "../src/core/managed-provider-config.js";
import { ManagedGateway } from "../src/coordinator/managed-gateway.js";
import { ANTSEED_IMAGE_VIDEO_MODEL_ID, ManagedAntseedVideo } from "../src/coordinator/managed-antseed-video.js";
import type { ManagedMediaJob } from "../src/coordinator/managed-media.js";

describe("managed AntSeed video", () => {
  const upstreamModel = "example/video/text-to-video";
  const seller = "a".repeat(40);
  const keyId = "key_test";
  const tag = "gw_10000000-0000-4000-8000-000000000000";
  const bytes = Buffer.from("0000ftyp0000");
  const jobId = "accepted-video";

  const replayTag = "gw_20000000-0000-4000-8000-000000000000";

  function setup(advertiseContract = true, loseQueueResponse = false, replayPaidDelivery = false,
    venice?: { advertiseContract: boolean; duration?: 10 | 30; available?: number[] }) {
    const model = venice ? "happywan-text-to-video" : upstreamModel;
    const protocol = venice ? "venice-video" : "fal-video";
    const submitPath = venice ? "/mycellios/video/venice/queue" : "/mycellios/video/fal/queue";
    const queuePath = venice ? "/api/v1/video/queue" : "/fal/v1/video/queue";
    const retrievePath = venice ? "/api/v1/video/retrieve" : "/fal/v1/video/retrieve";
    const idField = venice ? "queue_id" : "request_id";
    const duration = venice ? venice.duration ?? 30 : 5;
    const cost = duration === 10 ? "0.17875" : duration === 30 ? "0.53625" : "0.25";
    let readyReceipt = false;
    let deliveryNonce: string | null;
    let createNonce: string | null;
    const fetchMock = vi.fn(async (url: string, opts: RequestInit) => {
      const path = new URL(url).pathname;
      const headers = new Headers(opts.headers);
      if (path === "/console/api/requests") {
        if (headers.has("authorization") || headers.get("cookie") !== "session=isolated") {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
      } else {
        expect(headers.get("authorization")).toBe("Bearer antseed_" + "a".repeat(32));
      }
      if (path === "/v1/models") return Response.json({
        data: [{ id: model, peers: [{ peerId: seller, protocol, serviceId: model,
          capabilities: { video: { durationsSeconds: venice ? venice.available ?? [10, 30] : [5], resolutions: ["480p"],
            ...(venice ? { aspectRatios: ["9:16"], audio: true, inputs: [] } : {}) } },
          unitBillingModels: { [protocol]: { version: 1, components: [
            { unit: "video_seconds", priceUsd: venice ? 0.017875 : 0.05, match: { resolution: "480p" } },
          ] } },
        }] }],
      }, { headers: {
        ...(advertiseContract ? { "x-mycellios-video-cost-contract": "video-bounded-v1" } : {}),
        ...(venice?.advertiseContract ? { "x-mycellios-venice-video-cost-contract": "video-bounded-v1" } : {}),
      } });
      if (path === "/console/api/auth/api-key") return Response.json(
        { kind: "key", me: { key: { id: keyId } } }, { headers: { "set-cookie": "session=isolated; HttpOnly" } },
      );
      if (path === submitPath) {
        expect(headers.get("x-mycellios-max-video-usdc")).toBe(String(Math.round(Number(cost) * 1_000_000)));
        if (venice) expect(JSON.parse(String(opts.body))).toEqual({
          model: seller + "@" + model, prompt: "clouds", resolution: "480p", duration: duration + "s", aspect_ratio: "9:16",
        });
        createNonce = new Headers(opts.headers).get("x-antseed-end-user");
        if (loseQueueResponse) throw new Error("lost queue response");
        return Response.json({ [idField]: jobId });
      }
      if (path === retrievePath) {
        deliveryNonce = headers.get("x-antseed-end-user");
        expect(JSON.parse(String(opts.body))).toEqual({ model: seller + "@" + model, [idField]: jobId });
        return new Response(bytes, { headers: {
          "content-type": "video/mp4", "x-antseed-gateway-tag": replayPaidDelivery ? replayTag : tag,
          ...(replayPaidDelivery ? {} : { "x-antseed-request-id": "retrieve-test", "x-antseed-peer-id": seller }),
        } });
      }
      if (path === "/console/api/requests" && new URL(url).searchParams.get("q") === createNonce) return Response.json({ requests: [{
        keyId, tag, sellerPeerId: seller, endUser: createNonce, model,
        method: "POST", path: queuePath, video: { action: "create", jobId }, status: 200, finishedAt: 1,
      }] });
      if (path === "/console/api/requests") {
        const delivery = {
          keyId, tag, sellerPeerId: seller, endUser: deliveryNonce, model,
          method: "POST", path: retrievePath, video: { action: "delivery", jobId },
          status: 200, finishedAt: 1, ...(readyReceipt ? { spent: cost } : { costPending: true, spent: null }),
        };
        const query = new URL(url).searchParams.get("q");
        const replay = {
          ...delivery, tag: replayTag, video: { action: "delivery", jobId }, spent: null, costPending: true,
        };
        if (replayPaidDelivery && query === replayTag) return Response.json({ requests: [replay] });
        if (replayPaidDelivery && query === deliveryNonce) return Response.json({ requests: [
          replay, { ...delivery, endUser: "another-job" }, delivery,
        ] });
        return Response.json({ requests: [delivery] });
      }
      throw new Error(path);
    });
    const provider = new ManagedAntseedVideo("https://gateway.invalid", "antseed_" + "a".repeat(32), model, 0,
      fetchMock as typeof fetch);
    return { provider, fetchMock, settle: () => { readyReceipt = true; } };
  }

  it("quotes a 15-second image video and binds the PNG to the bounded request", async () => {
    const model = "happywan-image-to-video";
    const image = "data:image/png;base64,iVBORw0KGgo=";
    const transport = vi.fn(async (url: string) => {
      if (new URL(url).pathname === "/console/api/auth/api-key") {
        return Response.json({ kind: "key", me: { key: { id: keyId } } },
          { headers: { "set-cookie": "session=isolated" } });
      }
      return Response.json({ data: [{ id: model, peers: [{
        peerId: seller, serviceId: model, protocol: "venice-video",
        capabilities: { video: { resolutions: ["480p"], aspectRatios: ["21:9"],
          durationsSeconds: [2, 15], inputs: ["first_frame"], requiredInputs: ["first_frame"] } },
        unitBillingModels: { "venice-video": { version: 1, components: [
          { unit: "video_seconds", priceUsd: 0.017875, match: { resolution: "480p" } },
        ] } },
      }] }] }, { headers: { "x-mycellios-video-cost-contract": "video-bounded-v1",
        "x-mycellios-venice-video-cost-contract": "video-bounded-v1" } });
    });
    const provider = new ManagedAntseedVideo("https://gateway.invalid", "antseed_" + "a".repeat(32),
      model, 2, transport as typeof fetch);
    await provider.ensureFresh();
    expect(provider.catalog()[0]).toMatchObject({ id: ANTSEED_IMAGE_VIDEO_MODEL_ID, requiresFirstFrame: true,
      durations: [2, 15] });
    const request = { kind: "video" as const, model: ANTSEED_IMAGE_VIDEO_MODEL_ID, duration: 15, prompt: "Animate the mascots" };
    expect(provider.quote({ ...request, firstFrame: image })).toMatchObject({
      maximumMicrounits: 278906, body: { image_url: image, duration: "15s", aspect_ratio: "21:9" },
    });
    expect(() => provider.quote({ ...request, firstFrame: "https://example.org/file.png" })).toThrow(
      "managed_media_input_invalid",
    );
    await expect(provider.execute(provider.quote(request), undefined, async () => {})).rejects.toThrow(
      "antseed_video_first_frame_required",
    );
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("withholds offers when the gateway does not enforce the approved maximum", async () => {
    const { provider, fetchMock } = setup(false);
    await provider.ensureFresh();
    expect(provider.catalog()).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("requires bounded Venice support and recovers a single vertical HappyWan job", async () => {
    const unsupported = setup(true, false, false, { advertiseContract: false });
    await unsupported.provider.ensureFresh();
    expect(unsupported.provider.catalog()).toEqual([]);

    const { provider, fetchMock, settle } = setup(true, true, false, { advertiseContract: true });
    await provider.ensureFresh();
    const offer = provider.catalog()[0]!;
    expect(offer).toMatchObject({ name: "HappyWan (AntSeed)", durations: [10, 30], maximumCreditsMicrounits: 557_700 });
    const quote = provider.quote({ kind: "video", model: offer.id, duration: 30, prompt: "clouds" });
    expect(quote.maximumUsd).toBe("0.536250");
    let job!: ManagedMediaJob;
    const save = async (value: unknown) => { job = structuredClone(value) as ManagedMediaJob; };
    await expect(provider.execute(quote, undefined, save)).rejects.toThrow("lost queue response");
    expect(job).toMatchObject({ id: "", data: { protocol: "venice-video" } });
    await expect(provider.poll(job, save)).resolves.toBeNull();
    expect(job.id).toBe(jobId);
    settle();
    await expect(provider.poll(job, save)).resolves.toMatchObject({ usd: "0.53625" });
    await expect(provider.content(job.id, job)).resolves.toEqual(bytes);
    const paths = fetchMock.mock.calls.map(([url]) => new URL(url).pathname);
    expect(paths.filter(path => path === "/mycellios/video/venice/queue")).toHaveLength(1);
    expect(paths.filter(path => path === "/api/v1/video/retrieve")).toHaveLength(1);
  });

  it("quotes and submits a shorter HappyWan job at its own cap", async () => {
    const { provider, settle } = setup(true, false, false, { advertiseContract: true, duration: 10 });
    await provider.ensureFresh();
    const request = { kind: "video" as const, model: provider.catalog()[0]!.id, prompt: "clouds", duration: 10 };
    const quote = provider.quote(request);
    expect(quote).toMatchObject({ maximumUsd: "0.178750", maximumMicrounits: 185_900 });
    expect(() => provider.quote({ ...request, duration: 15 })).toThrow("managed_media_input_invalid");
    let submitted!: ManagedMediaJob;
    const save = async (value: unknown) => { submitted = structuredClone(value) as ManagedMediaJob; };
    await expect(provider.execute(quote, undefined, save)).rejects.toThrow("antseed_video_pending");
    expect(submitted.id).toBe(jobId);
    settle();
    await expect(provider.poll(submitted, save)).resolves.toMatchObject({ usd: "0.17875" });

    const longOnly = setup(true, false, false, { advertiseContract: true, available: [30] });
    await longOnly.provider.ensureFresh();
    expect(longOnly.provider.catalog()[0]!.durations).toEqual([30]);
    expect(() => longOnly.provider.quote(request)).toThrow("managed_media_input_invalid");
  });

  it("quotes video under its own ceiling without changing the text cap or submitting anything", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mycellios-video-budget-"));
    try {
      const keyFile = join(directory, "video-key");
      await writeFile(keyFile, "antseed_" + "v".repeat(32));
      const env = {
        MYCELLIOS_MANAGED_PROVIDER_ENABLED: "true",
        MYCELLIOS_MANAGED_UPSTREAM: "antseed-gateway",
        MYCELLIOS_MANAGED_ANTSEED_GATEWAY_KEY: "antseed_" + "t".repeat(32),
        MYCELLIOS_MANAGED_ANTSEED_GATEWAY_BASE_URL: "https://gateway.invalid",
        MYCELLIOS_MANAGED_ANTSEED_GATEWAY_CONTRACT: "token-bounded-v2",
        MYCELLIOS_MANAGED_FUNDING_COST_BASIS_POINTS: "2",
        MYCELLIOS_MANAGED_TOTAL_LIMIT_MICROUNITS: "10000000",
        MYCELLIOS_MANAGED_DAILY_LIMIT_MICROUNITS: "1000000",
        MYCELLIOS_MANAGED_REQUEST_LIMIT_MICROUNITS: "100000",
        MYCELLIOS_MANAGED_ANTSEED_VIDEO_MODEL: upstreamModel,
        MYCELLIOS_MANAGED_ANTSEED_VIDEO_KEY_FILE: keyFile,
      };
      const setting = "MYCELLIOS_MANAGED_ANTSEED_VIDEO_REQUEST_LIMIT_MICROUNITS";
      const strict = readManagedProviderConfig({ ...env, [setting]: "100000" })!;
      const configured = readManagedProviderConfig(env)!;
      expect(configured.requestLimitMicrounits).toBe(100_000);
      expect(configured.antseedVideo?.requestLimitMicrounits).toBe(300_000);
      expect(readManagedProviderConfig({
        ...env, MYCELLIOS_MANAGED_DAILY_LIMIT_MICROUNITS: "200000",
      })?.antseedVideo?.requestLimitMicrounits).toBe(200_000);
      expect(readManagedProviderConfig({
        ...env, MYCELLIOS_MANAGED_TOTAL_LIMIT_MICROUNITS: "200000",
      })?.antseedVideo?.requestLimitMicrounits).toBe(200_000);
      for (const value of ["", "-1", "0.5", "1000001"]) {
        expect(() => readManagedProviderConfig({ ...env, [setting]: value })).toThrow("managed_antseed_video_configuration_invalid");
      }
      const { provider, fetchMock } = setup();
      const dependencies: Pick<ConstructorParameters<typeof ManagedGateway>, "0" | "1" | "2"> = {
        0: {} as ConstructorParameters<typeof ManagedGateway>[0],
        1: { assertAdmitting: vi.fn() } as unknown as ConstructorParameters<typeof ManagedGateway>[1],
        2: {} as ConstructorParameters<typeof ManagedGateway>[2],
      };
      const gateway = (limit: number) => new ManagedGateway(
        dependencies[0], dependencies[1], dependencies[2], provider, limit,
      );
      await provider.ensureFresh();
      const request = { kind: "video" as const, model: provider.catalog()[0]!.id, duration: 5, prompt: "a paper boat" };
      await expect(gateway(strict.antseedVideo!.requestLimitMicrounits).quote("viewer", request))
        .rejects.toThrow("managed_operator_budget_exceeded");
      await expect(gateway(configured.antseedVideo!.requestLimitMicrounits).quote("viewer", request))
        .resolves.toMatchObject({ maximumMicrounits: 260_000 });
      expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
        "/v1/models", "/console/api/auth/api-key",
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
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

  it("reuses the original paid receipt while a cached MP4 download is still cost-pending", async () => {
    const { provider, fetchMock, settle } = setup(true, false, true);
    await provider.ensureFresh();
    const quote = provider.quote({ kind: "video", model: provider.catalog()[0]!.id, duration: 5, prompt: "clouds" });
    let job!: ManagedMediaJob;
    const save = async (value: ManagedMediaJob) => { job = structuredClone(value); };
    await expect(provider.execute(quote, undefined, value => save(value as ManagedMediaJob))).rejects.toThrow("antseed_video_pending");
    settle();
    const result = await provider.poll(job, save);
    expect(result).toMatchObject({ receiptId: "antseed-video:" + keyId + ":" + tag, usd: "0.25" });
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
