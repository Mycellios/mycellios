import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MARKETING_AGENT_URL } from "./MarketingHeader";
import { PricingPage } from "./PricingPage";

describe("Agent pricing for first-time visitors", () => {
  it("offers both payment paths before the optional rate calculator", () => {
    const html = renderToStaticMarkup(<PricingPage />);
    expect(html).toContain('data-qa="pricing"');
    const calculator = html.match(/<details[^>]*pricing-estimator[^>]*>/);
    expect(calculator).not.toBeNull();
    expect(calculator?.[0]).not.toMatch(/\sopen(?:[\s=>])/);
    const intro = html.slice(html.indexOf('class="pricing-hero"'), calculator?.index);
    expect(intro).toContain("Mycellios Credits");
    expect(intro).toContain("My own provider");
    expect(intro).toContain(`href="${MARKETING_AGENT_URL}"`);
    expect(html).toContain('href="/guides/models-and-credits"');
    const closing = html.split('class="pricing-close"')[1]?.split("</section>")[0];
    expect(closing).toContain('href="/downloads/desktop"');
    expect(closing).toContain(`href="${MARKETING_AGENT_URL}"`);
  });

  it("labels the fee example and keeps the welcome grant conditional", () => {
    const text = renderToStaticMarkup(<PricingPage />).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("not a price per task");
    expect(text).toMatch(/external AI models managed by Mycellios.{0,90}4%/);
    expect(text).toContain("network have their own rates without that fee");
    expect(text).toContain("1.04 Credits");
    expect(text).toMatch(/verified.{0,100}0\.20|0\.20.{0,100}verified/i);
    expect(text).toMatch(/once|one.time/i);
  });
});
