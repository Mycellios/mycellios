import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { HomeLiveStats, NetworkActivity } from "./HomeLiveStats";

it("does not invent figures before a public snapshot arrives", () => {
  expect(renderToStaticMarkup(<HomeLiveStats />)).toBe("");
});

it("keeps the cumulative total visible while the network is idle", () => {
  const markup = renderToStaticMarkup(<NetworkActivity figures={{ completedJobs: 131906, registered: 14, online: 0 }} />);
  expect(markup).toContain("131,906");
  expect(markup).toContain("tasks completed");
  expect(markup).toContain("14 registered nodes · None online");
  expect(markup).toContain('data-online="false"');
  expect(markup).toContain('href="/stats"');
});

it.each([
  [0, 0, "No nodes registered"],
  [1, 0, "1 registered node · Offline"],
  [1, 1, "1 node online"],
  [14, 3, "3 of 14 nodes online"],
] as const)("reports %i registered and %i online", (registered, online, status) => {
  const markup = renderToStaticMarkup(<NetworkActivity figures={{ completedJobs: 1, registered, online }} />);
  expect(markup).toContain("task completed");
  expect(markup).toContain(status);
  expect(markup).toContain(`data-online="${online > 0}"`);
});

it("keeps the same snapshot without loading the Agent illustration in Engine", () => {
  const figures = { completedJobs: 1234, registered: 12, online: 3 };
  const engine = renderToStaticMarkup(<NetworkActivity engine figures={figures} />);
  expect(engine).toContain("1,234");
  expect(engine).toContain("3 of 12 nodes online");
  expect(engine).not.toContain("<img");
  expect(renderToStaticMarkup(<NetworkActivity figures={figures} />)).toContain("network-glade.webp");
});
