import { describe, expect, it } from "vitest";
import { estimateCost, priceOf } from "./price.ts";

describe("model prices", () => {
  it("prices each Claude family", () => {
    expect(priceOf("claude-opus-4-7")).toEqual({ input: 5, output: 25 });
    expect(priceOf("claude-sonnet-4-6")).toEqual({ input: 3, output: 15 });
    expect(priceOf("claude-haiku-5-5")).toEqual({ input: 1, output: 5 });
    expect(priceOf("sonnet")).toEqual({ input: 3, output: 15 });
  });

  it("prices an unknown model as Opus", () => {
    expect(priceOf("some-new-model")).toEqual({ input: 5, output: 25 });
    expect(priceOf("")).toEqual({ input: 5, output: 25 });
  });
});

describe("estimated call cost", () => {
  it("is input and output tokens at the model's price per million", () => {
    expect(estimateCost("claude-sonnet-4-6", { input_tokens: 1_000_000, output_tokens: 1_000_000 })).toBeCloseTo(18);
    expect(estimateCost("claude-haiku-5-5", { input_tokens: 2_000, output_tokens: 500 })).toBeCloseTo(0.0045);
  });

  it("charges cache reads at a tenth of input and cache writes at 1.25 times", () => {
    expect(estimateCost("claude-opus-4-7", { cache_read_input_tokens: 1_000_000 })).toBeCloseTo(0.5);
    expect(estimateCost("claude-opus-4-7", { cache_creation_input_tokens: 1_000_000 })).toBeCloseTo(6.25);
  });

  it("counts nothing for missing fields", () => {
    expect(estimateCost("claude-opus-4-7", {})).toBe(0);
  });
});
