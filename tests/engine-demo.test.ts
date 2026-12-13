import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("runs the local Engine demo with signed edges and an isolated mock worker", () => {
  const output = execFileSync(process.execPath, ["--import", "tsx", "src/demo.ts"], {
    encoding: "utf8",
    timeout: 45_000,
  });
  // Connection messages precede the JSON report.
  const result = JSON.parse(output.slice(output.indexOf("{")));
  expect(result).toMatchObject({
    ok: true,
    worker: { jobsCompleted: 1 },
    response: {
      object: "chat.completion",
      model: "distributed-small",
      choices: [{ finish_reason: "stop" }],
      x_network: { boundary_policy: "trusted-edges" },
    },
  });
  expect(result.response.x_network.execution_receipt_id).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(output).not.toContain("privateKeyPkcs8");
}, 50_000);
