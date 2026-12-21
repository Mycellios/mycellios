import type { GeoPoint } from "./network-location";

/** Approximate country centres. A worker with only a coarse edge country is drawn near it, never at a city. */
const COUNTRY_CENTRES: Record<string, GeoPoint> = {
  AD: { lon: 1.6, lat: 42.55 },
  ES: { lon: -3.7, lat: 40.2 }, PT: { lon: -8.2, lat: 39.6 }, FR: { lon: 2.4, lat: 46.6 }, GB: { lon: -2.0, lat: 53.0 },
  IE: { lon: -8.0, lat: 53.2 }, DE: { lon: 10.4, lat: 51.1 }, NL: { lon: 5.3, lat: 52.2 }, BE: { lon: 4.5, lat: 50.6 },
  LU: { lon: 6.1, lat: 49.8 }, CH: { lon: 8.2, lat: 46.8 }, AT: { lon: 14.6, lat: 47.6 }, IT: { lon: 12.6, lat: 42.8 },
  PL: { lon: 19.4, lat: 52.1 }, CZ: { lon: 15.5, lat: 49.8 }, SK: { lon: 19.7, lat: 48.7 }, HU: { lon: 19.5, lat: 47.2 },
  RO: { lon: 25.0, lat: 45.9 }, BG: { lon: 25.5, lat: 42.7 }, GR: { lon: 22.0, lat: 39.1 }, HR: { lon: 15.9, lat: 45.3 },
  SI: { lon: 14.8, lat: 46.1 }, RS: { lon: 20.9, lat: 44.0 }, UA: { lon: 31.2, lat: 49.0 }, BY: { lon: 28.0, lat: 53.7 },
  LT: { lon: 23.9, lat: 55.2 }, LV: { lon: 24.6, lat: 56.9 }, EE: { lon: 25.0, lat: 58.6 }, FI: { lon: 25.7, lat: 62.0 },
  SE: { lon: 16.0, lat: 60.1 }, NO: { lon: 9.0, lat: 61.0 }, DK: { lon: 9.5, lat: 56.0 }, IS: { lon: -19.0, lat: 64.9 },
  TR: { lon: 35.2, lat: 39.0 }, RU: { lon: 40.0, lat: 56.0 }, IL: { lon: 34.9, lat: 31.4 }, AE: { lon: 54.3, lat: 24.0 },
  SA: { lon: 45.1, lat: 24.0 }, EG: { lon: 30.8, lat: 26.8 }, MA: { lon: -7.1, lat: 31.8 }, DZ: { lon: 2.6, lat: 28.0 },
  TN: { lon: 9.5, lat: 34.0 }, NG: { lon: 8.7, lat: 9.1 }, KE: { lon: 37.9, lat: 0.0 }, ZA: { lon: 24.0, lat: -29.0 },
  IN: { lon: 78.9, lat: 21.0 }, PK: { lon: 69.3, lat: 30.4 }, BD: { lon: 90.4, lat: 23.7 }, CN: { lon: 104.2, lat: 35.9 },
  HK: { lon: 114.2, lat: 22.3 }, TW: { lon: 121.0, lat: 23.7 }, JP: { lon: 138.3, lat: 36.2 }, KR: { lon: 127.8, lat: 36.5 },
  SG: { lon: 103.8, lat: 1.35 }, MY: { lon: 102.0, lat: 4.2 }, TH: { lon: 101.0, lat: 15.9 }, VN: { lon: 108.3, lat: 14.1 },
  ID: { lon: 113.9, lat: -0.8 }, PH: { lon: 121.8, lat: 12.9 }, AU: { lon: 134.5, lat: -25.7 }, NZ: { lon: 172.5, lat: -41.5 },
  US: { lon: -98.6, lat: 39.8 }, CA: { lon: -106.3, lat: 56.1 }, MX: { lon: -102.6, lat: 23.6 }, GT: { lon: -90.2, lat: 15.8 },
  CR: { lon: -84.0, lat: 9.7 }, PA: { lon: -80.8, lat: 8.5 }, CU: { lon: -79.5, lat: 21.5 }, DO: { lon: -70.2, lat: 18.7 },
  PR: { lon: -66.5, lat: 18.2 }, CO: { lon: -74.3, lat: 4.6 }, VE: { lon: -66.6, lat: 6.4 }, EC: { lon: -78.2, lat: -1.8 },
  PE: { lon: -75.0, lat: -9.2 }, BO: { lon: -63.6, lat: -16.3 }, CL: { lon: -71.5, lat: -35.7 }, AR: { lon: -63.6, lat: -38.4 },
  UY: { lon: -55.8, lat: -32.5 }, PY: { lon: -58.4, lat: -23.4 }, BR: { lon: -51.9, lat: -14.2 },
};

/** Spreads several workers of one country around its centre, deterministically per worker id. */
export function placeByCountry(country: string | null | undefined, workerId: string): GeoPoint | null {
  const centre = country ? COUNTRY_CENTRES[country.toUpperCase()] : undefined;
  if (!centre) return null;
  // The usual spread would place Andorran nodes outside the country.
  if (country?.toUpperCase() === "AD") return centre;
  let hash = 2166136261;
  for (let index = 0; index < workerId.length; index += 1) hash = Math.imul(hash ^ workerId.charCodeAt(index), 16777619);
  const angle = ((hash >>> 0) % 360) * Math.PI / 180;
  const distance = 0.6 + (((hash >>> 9) % 100) / 100) * 1.6;
  return { lon: centre.lon + Math.cos(angle) * distance, lat: centre.lat + Math.sin(angle) * distance * 0.7 };
}
