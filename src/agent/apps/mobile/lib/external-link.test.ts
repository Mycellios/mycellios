import { describe, expect, it } from "vitest";
import { externalHttpUrl, requireExternalHttpUrl, UnsafeExternalLinkError } from "./external-link.js";

describe("externalHttpUrl", () => {
  it("keeps http and https web addresses", () => {
    expect(externalHttpUrl("https://discord.com/oauth2/authorize?client_id=1")).toBe(
      "https://discord.com/oauth2/authorize?client_id=1",
    );
    expect(externalHttpUrl("  http://192.168.1.4:8787/callback ")).toBe(
      "http://192.168.1.4:8787/callback",
    );
  });

  it.each([
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "file:///etc/passwd",
    "intent://scan/#Intent;scheme=zxing;end",
    "mycellios://settings",
    "data:text/html,<script>alert(1)</script>",
    "mailto:someone@example.com",
    "//example.com/path",
    "not a url",
    "https://",
    "",
    null,
    undefined,
  ])("refuses %s", (value) => {
    expect(externalHttpUrl(value)).toBeNull();
  });

  it("throws a readable error for refused links", () => {
    expect(() => requireExternalHttpUrl("intent://x")).toThrow(UnsafeExternalLinkError);
    expect(requireExternalHttpUrl("https://example.com")).toBe("https://example.com/");
  });
});
