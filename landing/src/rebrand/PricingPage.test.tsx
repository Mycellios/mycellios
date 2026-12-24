import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MARKETING_AGENT_URL } from "./MarketingHeader";
import { PricingPage } from "./PricingPage";

describe("Agent pricing before the catalog arrives", () => {
  it("explains app pricing and one-time top-ups independently of model rates", () => {
    const html = renderToStaticMarkup(<PricingPage />);
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toMatch(/free to start/i);
    expect(text).toMatch(/\$\s*0\b/);
    expect(text).toMatch(/no subscription/i);
    for (const amount of [5, 10, 20, 50]) expect(text).toContain("$" + amount);
    expect(html).toContain("mico-studio.webp");
    expect(html).not.toContain("/v1/wallet/checkout");
  });

  it("never quotes a stale or invented AI usage price", () => {
    const html = renderToStaticMarkup(<PricingPage />);
    expect(html).toContain('data-qa="pricing"');
    const body = html.split("<footer")[0]!;
    expect(body).not.toMatch(/provider|pricing-estimator|API key|\$3\.00|\$0\.00|\$0\.01/);
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("Checking current rates");
    for (const task of ["Email", "Research", "Coding"]) expect(html).toContain(task);
    expect(body).toContain(`href="${MARKETING_AGENT_URL}"`);
    expect(body).toContain('href="/downloads/desktop"');
    expect(body).toContain("Qwen3-0.6B");
    expect(body).toContain("verified new accounts");
    expect(body).toContain("0.20 promotional Credits");
  });
});
