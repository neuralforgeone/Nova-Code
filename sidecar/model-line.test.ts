// The native system prompt names the provider and the exact model id, and stays true after a model switch.
import { describe, expect, it } from "vitest";
import { NativeEngine, runsOn, type ChatModel } from "./native.ts";

const model: ChatModel = { async *stream() {} };
const system = (e: NativeEngine) => String(e.messages[0].content);

describe("which model the agent runs on", () => {
  it("one line with the provider's name and the model id", () => {
    const e = new NativeEngine(model, { model: "muse-spark-1.3-contributor", provider: { id: "meta", name: "Meta" }, window: 1_048_576, effort: "high", approvals: "ask", root: "/p", compactAt: 0.85, env: {} }, () => {});
    expect(system(e)).toContain("You are running on Meta, model muse-spark-1.3-contributor.");
    e.set({ model: "muse-spark-1.2" });
    expect(system(e)).toContain("You are running on Meta, model muse-spark-1.2.");
    expect(system(e)).not.toContain("muse-spark-1.3-contributor");
  });

  it("falls back to the provider id, and says nothing without a provider", () => {
    expect(runsOn({ model: "qwen3:8b", provider: { id: "ollama" } })).toBe("\nYou are running on ollama, model qwen3:8b.");
    expect(runsOn({ model: "m" })).toBe("");
  });
});
