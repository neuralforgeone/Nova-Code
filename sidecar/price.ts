// What a Claude API call costs, estimated from its usage while the turn runs. The SDK's own
// total replaces the estimate when the turn's result comes.

/** Token counts of one API call, as an assistant message reports them. */
export interface CallUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

/** US dollars per million input and output tokens. */
const PRICES = {
  opus: { input: 5, output: 25 },
  sonnet: { input: 3, output: 15 },
  haiku: { input: 1, output: 5 },
} as const;

/** The price of a model id; a model that is not one of these is priced as Opus, to be safe. */
export function priceOf(model: string): { input: number; output: number } {
  const family = /opus|sonnet|haiku/i.exec(model)?.[0].toLowerCase() as keyof typeof PRICES | undefined;
  return family ? PRICES[family] : PRICES.opus;
}

/** Estimated US dollars for one call's usage: cache reads cost 0.1x input, cache writes 1.25x. */
export function estimateCost(model: string, u: CallUsage): number {
  const p = priceOf(model);
  const input = (u.input_tokens ?? 0) + 0.1 * (u.cache_read_input_tokens ?? 0) + 1.25 * (u.cache_creation_input_tokens ?? 0);
  return (input * p.input + (u.output_tokens ?? 0) * p.output) / 1_000_000;
}
