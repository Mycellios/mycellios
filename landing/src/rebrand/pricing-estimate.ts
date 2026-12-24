// Measured input (including the chat template) and generated tokens, not
// assumed monthly averages. See docs/DEVELOPMENT.md for the reference run.
export const taskExamples = [
  { id: "email", name: "Email", description: "Reschedule a meeting", input: 111, output: 63 },
  { id: "research", name: "Research", description: "Compare two reports", input: 178, output: 234 },
  { id: "coding", name: "Coding", description: "Write a function and tests", input: 120, output: 507 },
] as const;
export type Sample = typeof taskExamples[number];
export type Rate = {
  id: string;
  name: string;
  maximum: boolean;
  input: string;
  output: string;
  request: string;
};

function validRate(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9]\d{0,8})(\.\d{1,18})?$/.test(value);
}

export function catalogRates(payload: unknown): Rate[] {
  if (!payload || typeof payload !== "object" || !("data" in payload) || !Array.isArray(payload.data)) {
    throw new Error("Invalid model catalog");
  }
  const rates: Rate[] = [];
  for (const row of payload.data) {
    if (row?.kind !== "chat" || row.launch !== "chat" || typeof row.id !== "string" || !row.id.trim()
      || typeof row.name !== "string" || !row.name.trim() || typeof row.price?.maximum !== "boolean") continue;
    const { input, output, request = "0", maximum } = row.price;
    if (!validRate(input) || !validRate(output) || !validRate(request)) continue;
    rates.push({ id: row.id, name: row.name, maximum, input, output, request });
  }
  return rates.sort((a, b) => Number(b.id === "mycellios/managed/free") - Number(a.id === "mycellios/managed/free")
    || a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id));
}

// Public prices already include applicable fees. Preserve sub-microcredit
// rates until the last step and never round a positive charge to "free".
function units(decimal: string) {
  const [whole, fraction = ""] = decimal.split(".");
  return BigInt(whole + fraction.padEnd(18, "0"));
}

export function estimateUsage(rate: Rate, sample: Sample, daily: number) {
  const amount = BigInt(sample.input) * units(rate.input) + BigInt(sample.output) * units(rate.output)
    + units(rate.request);
  const perTask = Number(amount) / 1e18;
  return { perTask, total: perTask * daily * 30 };
}

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
export function formatCost(cost: number) {
  return cost > 0 && cost < 0.000001 ? "<$0.000001" : usd.format(cost);
}
