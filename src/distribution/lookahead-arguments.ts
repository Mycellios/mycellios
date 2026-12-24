export const MAX_LOOKAHEAD_TOKENS = 16;

export interface LookaheadOptions {
  /**
   * Guessed words behind the pending one, each alone in its wave, so that the
   * stages of a single request work at once. Only the root takes part. Omitted
   * (and treated as zero) preserves the canonical launch/2 identity.
   */
  lookaheadTokens?: number;
}

export function normalizeLookahead(
  options: { lookaheadTokens?: number | undefined },
  route: { speculation: string; stages: number },
): LookaheadOptions {
  const value = options.lookaheadTokens ?? 0;
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_LOOKAHEAD_TOKENS) {
    throw new Error("python_lookahead_tokens_is_invalid");
  }
  if (value === 0) return {};
  if (route.speculation !== "off") {
    throw new Error("python_lookahead_requires_autoregressive_decoding");
  }
  if (route.stages < 2) throw new Error("python_lookahead_requires_a_distributed_route");
  return { lookaheadTokens: value };
}

export function lookaheadArguments(options: LookaheadOptions): string[] {
  return options.lookaheadTokens === undefined
    ? []
    : ["--lookahead-tokens", String(options.lookaheadTokens)];
}
