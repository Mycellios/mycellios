// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Run, TaskCost } from "@rakazo/contracts";
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({
  t: (s: TemplateStringsArray, ...v: unknown[]) => s.reduce((text, part, index) => text + part + (v[index] ?? ""), ""),
  i18n: { locale: "en" },
}) }));
vi.mock("../pages/shell/task-cost-footer", () => ({ TaskCostFooter: ({cost}: {cost: TaskCost}) => <div data-cost-state={cost.state}>{cost.amountUsd}</div> }));
import { RunExecutionDetails } from "./RunExecutionDetails";
const run = { id: "run-a", modelId: "actual-model", modelProvider: "actual-provider", startedAt: "2026-11-03T09:00:00Z", completedAt: null } as Run;
let node: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
afterEach(() => { if(root) act(() => root.unmount()); node?.remove(); });
function render(value: Run, cost?: TaskCost) {
  if (!node?.isConnected) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    node = document.createElement("div"); document.body.append(node); root = createRoot(node);
  }
  act(() => root.render(<RunExecutionDetails run={value} cost={cost} />));
}
it("shows executor-reported model/provider, and explicitly handles absent metadata", () => {
  render(run); expect(node.textContent).toContain("actual-model"); expect(node.textContent).toContain("actual-provider");
  render({...run, modelId:null,modelProvider:null});
  expect(node.textContent).toContain("Not reported yet");
  expect(node.querySelector("dd")?.textContent).toBe("Not reported yet");
});
it("updates fallback metadata, bounds observed transitions and resets for another run", () => {
  render(run);
  render({...run,modelId:"fallback",modelProvider:"backup-provider"});
  expect(node.querySelector("dd")?.textContent).toBe("fallback");
  expect(node.querySelector("ul")?.textContent).toContain("actual-model");
  for(let index=0;index<12;index++)render({...run,modelId:`model-${index}`});
  expect(node.querySelectorAll("li").length).toBeLessThanOrEqual(7);
  render({...run,id:"run-b",modelId:"new-run"});
  expect(node.querySelector("ul")).toBeNull();
  expect(node.textContent).not.toContain("model-11");
});
it("retains a confirmed zero cost, rejects another run's cost, and validates final duration", () => {
  const cost: TaskCost = { runId:run.id,state:"confirmed",amountUsd:0,modelCalls:1,unpricedCalls:0 };
  render({...run,completedAt:"2026-11-03T09:01:10Z"},cost);
  expect(node.textContent).toContain("70 sec"); expect(node.querySelector('[data-cost-state="confirmed"]')?.textContent).toBe("0");
  render({...run,completedAt:"invalid"},{...cost,runId:"other"});
  expect(node.textContent).not.toContain("Duration"); expect(node.querySelector("[data-cost-state]")).toBeNull();
});
