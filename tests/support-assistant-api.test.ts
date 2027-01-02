import { afterEach, describe, expect, it, vi } from "vitest";
import { consumeChatCompletionStream } from "../src/core/chat-stream.js";
import { loadCoordinatorConfig } from "../src/core/config.js";
import { createCoordinator, type CoordinatorRuntime } from "../src/coordinator/server.js";
import {
  claimSupportAssistantRequest,
  type SupportAssistantRateState,
} from "../src/coordinator/support-assistant-rate.js";
import {
  buildSupportAssistantMessages,
  DEFAULT_SUPPORT_ASSISTANT_SETTINGS,
  resolveSupportAssistantModel,
} from "../src/support/assistant.js";

describe("network support assistant", () => {
  let runtime: CoordinatorRuntime | null = null;

  afterEach(async () => {
    await runtime?.close();
    runtime = null;
    vi.unstubAllGlobals();
  });

  async function start(environment: NodeJS.ProcessEnv = {}) {
    runtime = await createCoordinator({
      ...loadCoordinatorConfig({
        GPU_MESH_DB: ":memory:",
        GPU_MESH_REQUEST_TIMEOUT_MS: "30000",
        ...environment,
      }),
      modelAdminToken: "model-admin-secret",
    });
    return runtime;
  }

  it("exposes only safe public configuration and truthfully reports no network model", async () => {
    const coordinator = await start();

    const response = await coordinator.app.inject({
      method: "GET",
      url: "/public/v1/assistant/config",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      enabled: true,
      available: false,
      provider: "mycellios-network",
      configuredModel: null,
      selectedModel: null,
      availableModels: [],
    });
    expect(response.json()).not.toHaveProperty("systemPrompt");
    expect(response.json()).not.toHaveProperty("temperature");
  });

  it("protects private assistant instructions with administrator authorization", async () => {
    const coordinator = await start();

    const anonymous = await coordinator.app.inject({
      method: "GET",
      url: "/public/v1/admin/assistant",
    });
    const authorized = await coordinator.app.inject({
      method: "GET",
      url: "/public/v1/admin/assistant",
      headers: { authorization: "Bearer model-admin-secret" },
    });

    expect(anonymous.statusCode).toBe(401);
    expect(authorized.statusCode).toBe(200);
    expect(authorized.json().settings.systemPrompt).toContain("official mycellios");
    expect(authorized.json().runtime.provider).toBe("mycellios-network");
  });

  it("persists editable public copy and private behaviour without exposing the prompt", async () => {
    const coordinator = await start();
    const welcomeMessage = "Hola, soy el soporte privado de esta red mycellios.";
    const systemPrompt = "You are the official support agent. Use only verified live mycellios network facts.";

    const saved = await coordinator.app.inject({
      method: "PUT",
      url: "/public/v1/admin/assistant",
      headers: { authorization: "Bearer model-admin-secret" },
      payload: {
        enabled: true,
        modelId: null,
        systemPrompt,
        welcomeMessage,
        suggestions: ["Ayúdame con mi GPU", "¿Qué modelos están conectados?"],
        maxOutputTokens: 768,
        temperature: 0.1,
        allowDeviceControl: false,
      },
    });
    const publicConfig = await coordinator.app.inject({
      method: "GET",
      url: "/public/v1/assistant/config",
    });
    const privateConfig = await coordinator.app.inject({
      method: "GET",
      url: "/public/v1/admin/assistant",
      headers: { authorization: "Bearer model-admin-secret" },
    });

    expect(saved.statusCode).toBe(200);
    expect(publicConfig.json()).toMatchObject({
      welcomeMessage,
      suggestions: ["Ayúdame con mi GPU", "¿Qué modelos están conectados?"],
      allowDeviceControl: false,
    });
    expect(publicConfig.json()).not.toHaveProperty("systemPrompt");
    expect(privateConfig.json().settings).toMatchObject({
      systemPrompt,
      maxOutputTokens: 768,
      temperature: 0.1,
      allowDeviceControl: false,
    });
  });

  it("rejects an unavailable configured model instead of inventing capacity", async () => {
    const coordinator = await start();

    const response = await coordinator.app.inject({
      method: "PUT",
      url: "/public/v1/admin/assistant",
      headers: { authorization: "Bearer model-admin-secret" },
      payload: {
        enabled: true,
        modelId: "external-or-offline-model",
        systemPrompt: DEFAULT_SUPPORT_ASSISTANT_SETTINGS.systemPrompt,
        welcomeMessage: DEFAULT_SUPPORT_ASSISTANT_SETTINGS.welcomeMessage,
        suggestions: DEFAULT_SUPPORT_ASSISTANT_SETTINGS.suggestions,
        maxOutputTokens: 512,
        temperature: 0.2,
        allowDeviceControl: true,
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("assistant_model_not_available");
  });

  it("does not answer when no real model is connected to the network", async () => {
    const coordinator = await start();

    const response = await coordinator.app.inject({
      method: "POST",
      url: "/public/v1/assistant/chat",
      payload: {
        session_id: "browser-session",
        messages: [{ role: "user", content: "¿Qué GPU necesito?" }],
        page: "landing:/",
        platform: "test",
      },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe("assistant_model_unavailable");
  });

  const omniRouteEnvironment = {
    MYCELLIOS_SUPPORT_ASSISTANT_PROVIDER: "omniroute",
    MYCELLIOS_SUPPORT_ASSISTANT_OMNIROUTE_ORIGIN: "https://gateway.example.org",
    MYCELLIOS_SUPPORT_ASSISTANT_OMNIROUTE_API_KEY: "simulated-support-key",
  };
  const chat = {
    method: "POST",
    url: "/public/v1/assistant/chat",
    payload: {
      session_id: "synthetic-session",
      messages: [{ role: "user", content: "Pregunta sintética de soporte" }],
      page: "panel:/network?example=private-page-metadata",
      platform: "private-platform-metadata",
    },
  } as const;

  it("accepts a long text stream with empty tool metadata", async () => {
    const coordinator = await start(omniRouteEnvironment);
    const event = 'data: {"choices":[{"index":0,"delta":{"role":null,"content":"hola ","tool_calls":null}}]}\n\n';
    const body = event.repeat(3600) +
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { headers: { "content-type": "text/event-stream" } })));
    const response = await coordinator.app.inject(chat);
    expect(response.body).toContain('"finish_reason":"stop"');
    expect(response.body).not.toContain("assistant_model_unavailable");
  });

  it("streams text through the pinned OmniRoute alias without native capacity", async () => {
    const coordinator = await start(omniRouteEnvironment);
    await coordinator.store.saveSupportAssistantSettings({
      ...DEFAULT_SUPPORT_ASSISTANT_SETTINGS,
      modelId: "previous-network-model",
    });
    const fetchProvider = vi.fn<typeof fetch>().mockImplementation(async () => {
      const events = [
        ': provider heartbeat\r\n\r\n',
        'data: {"model":"internal-provider-model","choices":[{"index":0,"delta":{"content":"Respuesta ","tool_calls":null,"function_call":null}}]}\r\n\r\n',
        'data: {"choices":[{"index":0,"delta":{"role":"","content":"sintética.","tool_calls":[]},"finish_reason":"stop"}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":4,"total_tokens":16}}\n\n',
        'data: [DONE]\n\n',
      ].join("");
      const bytes = new TextEncoder().encode(events);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let index = 0; index < bytes.length; index += 3) controller.enqueue(bytes.slice(index, index + 3));
          controller.close();
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    });
    vi.stubGlobal("fetch", fetchProvider);

    const config = await coordinator.app.inject("/public/v1/assistant/config");
    expect(config.json()).toMatchObject({
      enabled: true,
      available: true,
      provider: "omniroute",
      configuredModel: "antseed/free",
      selectedModel: "antseed/free",
      availableModels: ["antseed/free"],
    });
    expect(config.body).not.toContain("simulated-support-key");
    expect(fetchProvider).not.toHaveBeenCalled();

    const response = await coordinator.app.inject(chat);
    expect(response.statusCode).toBe(200);
    expect(response.headers).toMatchObject({
      "x-mycellios-assistant-provider": "omniroute",
      "x-mycellios-assistant-model": "antseed/free",
      "x-network-session-id": "support-synthetic-session",
    });
    expect(response.body).toContain("data: [DONE]");
    expect(response.body).not.toContain("internal-provider-model");
    expect(fetchProvider).toHaveBeenCalledTimes(1);
    const [url, upstream] = fetchProvider.mock.calls[0]!;
    expect(url).toBe("https://gateway.example.org/v1/chat/completions");
    expect(upstream).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { authorization: "Bearer simulated-support-key" },
    });
    expect(JSON.parse(String(upstream?.body))).toEqual({
      model: "antseed/free",
      messages: [
        { role: "system", content: expect.stringContaining("Available inference models: none") },
        ...chat.payload.messages,
      ],
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: DEFAULT_SUPPORT_ASSISTANT_SETTINGS.maxOutputTokens,
      temperature: DEFAULT_SUPPORT_ASSISTANT_SETTINGS.temperature,
      top_p: 1,
    });
    expect(String(upstream?.body)).not.toMatch(/private-page-metadata|private-platform-metadata|synthetic-session/);
    const result = await consumeChatCompletionStream(new Response(response.body, {
      headers: { "content-type": "text/event-stream" },
    }), "antseed/free", () => {});
    expect(result).toMatchObject({ text: "Respuesta sintética.", outputTokens: 4, routeClass: "external" });
  });

  it("keeps admin controls and the previous native selection when using OmniRoute", async () => {
    const coordinator = await start(omniRouteEnvironment);
    await coordinator.store.saveSupportAssistantSettings({
      ...DEFAULT_SUPPORT_ASSISTANT_SETTINGS,
      modelId: "previous-network-model",
    });
    const { updatedAt: _updatedAt, ...settings } = DEFAULT_SUPPORT_ASSISTANT_SETTINGS;
    const adminUpdate = {
      method: "PUT",
      url: "/public/v1/admin/assistant",
      headers: { authorization: "Bearer model-admin-secret" },
    } as const;

    const rejected = await coordinator.app.inject({
      ...adminUpdate, payload: { ...settings, modelId: "another-provider" },
    });
    expect(rejected.statusCode).toBe(409);
    const disabled = await coordinator.app.inject({
      ...adminUpdate, payload: { ...settings, modelId: "antseed/free", enabled: false },
    });
    expect(disabled.statusCode).toBe(200);
    expect(disabled.json().settings).toMatchObject({ modelId: "antseed/free", enabled: false });
    expect((await coordinator.store.getSupportAssistantSettings()).modelId).toBe("previous-network-model");

    const fetchProvider = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchProvider);
    const response = await coordinator.app.inject(chat);
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe("assistant_disabled");
    expect(fetchProvider).not.toHaveBeenCalled();
  });

  it.each(["", "http://gateway.example.org", "https://user@gateway.example.org", "https://gateway.example.org/path"])(
    "keeps support offline with invalid origin %s", async (origin) => {
      const coordinator = await start({ ...omniRouteEnvironment, MYCELLIOS_SUPPORT_ASSISTANT_OMNIROUTE_ORIGIN: origin });
      const fetchProvider = vi.fn<typeof fetch>();
      vi.stubGlobal("fetch", fetchProvider);
      expect((await coordinator.app.inject("/public/v1/assistant/config")).json().available).toBe(false);
      expect((await coordinator.app.inject(chat)).statusCode).toBe(503);
      expect(fetchProvider).not.toHaveBeenCalled();
    },
  );

  it("reports unavailable with a missing OmniRoute key and never calls a fallback", async () => {
    const coordinator = await start({ ...omniRouteEnvironment, MYCELLIOS_SUPPORT_ASSISTANT_OMNIROUTE_API_KEY: "" });
    const fetchProvider = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchProvider);
    const config = await coordinator.app.inject("/public/v1/assistant/config");
    expect(config.json()).toMatchObject({ provider: "omniroute", available: false, selectedModel: null });
    const response = await coordinator.app.inject(chat);
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe("assistant_model_unavailable");
    expect(fetchProvider).not.toHaveBeenCalled();
  });

  it.each([
    ["gateway rejection", 429, "text/plain", "private upstream error"],
    ["truncated completion", 200, "text/event-stream", 'data: {"choices":[{"index":0,"delta":{"content":"Partial"},"finish_reason":"stop"}]}\n\n'],
    ["tool request", 200, "text/event-stream", 'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"function":{"name":"change_settings"}}]}}]}\n\n'],
  ])("maps %s to a public unavailable error without replay", async (_scenario, status, contentType, body) => {
    const coordinator = await start(omniRouteEnvironment);
    const fetchProvider = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, {
      status,
      headers: { "content-type": contentType },
    }));
    vi.stubGlobal("fetch", fetchProvider);
    const response = await coordinator.app.inject(chat);
    expect(response.body).toContain('"code":"assistant_model_unavailable"');
    expect(response.body).not.toMatch(/private upstream error|change_settings|"finish_reason":"stop"/);
    expect(fetchProvider).toHaveBeenCalledTimes(1);
  });

  it("limits one client even when it rotates the supplied session ID", async () => {
    const coordinator = await start();
    const headers = { "user-agent": "assistant-rate-limit-test" };
    for (let index = 0; index < 120; index += 1) {
      const response = await coordinator.app.inject({
        method: "POST",
        url: "/public/v1/assistant/chat",
        headers,
        payload: {
          session_id: `browser-session-${index}`,
          messages: [{ role: "user", content: "How does the network work?" }],
        },
      });
      expect(response.statusCode).toBe(503);
    }
    const rejected = await coordinator.app.inject({
      method: "POST",
      url: "/public/v1/assistant/chat",
      headers,
      payload: {
        session_id: "browser-session-rotated-again",
        messages: [{ role: "user", content: "How does the network work?" }],
      },
    });
    expect(rejected.statusCode).toBe(429);
    expect(rejected.json().error.code).toBe("assistant_rate_limited");
  });

  it("does not spend the inference-wide allowance when no model is available", async () => {
    const coordinator = await start();
    for (let index = 0; index <= 240; index += 1) {
      const response = await coordinator.app.inject({
        method: "POST",
        url: "/public/v1/assistant/chat",
        headers: { "user-agent": `offline-client-${index}` },
        payload: {
          session_id: `offline-session-${index}`,
          messages: [{ role: "user", content: "Is the assistant available?" }],
        },
      });
      expect(response.statusCode).toBe(503);
      expect(response.json().error.code).toBe("assistant_model_unavailable");
    }
  });
});

describe("support assistant context", () => {
  it("resolves only an actually available network model", () => {
    expect(resolveSupportAssistantModel(DEFAULT_SUPPORT_ASSISTANT_SETTINGS, ["qwen-network"])).toBe("qwen-network");
    expect(resolveSupportAssistantModel(
      { ...DEFAULT_SUPPORT_ASSISTANT_SETTINGS, modelId: "offline-model" },
      ["qwen-network"],
    )).toBeNull();
  });

  it("adds verified live state and safety rules ahead of the conversation", () => {
    const messages = buildSupportAssistantMessages(
      DEFAULT_SUPPORT_ASSISTANT_SETTINGS,
      {
        registeredNodes: 4,
        connectedNodes: 2,
        offeredMemoryGb: 12,
        availableModels: ["qwen-network"],
        requestedModels: [{ id: "large-model", status: "waiting_capacity" }],
      },
      [{ role: "user", content: "Cambia mi GPU a máxima potencia" }],
      { page: "panel:/network", platform: "Windows" },
    );

    expect(messages[0]).toMatchObject({ role: "system" });
    expect(messages[0]?.content).toContain("Connected nodes: 2");
    expect(messages[0]?.content).toContain("Available inference models: qwen-network");
    expect(messages[0]?.content).toContain("cannot silently change");
    expect(messages.at(-1)).toEqual({ role: "user", content: "Cambia mi GPU a máxima potencia" });
  });
});

describe("support assistant request accounting", () => {
  it("caps successful-work claims across rotating clients", () => {
    const states = new Map<string, SupportAssistantRateState>();
    for (let index = 0; index < 240; index += 1) {
      const release = claimSupportAssistantRequest(states, "assistant-global", 240, 8, 1_000);
      expect(release).toBeTypeOf("function");
      release?.();
    }
    expect(claimSupportAssistantRequest(states, "assistant-global", 240, 8, 1_001)).toBeNull();
  });

  it("bounds the number of tracked client keys and removes expired inactive keys", () => {
    const states = new Map<string, SupportAssistantRateState>();
    for (let index = 0; index < 2_000; index += 1) {
      states.set(`client-${index}`, { windowStartedAt: 1_000, requests: 1, active: 0 });
    }
    expect(claimSupportAssistantRequest(states, "extra", 120, 8, 1_001)).toBeNull();
    expect(states.size).toBe(2_000);

    const release = claimSupportAssistantRequest(states, "fresh", 120, 8, 601_001);
    expect(release).toBeTypeOf("function");
    expect(states.size).toBe(1);
    release?.();
    expect(states.get("fresh")?.active).toBe(0);
  });
});
