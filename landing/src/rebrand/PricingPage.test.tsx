import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MARKETING_AGENT_URL } from "./MarketingHeader";
import { PricingPage } from "./PricingPage";

describe("Agent pricing before the catalog arrives", () => {
  it("shows the sample but never quotes a stale or invented price", () => {
    const html = renderToStaticMarkup(<PricingPage />);
    expect(html).toContain('data-qa="pricing"');
    expect(html).not.toMatch(/provider|pricing-estimator|API key|\$3\.00|\$0\.00|\$0\.01/);
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("Checking current rates");
    for (const task of ["Email", "Research", "Coding"]) expect(html).toContain(task);
    const body = html.split("</header>").at(-1)!.split("<footer")[0]!;
    expect(body).toContain(`href="${MARKETING_AGENT_URL}"`);
    expect(body).toContain('href="/downloads/desktop"');
    expect(body).toContain("Qwen3-0.6B");
    expect(body).toContain("verified new accounts");
    expect(body).toContain("0.20 promotional Credits");
  });
});
