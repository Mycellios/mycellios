import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { IntegrationPage } from "./IntegrationPage";

/** The page only reads the pathname; a minimal window keeps this a plain server render. */
function renderAt(path: string): string {
  vi.stubGlobal("window", { location: { pathname: path, search: "", hash: "" }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  try { return renderToStaticMarkup(<IntegrationPage />); } finally { vi.unstubAllGlobals(); }
}

describe("IntegrationPage", () => {
  it("shows the address, steps, FAQ and the deep link into the Agent", () => {
    const html = renderAt("/integrations/postiz");
    expect(html).toContain("<h1");
    expect(html).toMatch(/<h1[^>]*>Postiz for your Mico/);
    expect(html).toMatch(/data-testid="integration-endpoint">https:\/\//);
    expect(html).toContain('href="https://www.mycellios.com/agent/app?view=marketplace&amp;market=apps&amp;integration=postiz"');
    expect(html).toContain("integration-steps");
    expect(html).toContain("<dt>");
    expect(html).not.toContain("{name}");
  });

  it("lists every guide on the index and falls back to it for an unknown slug", () => {
    const index = renderAt("/integrations");
    expect(index).toContain('href="/integrations/composio-connect"');
    expect(index).toContain('href="/integrations/postiz"');
    expect(renderAt("/integrations/not-a-real-app")).toMatch(/<h1[^>]*>Integrations for your Mico/);
  });
});
