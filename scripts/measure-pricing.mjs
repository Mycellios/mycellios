// Run in an isolated npm folder with node-llama-cpp@3.22.4 and qwen.gguf from
// Qwen/Qwen3-0.6B-GGUF at 23749fefcc72300e3a2ad315e1317431b06b590a (Qwen3-0.6B-Q8_0.gguf).
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { getLlama, LlamaChatSession } from "node-llama-cpp";

const hash = createHash("sha256");
for await (const chunk of createReadStream("qwen.gguf")) hash.update(chunk);
if (hash.digest("hex") !== "9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031") {
  throw new Error("Unexpected reference model");
}
const tasks = {
  email: "Write a short polite email to Maya asking to reschedule Tuesday’s design review to Thursday at 2 pm. Mention that I’ll send the mockups tomorrow. Sign as Alex.",
  research: "Compare these two project reports in a short research brief. Include percentage changes, two caveats and one next step. Report A: In April 400 people signed up, 80 returned in week two, 32 bought a subscription. Source: organic traffic, desktop only. Report B: In May 600 signed up, 150 returned in week two and 42 bought a subscription. Source: paid and organic traffic on mobile and desktop. Do not invent data.",
  coding: "Write a Python function that groups a list of transactions by currency and sums the amounts using Decimal. Amounts are decimal strings. Include two unit tests with sample data, covering empty input and multiple currencies. Give a brief explanation."
};

const llama = await getLlama({ gpu: false, build: "never" });
try {
  const model = await llama.loadModel({ modelPath: "./qwen.gguf" });
  for (const [id, prompt] of Object.entries(tasks)) {
    const context = await model.createContext({ contextSize: 2048, threads: 4 });
    const contextSequence = context.getSequence();
    const session = new LlamaChatSession({ contextSequence });
    const response = await session.prompt(prompt + " /no_think", { temperature: 0, maxTokens: 768, seed: 1 });
    const { usedInputTokens: input, usedOutputTokens: output } = contextSequence.tokenMeter;
    console.log(JSON.stringify({ id, input, output, date: new Date().toISOString(), response }));
    await context.dispose();
  }
} finally {
  await llama.dispose();
}
