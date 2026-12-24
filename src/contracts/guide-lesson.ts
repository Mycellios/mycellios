import { GUIDE_SLUGS } from "./guide-paths.js";
/** Public editorial content. Keep translations paired; no account or runtime data. */
export interface MarketingGuide {
  path: string;
  category: "start" | "models" | "automation" | "network" | "dev";
  scene: string;
  sample?: string;
  language: "en" | "es";
  alternate: string;
  title: string;
  description: string;
  sections: readonly { title: string; paragraphs: readonly string[] }[];
}

type Lesson = Pick<MarketingGuide, "title" | "description" | "sections" | "sample">;

export function pair(slug: keyof typeof GUIDE_SLUGS, category: MarketingGuide["category"], scene: string, en: Lesson, es: Lesson): MarketingGuide[] {
  const english = "/guides/" + slug;
  const spanish = "/es/guias/" + GUIDE_SLUGS[slug];
  return [
    { ...en, category, scene, language: "en", path: english, alternate: spanish },
    { ...es, category, scene, language: "es", path: spanish, alternate: english },
  ];
}
