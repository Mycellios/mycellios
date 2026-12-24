import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canonicalUrl,
  INDEXABLE_SEO_PATHS,
  LANDING_SEO_PATHS,
  SEO_PAGES,
  seoPageForPath,
  type SeoPath,
} from "../landing/src/seo.js";

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("landing SEO contract", () => {
  it("indexes the changelog at its own canonical route", () => {
    const page = seoPageForPath("/changelog");
    expect(page.title).toBe("Changelog & release notes | Mycellios");
    expect(canonicalUrl(page)).toBe("https://www.mycellios.com/changelog");
    expect(LANDING_SEO_PATHS).toContain("/changelog");
    expect(INDEXABLE_SEO_PATHS).toContain("/changelog");
  });
  it("distinguishes public Stats from explicit operational console views", () => {
    expect(seoPageForPath("/dashboard").title).toBe("Mycellios Stats dashboard");
    expect(seoPageForPath("/dashboard", "?view=overview").title).toBe("Mycellios network console");
    expect(seoPageForPath("/dashboard", "?view=nodes").robots).toContain("noindex");
  });
  it("keeps Stats discoverable without depending on an unactivated subdomain", () => {
    const stats = SEO_PAGES["/stats"];
    expect(canonicalUrl(stats)).toBe("https://www.mycellios.com/stats");
    expect(stats.structuredData).toMatchObject({ url: canonicalUrl(stats) });
    expect(read("landing/public/sitemap.xml")).not.toContain("https://stats.mycellios.com/");
    expect(read("landing/public/llms.txt")).toContain("https://www.mycellios.com/stats");
  });
  it("shares the versioned, correctly sized brand card before JavaScript runs", () => {
    const html = read("landing/index.html");
    const source = read("landing/src/seo.ts");
    const image = readFileSync(new URL("../landing/public/assets/brand/og-network-v2.png", import.meta.url));
    expect([...image.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(image.readUInt32BE(16)).toBe(1200);
    expect(image.readUInt32BE(20)).toBe(630);
    expect(image.length).toBeLessThan(2_000_000);
    for (const key of ["og:image", "twitter:image"]) {
      expect(html).toContain(`${key}" content="https://www.mycellios.com/assets/brand/og-network-v2.png`);
    }
    expect(html).toContain('property="og:image:width" content="1200"');
    expect(html).toContain('property="og:image:height" content="630"');
    expect(html).toContain('name="twitter:image:alt"');
    expect(source).toContain("/assets/brand/og-network-v2.png");
    expect(html).not.toContain("/assets/brand/og-image.png");
  });

  it("uses unique titles and canonical URLs for every route", () => {
    const paths = Object.keys(SEO_PAGES) as SeoPath[];
    const titles = paths.map((path) => SEO_PAGES[path]!.title);
    const canonicals = paths.map((path) => canonicalUrl(SEO_PAGES[path]!));

    expect(new Set(titles).size).toBe(titles.length);
    expect(new Set(canonicals).size).toBe(canonicals.length);
    expect(SEO_PAGES["/admin"].robots).toContain("noindex");
    expect(SEO_PAGES["/account"].robots).toContain("noindex");
    expect(SEO_PAGES["/dashboard"].robots).toContain("noindex");
    expect(LANDING_SEO_PATHS).toContain("/account");
    expect(LANDING_SEO_PATHS).toContain("/dashboard");
    expect(LANDING_SEO_PATHS).not.toContain("/spore/rewards");
    expect(seoPageForPath("/spore/rewards/")).toBe(SEO_PAGES["/earn"]);
    for (const path of ["/spore"] as const) {
      expect(seoPageForPath(path)).toBe(SEO_PAGES[path]);
      expect(SEO_PAGES[path]!.robots).toContain("noindex");
      expect("structuredData" in SEO_PAGES[path]).toBe(false);
      expect(LANDING_SEO_PATHS).toContain(path);
    }
    for (const path of INDEXABLE_SEO_PATHS) {
      expect(SEO_PAGES[path]!.robots).toMatch(/^index,/);
      expect(SEO_PAGES[path]!.structuredData).toBeDefined();
    }
  });

  it("publishes exactly the indexable canonical URLs in the sitemap", () => {
    const sitemap = read("landing/public/sitemap.xml");
    const urls = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1]);
    const expected = [
      ...INDEXABLE_SEO_PATHS.map((path) => canonicalUrl(SEO_PAGES[path]!)),
      `${canonicalUrl(SEO_PAGES["/"])}downloads/desktop`,
      `${canonicalUrl(SEO_PAGES["/"])}blog`,
    ];

    expect(urls).toEqual(expected);
    expect(sitemap).not.toContain(canonicalUrl(SEO_PAGES["/admin"]));
    expect(sitemap).not.toContain("https://mycellios.com/");
  });

  it("keeps crawlers away from operational endpoints without hiding admin noindex", () => {
    const robots = read("landing/public/robots.txt");

    expect(robots).toContain("Sitemap: https://www.mycellios.com/sitemap.xml");
    expect(robots).toMatch(/User-agent:\s*OAI-SearchBot[\s\S]*?Allow:\s*\//);
    expect(robots).toMatch(/User-agent:\s*OAI-SearchBot[\s\S]*?Disallow:\s*\/internal\//);
    expect(robots).toContain("Disallow: /internal/");
    expect(robots).toContain("Disallow: /mobile/v1/");
    expect(robots).toContain("Disallow: /public/v1/");
    expect(robots).toContain("Disallow: /v1/");
    expect(robots).not.toContain("Disallow: /admin");
  });

  it("publishes an agent guide that links only to public product and evidence pages", () => {
    const guide = read("landing/public/llms.txt");

    expect(guide).toMatch(/^# mycellios/m);
    expect(guide).toContain("https://www.mycellios.com/network");
    expect(guide).toContain("https://github.com/Mycellios/mycellios/blob/main/docs/STATUS_AND_EVIDENCE.md");
    expect(guide).not.toMatch(/\/internal\/|\/public\/v1\/|\/v1\/|\/admin/);
    expect(guide).toContain("not established as general production capabilities");
  });

  it("links route documents to the agent guide before JavaScript runs", () => {
    const html = read("landing/index.html");

    expect(html).toContain('<link rel="describedby" href="https://www.mycellios.com/llms.txt" />');
  });

  it("ships universal browser-worker metadata before JavaScript runs", () => {
    const mobileHtml = read("src/mobile/index.html");
    const landingHtml = read("landing/index.html");
    const mobile = SEO_PAGES["/browser/"];

    expect(mobileHtml).toContain(`<title>${mobile.title}</title>`);
    expect(mobileHtml).toContain(`content="${mobile.description}"`);
    expect(mobileHtml).toContain(`href="${canonicalUrl(mobile)}"`);
    expect(mobileHtml).toContain('<link rel="describedby" href="https://www.mycellios.com/llms.txt" />');
    expect(mobileHtml).toContain('id="seo-structured-data"');
    const mobileStructuredData = mobileHtml.match(/<script\b[^>]*id="seo-structured-data"[^>]*>([\s\S]*?)<\/script>/)?.[1];
    const landingStructuredData = landingHtml.match(/<script\b[^>]*id="seo-structured-data"[^>]*>([\s\S]*?)<\/script>/)?.[1];
    expect(JSON.parse(mobileStructuredData ?? "null")).toBeTruthy();
    expect(JSON.parse(landingStructuredData ?? "null")).toBeTruthy();
    expect(mobileStructuredData).not.toMatch(/"price"\s*:/);
    expect(landingStructuredData).not.toMatch(/"price"\s*:/);
    expect(mobile.staticContent).toBeDefined();
    expect(mobileHtml).toContain(`<h1>${mobile.staticContent!.heading}</h1>`);
    for (const paragraph of mobile.staticContent!.paragraphs) {
      expect(mobileHtml).toContain(`<p>${paragraph}</p>`);
    }
  });

  it("provides specific static content for every indexable page before JavaScript runs", () => {
    for (const path of INDEXABLE_SEO_PATHS) {
      const page = SEO_PAGES[path]!;
      expect(page.staticContent, `${path} static copy`).toBeDefined();
      expect(page.staticContent!.heading.trim()).not.toBe("");
      expect(page.staticContent!.paragraphs.length).toBeGreaterThanOrEqual(2);
      expect(page.staticContent!.links.length).toBeGreaterThan(0);
    }
  });

  it("does not publish an unverified zero price in application structured data", () => {
    for (const path of ["/", "/downloads", "/browser/"] as const) {
      expect(JSON.stringify(SEO_PAGES[path]!.structuredData)).not.toMatch(/"price"\s*:/);
    }
  });
});
