import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MARKETING_AGENT_URL } from "./MarketingHeader";
import { PricingPage } from "./PricingPage";

describe("Agent pricing for first-time visitors", () => {
  it("shows a monthly estimate without asking for rates or a connection", () => {
    const html = renderToStaticMarkup(<PricingPage />);
    expect(html).toContain('data-qa="pricing"');
    expect(html).not.toMatch(/provider|pricing-estimator|API key/i);
    const selected = html.match(/<button[^>]*aria-pressed="true"[^>]*>.*?<\/button>/s)?.[0];
    expect(selected).toContain("Regular");
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("$3.00");
    expect(html).toContain("$0.30");
    expect(html).toContain("$15.00");
    const body = html.split("</header>").at(-1)!.split("<footer")[0]!;
    expect(body).toContain(`href="${MARKETING_AGENT_URL}"`);
    expect(body).toContain('href="/downloads/desktop"');
  });

  it("discloses the workload and the conditions of the one-time grant", () => {
    const text = renderToStaticMarkup(<PricingPage />).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("4,000");
    expect(text).toContain("1,500");
    expect(text).toContain("$0.01");
    expect(text).toMatch(/verified.{0,100}0\.20|0\.20.{0,100}verified/i);
    expect(text).toMatch(/once|one.time/i);
  });
});
