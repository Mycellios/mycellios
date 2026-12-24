import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarketingFooter, MarketingHeader } from "./MarketingHeader";
import { renderJournalFooter, renderJournalNavigation } from "../../../src/coordinator/content-hub-navigation";
import { MARKETING_BRAND_PATHS, MARKETING_EXPLORE_LINKS, MARKETING_LEGAL_LINKS, MARKETING_PRIMARY_LINKS, MARKETING_SOCIAL_LINKS, marketingDestination } from "../../../src/contracts/marketing-navigation";

function navigationLinks(markup: string, className: string) {
  const section = markup.match(new RegExp(`<nav class="${className}"[^>]*>([\\s\\S]*?)</nav>`))![1]!;
  return [...section.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map(match => ({ href: match[1], label: match[2]!.replace(/<[^>]+>/g, "") }));
}

describe("shared public marketing navigation", () => {
  it("keeps desktop and mobile destinations identical in React and the server-rendered journal", () => {
    const react = renderToStaticMarkup(<MarketingHeader />), journal = renderJournalNavigation();
    const expected = [...MARKETING_PRIMARY_LINKS, ...MARKETING_EXPLORE_LINKS].map(({ href, label }) => ({ href, label }));
    expect(expected[1]).toEqual({ label: "Engine", href: "/?product=engine" });
    for (const markup of [react, journal]) {
      expect(navigationLinks(markup, "marketing-desktop-nav")).toEqual(expected);
      expect(navigationLinks(markup, "marketing-mobile-nav").slice(0, expected.length)).toEqual(expected);
      expect(markup).toContain('class="marketing-mobile-menu"');
      expect(markup).toContain('aria-label="Open Explore menu"');
      expect(markup).toContain('data-variant="navigation"');
      expect(markup.match(/href="\/engine"/g)).toHaveLength(1);
      const actions = markup.split('<div class="marketing-header-actions">')[1]!;
      const [consoleLink, statsLink] = actions.split("</a>");
      expect(consoleLink).toContain('href="/engine"');
      expect(consoleLink).toContain('aria-label="Engine console"');
      expect(consoleLink).toContain('data-variant="secondary"');
      expect(consoleLink).toContain('data-size="sm"');
      expect(consoleLink).toMatch(/^<a [^>]*>Console$/);
      expect(statsLink).toMatch(/^<a [^>]*href="\/network"[^>]*>Stats$/);
      expect(markup).not.toContain('>Login</a>');
      expect(markup).not.toContain('href="/create"');
      expect(markup).not.toContain("#build-api");
      expect(markup).not.toContain('href="/spore"');
      expect(markup).not.toContain('$SPORE');
      expect(markup).not.toContain('href="/spore/rewards"');
      expect(markup).toContain('href="/earn"');
      expect(markup).not.toContain('href="/blog"');
    }
  });

  it("gives the React and server-rendered journal footers the same legal links", () => {
    const legal = (markup: string) => [...markup.match(/<nav class="marketing-footer-legal"[^>]*>([\s\S]*?)<\/nav>/)![1]!.matchAll(/href="([^"]+)"[^>]*>([^<]+)</g)].map(match => ({ href: match[1], label: match[2] }));
    const expected = MARKETING_LEGAL_LINKS.map(({ href, label }) => ({ href, label }));
    expect(legal(renderToStaticMarkup(<MarketingFooter />))).toEqual(expected);
    expect(legal(renderJournalFooter())).toEqual(expected);
  });

  it("keeps the paper bar by default and continues dark canvases only when asked", () => {
    expect(renderToStaticMarkup(<MarketingHeader />)).not.toContain("data-tone");
    const dark = renderToStaticMarkup(<MarketingHeader active="network" tone="dark" />);
    expect(dark).toContain('data-tone="dark"');
    expect(navigationLinks(dark, "marketing-desktop-nav")).toEqual(navigationLinks(renderToStaticMarkup(<MarketingHeader active="network" />), "marketing-desktop-nav"));
  });

  it("uses the same official social marks and accessible link labels on both surfaces", () => {
    for (const markup of [renderToStaticMarkup(<MarketingHeader />), renderJournalNavigation()]) {
      for (const social of MARKETING_SOCIAL_LINKS) {
        expect(markup).toContain(`href="${social.href}"`);
        expect(markup).toContain(`aria-label="${social.label}"`);
        expect(markup).toContain(`d="${MARKETING_BRAND_PATHS[social.icon]}"`);
      }
    }
  });

  it("preserves first-party destinations from the stats subdomain without rewriting external links", () => {
    expect(marketingDestination("/blog", "stats.mycellios.com")).toBe("https://www.mycellios.com/blog");
    expect(marketingDestination("/earn", "127.0.0.1")).toBe("/earn");
    expect(marketingDestination("https://x.com/mycellios", "stats.mycellios.com")).toBe("https://x.com/mycellios");
  });
});
