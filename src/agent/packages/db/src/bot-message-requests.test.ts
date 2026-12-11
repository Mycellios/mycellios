import { describe, expect, it, vi } from "vitest";
import { OPEN_BOT_REQUEST_WAIT_MS, openBotMessageRequestCount } from "./bot-message-requests.js";
import type { PrismaClient } from "./client.js";

describe("openBotMessageRequestCount", () => {
  it("counts only this Mico's unsettled, recent requests with someone still asked", async () => {
    const count = vi.fn().mockResolvedValue(2);
    const prisma = { botMessageRequest: { count } } as unknown as PrismaClient;
    const now = new Date("2026-12-11T10:00:00Z");

    const open = await openBotMessageRequestCount(
      prisma,
      { spaceId: "s", userId: "u", botId: "b", threadId: "t" },
      now,
    );

    expect(open).toBe(2);
    expect(count).toHaveBeenCalledWith({
      where: {
        spaceId: "s",
        userId: "u",
        senderBotId: "b",
        senderThreadId: "t",
        settledAt: null,
        createdAt: { gte: new Date(now.getTime() - OPEN_BOT_REQUEST_WAIT_MS) },
        recipients: { some: { state: "asked" } },
      },
    });
  });
});
