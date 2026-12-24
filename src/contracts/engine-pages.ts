/** Private console pages, intentionally absent from marketing discovery. */
export const ENGINE_PATHS = ["/engine", "/engine/models", "/engine/keys", "/engine/devices", "/engine/billing"] as const;

export function isEnginePath(path: string): boolean {
  return ENGINE_PATHS.some(route => route === path);
}
