// Routing is loaded on every page. Keep lesson bodies out of this module.
export const GUIDE_SLUGS = {
  "get-started": "empezar",
  "models-and-credits": "modelos-y-creditos",
  "contribute-compute": "aportar-potencia",
  "conversations": "conversaciones",
  "files": "archivos",
  "projects": "proyectos",
  "local-models": "modelos-locales",
  "images": "imagenes",
  "video": "video",
  "voice": "voz",
  "backups": "modelos-de-respaldo",
  "routines": "rutinas",
  "integrations": "integraciones",
  "memory": "memoria",
  "wallet": "monedero",
  "costs": "costes",
  "api": "api",
  "python": "python",
  "javascript": "javascript",
  "api-errors": "errores-api",
} as const;

export const MARKETING_GUIDE_PATHS = [
  "/guides", "/es/guias",
  ...Object.entries(GUIDE_SLUGS).flatMap(([en, es]) => ["/guides/" + en, "/es/guias/" + es]),
];
