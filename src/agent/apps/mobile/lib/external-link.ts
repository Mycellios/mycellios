/**
 * Links that settings, integrations and connection flows hand to the system
 * browser come from the server or a third party. Only plain web addresses may
 * leave the app: `javascript:`, `file:`, `intent:` and custom app schemes are
 * refused so a bad link cannot start another app or run script.
 */
export function externalHttpUrl(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (!parsed.hostname) return null;
  return parsed.toString();
}

export class UnsafeExternalLinkError extends Error {
  constructor() {
    super("This link cannot be opened.");
    this.name = "UnsafeExternalLinkError";
  }
}

/** Returns the web address to open, or throws when it is not http(s). */
export function requireExternalHttpUrl(value: string | null | undefined): string {
  const safe = externalHttpUrl(value);
  if (!safe) throw new UnsafeExternalLinkError();
  return safe;
}
