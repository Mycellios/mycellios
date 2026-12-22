export const usageExamples = [
  { name: "Light", daily: 1 },
  { name: "Regular", daily: 10 },
  { name: "Heavy", daily: 50 },
] as const;

// Illustrative text workload, not measured usage or a live model quote.
// Rates mirror EconomicLedger.registerDefaultInternalPricing for native routes.
// The platform share is already part of the gross charge.
const requestMicrocredits = 4_000 * 1 + 1_500 * 4;
const microcreditsPerDollar = 1_000_000;

export function estimateUsage(daily: number) {
  const requests = daily * 30;
  return {
    requests,
    total: requests * requestMicrocredits / microcreditsPerDollar,
    perRequest: requestMicrocredits / microcreditsPerDollar,
  };
}
