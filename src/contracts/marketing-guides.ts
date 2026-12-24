import { essentials } from "./guide-essentials.js";
import { workspace } from "./guide-workspace.js";
import { workflows } from "./guide-workflows.js";
import type { MarketingGuide } from "./guide-lesson.js";

export type { MarketingGuide } from "./guide-lesson.js";
export { MARKETING_GUIDE_PATHS } from "./guide-paths.js";

export const MARKETING_GUIDES: readonly MarketingGuide[] = [
  ...essentials, ...workspace, ...workflows,
];

export const GUIDE_INDEXES = [
  { path: "/guides", language: "en", alternate: "/es/guias", title: "Mycellios guides", description: "Practical guides to Micos, model providers, AI Credits and contributing compute. Choose a workflow and understand its requirements." },
  { path: "/es/guias", language: "es", alternate: "/guides", title: "Guías de Mycellios", description: "Guías prácticas sobre Micos, proveedores de modelos, Créditos para IA y contribución de potencia. Elige cómo trabajar y conoce sus requisitos." },
] as const;
