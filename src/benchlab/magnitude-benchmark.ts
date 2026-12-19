import { randomUUID } from "node:crypto";
import { sha256Text } from "../core/json.js";
import { DEPLOYMENT_CANARY_CHALLENGE_PROMPT, DEPLOYMENT_CANARY_CHALLENGE_MAX_OUTPUT_TOKENS } from "../contracts/evidence-challenge.js";
import { z } from "zod";
import type { InferenceAdapter } from "../adapters/base.js";
import { LOCAL_GENERATION_TIMEOUT_MS } from "../adapters/magnitude-local.js";
import { MycelliosPipelineAdapter } from "../adapters/mycellios-pipeline.js";
import { readResponseTextLimited } from "../worker/response-limit.js";

/** Generate the operator's reference locally, independently from any worker claims. */
export async function magnitudeReference(adapter: Pick<InferenceAdapter, "generate">, model: string, signal: AbortSignal) {
  let answer = "";
  let outputTokens: number | undefined;
  const request = { model, messages: [{ role: "user" as const, content: DEPLOYMENT_CANARY_CHALLENGE_PROMPT }],
    temperature: 0, top_p: 1, max_tokens: DEPLOYMENT_CANARY_CHALLENGE_MAX_OUTPUT_TOKENS };
  for await (const chunk of adapter.generate({ jobId: randomUUID(), request }, signal)) {
    answer += chunk.text;
    outputTokens = chunk.metrics?.outputTokens ?? outputTokens;
  }
  if (!answer.trim() || !outputTokens || Buffer.byteLength(answer) > request.max_tokens * 64) throw new Error("incomplete_measurement");
  return { answerDigest: sha256Text(answer), outputTokens };
}

const nativeHealth = z.object({
  status: z.literal("ready"),
  model: z.string().min(1),
  artifact_identity: z.string().min(1),
  pipeline_snapshot_identity: z.string().min(1),
  stages: z.literal(1),
  boundaries: z.array(z.int()).length(2),
});

// Discovery is for the fixed benchmark only. Never issue a worker deployment
// or qualification from an identity learned from the endpoint itself.
export async function localBaseline(port: number, signal: AbortSignal) {
  const baseUrl = `http://127.0.0.1:${z.int().min(1).max(65535).parse(port)}`;
  const response = await fetch(`${baseUrl}/health`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), redirect: "error",
  });
  if (!response.ok) throw new Error("native_unavailable");
  const health = nativeHealth.parse(JSON.parse(await readResponseTextLimited(response, 1024 * 1024)));
  const adapter = new MycelliosPipelineAdapter({
    baseUrl, model: health.model, modelDigest: health.artifact_identity,
    activationId: health.pipeline_snapshot_identity,
  });
  await adapter.probe();
  return { adapter, model: health.model, artifact: health.artifact_identity };
}

export async function measureLocal(
  adapter: Pick<InferenceAdapter, "generate">, model: string, maxTokens: number, signal: AbortSignal,
) {
  async function sample(turn: number) {
    const request = {
      model, max_tokens: maxTokens, temperature: 0, top_p: 1,
      messages: [{ role: "user" as const,
        content: `Trial ${turn}. List the integers from 1 through 200, separated by spaces. /no_think` }],
    };
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(LOCAL_GENERATION_TIMEOUT_MS)]);
    const start = performance.now();
    let firstTextMs: number | undefined;
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    for await (const chunk of adapter.generate({ jobId: randomUUID(), request }, deadline)) {
      if (chunk.text.trim()) firstTextMs ??= performance.now() - start;
      inputTokens = chunk.metrics?.inputTokens ?? inputTokens;
      outputTokens = chunk.metrics?.outputTokens ?? outputTokens;
    }
    const elapsedMs = performance.now() - start;
    if (firstTextMs === undefined || !inputTokens || !outputTokens) throw new Error("incomplete_measurement");
    return { firstTextMs, elapsedMs, inputTokens, outputTokens, endToEndTokensPerSecond: outputTokens * 1000 / elapsedMs };
  }

  const firstRequest = await sample(0);
  const samples = [];
  for (let i = 1; i <= 3; i++) samples.push(await sample(i));
  const median = (values: number[]) => values.sort((a, b) => a - b)[1]!;
  return {
    model, maxTokens, firstRequest, samples,
    medianFirstTextMs: median(samples.map(s => s.firstTextMs)),
    medianEndToEndTokensPerSecond: median(samples.map(s => s.endToEndTokensPerSecond)),
  };
}
