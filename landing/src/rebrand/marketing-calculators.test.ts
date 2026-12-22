import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { computeScenario, scenarioNumber } from "./compute-scenario";
import { ComputeCalculator } from "./ComputeCalculator";
import { catalogRates, estimateUsage, formatCost, taskExamples } from "./pricing-estimate";

const compute = { gpuId: "4090", hours: "8", rateOverride: "" };
describe("transparent GPU rental references", () => {
  it("shows exactly 30 days of selected GPU time at the published hourly rate", () => {
    expect(computeScenario(compute)).toEqual({ basis: "salad", monthlyHours: 240, hourlyRate: .16, monthlyValue: 38.4 });
    expect(computeScenario({ ...compute, hours: "24" })).toMatchObject({ monthlyHours: 720, monthlyValue: 115.2 });
    expect(computeScenario({ ...compute, hours: "0" })!.monthlyValue).toBe(0);
  });
  it("uses the GPU-specific reference and retains sub-cent hourly precision", () => {
    expect(computeScenario({ ...compute, gpuId: "5090" })!.monthlyValue).toBe(60);
    expect(computeScenario({ ...compute, gpuId: "5060" })).toMatchObject({ hourlyRate: .065, monthlyValue: 15.6 });
  });
  it("rejects unlisted GPUs instead of assigning a market-wide floor", () => {
    expect(computeScenario({ ...compute, gpuId: "custom" })).toBeNull();
    expect(computeScenario({ ...compute, gpuId: "custom", rateOverride: "0.5" })).toBeNull();
    expect(computeScenario({ ...compute, gpuId: "unknown" })).toBeNull();
  });
  it("distinguishes a custom rate, an explicit zero and the published reference", () => {
    expect(computeScenario({ ...compute, rateOverride: ".125" })).toMatchObject({ basis: "custom", monthlyValue: 30 });
    expect(computeScenario({ ...compute, rateOverride: "0" })).toMatchObject({ basis: "custom", monthlyValue: 0 });
    expect(computeScenario({ ...compute, rateOverride: " " })).toMatchObject({ basis: "salad", hourlyRate: .16 });
  });
  it.each(["-1", "Infinity", "NaN", "10001"])("does not turn invalid rate %s into a reference quote", rateOverride => {
    expect(computeScenario({ ...compute, rateOverride })).toMatchObject({ hourlyRate: null, monthlyValue: null, basis: "custom" });
  });
  it.each(["", "-1", "25", "Infinity"])("rejects unavailable or impossible daily hours %s", hours => {
    expect(computeScenario({ ...compute, hours })).toBeNull();
  });
  it("keeps ambiguous numeric formats out of both calculators", () => {
    expect(scenarioNumber("   ", 100)).toBeNull();
    expect(scenarioNumber("1,5", 100)).toBeNull();
  });
  it("presents a sourced rental reference separately from Mycellios payouts", () => {
    const html = renderToStaticMarkup(createElement(ComputeCalculator));
    expect(html).toContain("Monthly rental reference");
    expect(html).toContain("$38.40");
    expect(html).toContain('href="https://salad.com/pricing/"');
    expect(html).toContain("Checked 2026-11-01");
    expect(html).toContain("Mycellios contributor payouts: coming soon.");
    expect(html).not.toContain("Gross revenue");
  });
});

describe("Agent usage examples", () => {
  const row = { id: "chat", name: "Chat", kind: "chat", launch: "chat",
    price: { input: "0.000002", output: "0.000010", request: "0.001", maximum: true } };
  it.each(taskExamples)("uses the measured $name tokens and one request charge", sample => {
    const [rate] = catalogRates({ data: [row] });
    const price = estimateUsage(rate!, sample, 50);
    expect(price.perTask).toBeCloseTo((sample.input * 2 + sample.output * 10 + 1000) / 1e6, 12);
    expect(price.total).toBeCloseTo(price.perTask * 1500, 10);
  });
  it("distinguishes missing rates, exact zero and subcent amounts", () => {
    expect(() => catalogRates({})).toThrow();
    expect(catalogRates({ data: [null, { ...row, launch: "api" }, { ...row, kind: "video" },
      { ...row, price: null }, { ...row, price: { ...row.price, input: "-1" } },
      { ...row, price: { ...row.price, request: null } }] })).toEqual([]);
    const [free] = catalogRates({ data: [{ ...row, price: { input: "0", output: "0", maximum: false } }] });
    expect(estimateUsage(free!, taskExamples[0], 10).total).toBe(0);
    expect(formatCost(0.000000000001)).toBe("<$0.000001");
  });
});
