import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MARKETING_INTEGRATIONS, MARKETING_INTEGRATION_PATHS, agentIntegrationUrl, integrationPath, integrationText, marketingIntegration, publicIntegrationFaq,
} from "../src/contracts/marketing-integrations.js";
import { MARKETING_INDEXABLE_PATHS } from "../src/contracts/marketing-pages.js";
import { canonicalUrl, LANDING_SEO_PATHS, seoLanguageLinks, seoMarkdownPath, seoPageForPath } from "../landing/src/seo.js";
import { publicSeoResources, renderPublicSitemap } from "../landing/src/seo-resources.js";
import { resolveLandingSurface } from "../landing/src/routing.js";

describe("public integration pages", () => {
  it("list every built-in guide in the indexable paths, sitemap and generated paths", () => {
    expect(MARKETING_INTEGRATIONS.map(item => item.slug)).toEqual(["composio-connect", "postiz", "typefully", "buffer", "blotato", "trypost", "bulkpublish", "metricool", "restream"]);
    const sitemap = renderPublicSitemap();
    for (const path of MARKETING_INTEGRATION_PATHS) {
      expect(MARKETING_INDEXABLE_PATHS).toContain(path);
      expect(LANDING_SEO_PATHS).toContain(path);
      expect(sitemap).toContain(`<loc>https://www.mycellios.com${path}</loc>`);
      expect(resolveLandingSurface(path, "")).toBe("integration");
    }
    expect(MARKETING_INTEGRATION_PATHS).toContain("/integrations");
    expect(resolveLandingSurface("/integrations/not-published", "")).toBe("landing");
  });

  it("gives each page a self canonical, English only, indexable metadata and a Markdown copy", () => {
    const resources = publicSeoResources();
    const titles = new Set<string>();
    for (const path of MARKETING_INTEGRATION_PATHS) {
      const page = seoPageForPath(path);
      expect(page.canonicalPath).toBe(path);
      expect(canonicalUrl(page)).toBe(`https://www.mycellios.com${path}`);
      expect(page.robots).toMatch(/^index/);
      expect(seoLanguageLinks(page)).toEqual([]);
      expect(titles.has(page.title)).toBe(false);
      titles.add(page.title);
      expect(resources.get(seoMarkdownPath(page))!.body).toContain(page.staticContent!.heading);
    }
  });

  it("states the server address, steps, prompts, FAQ and sources of each app in the static content", () => {
    for (const item of MARKETING_INTEGRATIONS) {
      const content = seoPageForPath(integrationPath(item.slug)).staticContent!;
      const paragraphs = content.sections!.flatMap(section => section.paragraphs);
      expect(paragraphs).toContain(item.endpoint);
      for (const step of item.steps) expect(paragraphs.join("\n")).toContain(integrationText(step, item.name));
      for (const prompt of item.prompts) expect(paragraphs).toContain(integrationText(prompt, item.name));
      for (const entry of publicIntegrationFaq(item)) expect(paragraphs).toContain(`${entry.question} ${entry.answer}`);
      expect(content.sections!.map(section => section.title)).toContain("Sources");
      expect(content.links).toContainEqual({ href: agentIntegrationUrl(item.slug), label: `Open ${item.name} in Mycellios` });
      expect(content.links).toContainEqual({ href: item.website, label: `${item.name} website` });
    }
  });

  it("publishes FAQPage structured data that matches the visible questions", () => {
    for (const item of MARKETING_INTEGRATIONS) {
      const graph = (seoPageForPath(integrationPath(item.slug)).structuredData as { "@graph": { "@type": string; mainEntity?: { name: string; acceptedAnswer: { text: string } }[] }[] })["@graph"];
      const faq = graph.find(node => node["@type"] === "FAQPage")!;
      expect(faq.mainEntity!.map(entry => [entry.name, entry.acceptedAnswer.text])).toEqual(publicIntegrationFaq(item).map(entry => [entry.question, entry.answer]));
      expect(graph.map(node => node["@type"])).toContain("BreadcrumbList");
    }
  });

  it("keeps the generated static sitemap and AI references equal to the contract", () => {
    const resources = publicSeoResources();
    for (const file of ["sitemap.xml", "llms.txt", "llms-full.txt"]) expect(readFileSync(`landing/public/${file}`, "utf8")).toBe(resources.get(`/${file}`)!.body);
    expect(resources.get("/llms.txt")!.body).toContain("https://www.mycellios.com/integrations/composio-connect");
  });

  it("uses real, unique public links and the same server address the Agent connects to", () => {
    const origins = new Set<string>();
    for (const item of MARKETING_INTEGRATIONS) {
      for (const url of [item.website, item.privacyUrl, item.termsUrl, item.endpoint, ...item.sources.map(source => source.url)]) {
        const parsed = new URL(url);
        expect(parsed.protocol, url).toBe("https:");
        expect(parsed.username + parsed.password, url).toBe("");
      }
      expect(origins.has(item.endpoint)).toBe(false);
      origins.add(item.endpoint);
      expect(item.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(marketingIntegration(item.slug)).toBe(item);
    }
    expect(agentIntegrationUrl("composio-connect")).toBe("https://www.mycellios.com/agent/app?view=marketplace&market=apps&integration=composio-connect");
  });
});
