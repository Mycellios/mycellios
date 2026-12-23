import { expect, it } from "vitest";
import type { NetworkSnapshot } from "../NetworkPage";
import { globeActivity } from "./contribution-globe";

it("never infers a location or a connection from a job alone", () => {
  const workers = [
    { id: "a", region: "auto", country: "AD", connected: true },
    { id: "b", region: "auto", connected: true },
    { id: "c", region: "Madrid", connected: false },
    { id: "d", region: "Paris", connected: true },
  ];
  const jobs = workers.map(({id}) => ({ workerId: id, status: id === "d" ? "completed" : "running" }));
  const { markers } = globeActivity({ workers, jobs } as unknown as NetworkSnapshot, null);
  expect(markers.map(m => m.busy)).toEqual([true, false]);
  expect(markers.every(m => !m.muse)).toBe(true);
});

it("distinguishes unavailable, idle and busy Muse observations", () => {
  expect(globeActivity(null, null).markers).toEqual([]);
  expect(globeActivity(null, 0).markers).toMatchObject([{ muse: true, busy: false }]);
  expect(globeActivity(null, 42).markers).toMatchObject([{ muse: true, busy: true }]);
});
