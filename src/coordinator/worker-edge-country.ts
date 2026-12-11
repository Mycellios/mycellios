/** Accepts only a two-letter country code from the edge (Cloudflare); unknown markers are dropped. */
export function edgeCountry(header: string | string[] | undefined): string | null {
  const value = (Array.isArray(header) ? header[0] : header)?.trim().toUpperCase();
  return value && /^[A-Z]{2}$/.test(value) && value !== "XX" ? value : null;
}
