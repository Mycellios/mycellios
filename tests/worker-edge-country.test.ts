import { describe, expect, it } from "vitest";
import { edgeCountry } from "../src/coordinator/worker-edge-country.js";

describe("coarse worker country", () => {
  it("accepts only a two-letter edge country", () => {
    expect(edgeCountry("es")).toBe("ES");
    expect(edgeCountry(["FR", "DE"])).toBe("FR");
    expect(edgeCountry("XX")).toBeNull();
    expect(edgeCountry("T1")).toBeNull();
    expect(edgeCountry("Madrid")).toBeNull();
    expect(edgeCountry(undefined)).toBeNull();
  });

});
