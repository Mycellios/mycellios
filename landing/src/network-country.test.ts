import { describe, expect, it } from "vitest";
import { placeByCountry } from "./network-country";

describe("country placement", () => {
  it("places a worker near its country centre, stable per id and never for unknown countries", () => {
    const first = placeByCountry("ES", "wrk_a");
    expect(first).toEqual(placeByCountry("es", "wrk_a"));
    expect(Math.abs(first!.lon + 3.7)).toBeLessThan(2.5);
    expect(Math.abs(first!.lat - 40.2)).toBeLessThan(2);
    expect(placeByCountry("ZZ", "wrk_a")).toBeNull();
    expect(placeByCountry(null, "wrk_a")).toBeNull();
  });
});
